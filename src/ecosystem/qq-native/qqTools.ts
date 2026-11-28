import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { QqTransport } from './index.ts';

/** qq_file 整读的上限：更大的文件让她用脚本按需处理路径。 */
const MAX_READ_BYTES = 2 * 1024 * 1024;

/** QQ 小黄脸最常用的几个：按意思给，省得她背 id。 */
const EMOJI_IDS: Record<string, string> = {
  赞: '66', 心: '66', 心动: '66', 鼓掌: '78', 亲亲: '77', 握手: '79', 抱拳: '74',
  惊讶: '1', 感叹: '1', 疑问: '2', 困惑: '2', 微笑: '0', 点头: '85',
};
const emojiIdOf = (wanted: string): string | undefined => EMOJI_IDS[wanted] ?? (/^\d{1,3}$/.test(wanted) ? wanted : undefined);

const textOutput = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

/**
 * 她在 QQ 会话里的动作工具：撤回、戳一戳、表情回应、群名册、回执、读收到的文件。
 *
 * 这些原本 OneBot 全都认识（delete_msg / group_poke / set_msg_emoji_like / get_group_member_list），
 * 只是这层一直没封装。收到的消息还带着平台 id（会话上下文里的 platformMessageId），对得上就动得了。
 * 文件在收进来时已把 QQ 侧的直链或落盘路径写进占位符，qq_file 只管把内容读给她。
 */
