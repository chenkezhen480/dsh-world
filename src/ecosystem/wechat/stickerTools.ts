import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { wechatTextOutput } from './messages.ts';
import type { StickerLibrary } from './stickerLibrary.ts';

interface Staged { md5: string; file: string; mediaType: string; bytes: number }
const messageIdPattern = /^[A-Za-z0-9_.-]{1,64}:\d{1,20}$/;
const labels = (tags: readonly string[]) => tags.join('/');

/**
 * The model's side of the world's own sticker library. Kept deliberately small: nothing here puts a catalog or a
 * picture in front of the model unless it asked, and sending is the ordinary `wechat_send`.
 */
export function createStickerTools(deps: {
  library: StickerLibrary;
  /** Where the adapter leaves a fetched original until the library has taken it. */
  stagingDir: string;
  target(chatId: string): SpeakerIdentity;
  ask(identity: SpeakerIdentity, fields: { chatId: string; limit: number; stickerId: string }, context: ToolRunContext): Promise<string>;
}) {
  const { library } = deps;
  return [
    defineTool({
      name: 'sticker_search',
      description: 'Search stickers by name/tag returning id | name | tags; omit query for recent (limit default 8, max 20). Send with wechat_send {type:"sticker", stickerId}.',
      parameters: { query: { type: 'string' }, limit: { type: 'integer' } },
      output: wechatTextOutput,
      execute: async ({ query, limit }) => {
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 20)) throw new Error('limit 必须是 1 到 20 的整数；默认 8 条请省略 limit');
        const { total, items } = await library.search({ ...(query === undefined ? {} : { query }), ...(limit === undefined ? {} : { limit }) });
        if (!total) return '表情库还是空的，可以用 sticker_save 收别人发来的表情包。';
        if (!items.length) return `没有匹配「${query ?? ''}」的表情（库里共 ${total} 张）。换个词，或不带关键词看最近收的。`;
        return `共 ${total} 张，显示 ${items.length} 张：\n` + items.map(sticker => `${sticker.id}｜${sticker.name}｜${labels(sticker.tags)}`).join('\n');
      },
    }),
    defineTool({
      name: 'sticker_save',
      description: 'Save a chat sticker by chatId and messageId, with 1-8 short tags (<=16 chars each) and optional name. Skips duplicates.',
      parameters: { chatId: { type: 'string', required: true }, messageId: { type: 'string', required: true }, tags: { type: 'array', items: { type: 'string' }, required: true }, name: { type: 'string' } },
      output: wechatTextOutput,
      execute: async ({ chatId, messageId, tags, name }, context) => {
        if (typeof messageId !== 'string' || !messageIdPattern.test(messageId)) throw new Error('messageId 必须是那条表情消息的 id');
        const identity = deps.target(chatId);
        const staged = JSON.parse(await deps.ask(identity, { chatId, limit: 1, stickerId: messageId }, context)) as Staged;
        const file = join(deps.stagingDir, staged.file);
        try {
          context.signal.throwIfAborted();
          if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Error('名称不能是空的；使用默认名称请省略 name');
          if (!Array.isArray(tags) || tags.length === 0) throw new Error('标签需要 1–8 个；请填写至少一个标签');
          const { sticker, existing } = await library.add(await readFile(file), { tags, ...(name === undefined ? {} : { name }) }, { expectedMd5: staged.md5 });
          return existing ? `库里已经有这张：${sticker.id}「${sticker.name}」（标签 ${labels(sticker.tags)}，没有改动）。` : `已收进表情库：${sticker.id}「${sticker.name}」（标签 ${labels(sticker.tags)}）。`;
        } finally { await rm(file, { force: true }); }
      },
    }),
    defineTool({
      name: 'sticker_edit',
      description: 'Rename a sticker or replace its tags.',
      parameters: { id: { type: 'string', required: true }, name: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
      output: wechatTextOutput,
      execute: async ({ id, name, tags }) => {
        if (name === undefined && tags === undefined) throw new Error('需要给出新的 name 或 tags；不修改的字段请省略');
        if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Error('名称不能是空的；不修改名称时请省略 name');
        if (tags !== undefined && (!Array.isArray(tags) || tags.length === 0)) throw new Error('标签需要 1–8 个；只修改名称时请省略 tags，不要传空数组');
        const sticker = await library.edit(id, { ...(name === undefined ? {} : { name }), ...(tags === undefined ? {} : { tags }) });
        return `已更新 ${sticker.id}「${sticker.name}」：${labels(sticker.tags)}`;
      },
    }),
    defineTool({
      name: 'sticker_remove',
      description: 'Delete a sticker and its image file.',
      parameters: { id: { type: 'string', required: true } },
      output: wechatTextOutput,
      execute: async ({ id }) => { await library.remove(id); return `已移出 ${id}。`; },
    }),
  ];
}