export function createQqTools(deps: {
  /** 传输层（snowluma.ts 那条线）：动作都走它，通道不在线就报错。 */
  client?: QqTransport | undefined;
  /** qq_ack 的落点：把平台消息 id 记给正在等的 home.ask，让那一轮不用再被催。 */
  ack?(messageIds: string[]): void;
  /** 收到的文件目录：qq_file 只给文件名时从这儿找。 */
  incomingPath(name: string): string;
}): ToolDefinition[] {
  const client = (): QqTransport => {
    if (!deps.client || deps.client.getState() !== 'online') throw new Error('QQ 通道没连上，做不了这个动作');
    return deps.client;
  };
  // 平台消息 id 在上下文里是 `platformMessageId`（消息来源头里带着）；群消息 id 可能是负数，照抄即可。
  const isMessageId = (raw: string): boolean => /^-?\d{1,20}$/.test(raw);
  return [
    defineTool({
      name: 'qq_recall',
      description: '撤回一条 QQ 消息。messageId 用消息来源头里的 platformMessageId（群里那条说错的、自己发出去的都行，撤别人的需要群主或管理员权限，过了时限 QQ 会拒并如实报错）。想撤回自己「刚发出去」的那条时，用聊天记录里带 platformMessageId 的那一条。',
      parameters: { messageId: { type: 'string', required: true } },
      output: textOutput,
      execute: async ({ messageId }: { messageId: string }) => {
        const id = String(messageId ?? '').trim();
        if (!isMessageId(id)) throw new Error('messageId 必须是消息来源头里的 platformMessageId（纯数字，群消息可能是负数）');
        await client().deleteMessage!(id);
        return `已撤回消息 ${id}。`;
      },
    }),
    defineTool({
      name: 'qq_poke',
      description: '戳一戳。群里给 groupId 和 userId（对方 QQ 号）；私聊只给 userId。只想要个动静不用发字的时候用。',
      parameters: { groupId: { type: 'string' }, userId: { type: 'string', required: true } },
      output: textOutput,
      execute: async ({ groupId, userId }: { groupId?: string; userId: string }) => {
        const user = String(userId ?? '').trim();
        if (!isMessageId(user)) throw new Error('userId 必须是对方的 QQ 号');
        const group = groupId === undefined || groupId === null || String(groupId).trim() === '' ? undefined : String(groupId).trim();
        if (group !== undefined && !isMessageId(group)) throw new Error('groupId 必须是群号');
        await client().sendPoke!(group === undefined ? { userId: user } : { groupId: group, userId: user });
        return group === undefined ? `已戳 ${user}。` : `已在群 ${group} 里戳 ${user}。`;
      },
    }),
    defineTool({
      name: 'qq_react',
      description: '给一条 QQ 消息贴一个表情回应（有人说话想轻轻应一声、不想接话的时候用）。messageId 用那条消息来源头里的 platformMessageId；emoji 可以写意思（赞/鼓掌/亲亲/握手/惊讶/疑问/点头），或直接给 QQ 小黄脸数字 id（赞是 66）。',
      parameters: { messageId: { type: 'string', required: true }, emoji: { type: 'string', required: true } },
      output: textOutput,
      execute: async ({ messageId, emoji }: { messageId: string; emoji: string }) => {
        const id = String(messageId ?? '').trim();
        if (!isMessageId(id)) throw new Error('messageId 必须是那条消息来源头里的 platformMessageId');
        const wanted = String(emoji ?? '').trim();
        const emojiId = emojiIdOf(wanted);
        if (emojiId === undefined) throw new Error(`不认识这个表情「${wanted}」；可以用：${Object.keys(EMOJI_IDS).join(' / ')}，或直接给小黄脸数字 id`);
        await client().setMsgEmojiLike!(id, emojiId);
        return `已给消息 ${id} 贴上 ${wanted}（emoji ${emojiId}）。`;
      },
    }),
    defineTool({
      name: 'qq_ack',
      description: '告诉系统「这条 QQ 消息我已经用 qq_poke / qq_react 回过了」。qq_ack 自己不产生任何动作，只用来让这一轮不用再被催着说文字。messageId 用来源头里的 platformMessageId，多个用数组一次说清。',
      parameters: { messageId: { type: 'string' }, messageIds: { type: 'array', items: { type: 'string' } } },
      output: textOutput,
      execute: async ({ messageId, messageIds }: { messageId?: string; messageIds?: string[] }) => {
        const ids = [...(Array.isArray(messageIds) ? messageIds : []), ...(messageId ? [messageId] : [])]
          .map(raw => String(raw ?? '').trim()).filter(Boolean);
        if (!ids.length) throw new Error('至少要给一个 messageId');
        deps.ack?.(ids);
        return `已记录：${ids.join('、')} 用轻量回应回过了。`;
      },
    }),
    defineTool({
      name: 'qq_members',
      description: '拉一个 QQ 群的成员名册：QQ 号、昵称、群名片、角色（owner/admin/member）。找群里某个人、把昵称对回 QQ 号的时候用。一次几百人时先按 role 或名字挑着看。',
      parameters: { groupId: { type: 'string', required: true }, search: { type: 'string' } },
      output: textOutput,
      execute: async ({ groupId, search }: { groupId: string; search?: string }) => {
        const group = String(groupId ?? '').trim();
        if (!isMessageId(group)) throw new Error('groupId 必须是群号');
        const list = await client().getGroupMemberList!(group);
        const wanted = String(search ?? '').trim().toLowerCase();
        const hit = wanted
          ? list.filter(member => member.nickname.toLowerCase().includes(wanted)
            || member.card.toLowerCase().includes(wanted)
            || member.userId.includes(wanted))
          : list;
        if (!hit.length) return wanted ? `群 ${group} 里没有名字或群名片带「${search}」的成员（名册一共 ${list.length} 人）。` : `群 ${group} 拉不到成员。`;
        const lines = hit.slice(0, 200).map(member => `${member.userId}  ${member.card || member.nickname}${member.card ? `（昵称 ${member.nickname}）` : ''}  ${member.role}`);
        const more = hit.length > 200 ? `\n…还有 ${hit.length - 200} 人没列出` : '';
        return `群 ${group} 的成员（${hit.length}${wanted ? `/${list.length}` : ''} 人，QQ 号 群名片（昵称） 角色）：\n${lines.join('\n')}${more}`;
      },
    }),
    defineTool({
      name: 'qq_file',
      description: '读一个别人通过 QQ 发来的文件的内容：路径用收到的附件行里「已存到」或「直链」后面的那个本机路径，或只给文件名（自动在 qq收到的文件 目录里找）。文本类直接返回内容，其他类型返回大小提示；PDF、压缩包这类二进制如实说读不了正文，可以用脚本处理那个路径。',
      parameters: { path: { type: 'string', required: true } },
      output: textOutput,
      execute: async ({ path: givenPath }: { path: string }, context: ToolRunContext) => {
        const given = String(givenPath ?? '').trim();
        if (!given) throw new Error('要给文件路径或文件名');
        if (given.startsWith('http://') || given.startsWith('https://')) throw new Error('这是直链不是本机路径；用脚本下载后再读');
        if (/[\\/]|\.\./.test(given) && !given.startsWith('qq收到的文件')) throw new Error('路径要用收到的附件行里「已存到」的本机路径，或只给文件名');
        const target = /[\\/]/.test(given) ? given : deps.incomingPath(given);
        let info;
        try {
          info = await stat(target);
        } catch {
          throw new Error(`没有找到这个文件：${target}`);
        }
        if (!info.isFile()) throw new Error(`这不是一个文件：${target}`);
        if (info.size > MAX_READ_BYTES) return `文件 ${target} 有 ${Math.round(info.size / 1024)} KB，超过 2MB 没有整读；用脚本按需处理这个路径。`;
        const data = await readFile(target, { signal: context.signal });
        const head = data.subarray(0, 8);
        if (head.includes(0) || (head[0] === 0x25 && head[1] === 0x50)) {
          return `文件 ${target}（${Math.round(info.size / 1024)} KB）是二进制（如 PDF/压缩包），这里读不出正文；用脚本处理这个路径。`;
        }
        return `文件 ${target} 的内容：\n${data.toString('utf8')}`;
      },
    }),
  ];
}
