import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createQqNativeModule, type QqNativeConfig, type QqPart, type QqTransport, type QqTransportOptions } from '../src/ecosystem/qq-native/index.ts';

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const configOf = (over: Partial<QqNativeConfig> = {}): QqNativeConfig => ({
  enabled: true,
  wsUrl: 'ws://127.0.0.1:1',
  accessToken: '',
  allowPrivate: ['100'],
  ownerQQ: '100',
  allowGroups: ['200'],
  autoReply: true,
  contextMessages: 6,
  batchQuietMs: 0,
  groupTrigger: 'mention',
  groupTriggers: {},
  groupKeywords: [],
  mutedUntil: '',
  forwardOwn: true,
  aliases: { '100': '小明', '200': '测试群' },
  bindHomeSession: 'none',
  bridge: { port: 0, token: '', title: '阳台', contextMessages: 6 },
  ...over,
});

function toolCtx() {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    deferContext() {},
    abort: () => controller.abort(),
  } as unknown as import('@deepseek-ai/dsh-tools').ToolRunContext;
}

test('qq_chats、qq_history、qq_send、qq_recall、qq_react、qq_members、qq_file 与 elsewhere/presence 集成', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('收到'));
  const homeAgent = (await ctx.agents.create({ sessionId: SessionId('qq-tools-home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const outsideAgent = (await ctx.agents.create({ sessionId: SessionId('qq-tools-outside'), agentOptions: { provider: 'test', model: 'test' } })).agent;

  const roomDir = mkdtempSync(join(tmpdir(), 'qq-tools-room-'));
  t.after(() => rmSync(roomDir, { recursive: true, force: true }));
  const incomingDir = join(roomDir, 'qq收到的文件');
  mkdirSync(incomingDir, { recursive: true });
  writeFileSync(join(incomingDir, 'note.txt'), '房间里的附件正文', 'utf8');
  writeFileSync(join(incomingDir, 'doc.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]));
  const outsideFile = join(roomDir, 'secret.txt');
  writeFileSync(outsideFile, '不该直接读到的文件', 'utf8');

  const sent: Array<{ kind: string; to: string; parts: string | QqPart[] }> = [];
  const pokes: Array<{ groupId?: string; userId: string }> = [];
  const qzones: string[] = [];
  const recalls: string[] = [];
  const reacts: Array<{ messageId: string; emojiId: string }> = [];
  const partnerSends: [string, boolean][] = [];
  let historyCalls = 0;
  let historyFail = false;
  let historySequence: number[] = [];
  let opts: QqTransportOptions | undefined;

  const transportFactory = (options: QqTransportOptions): QqTransport => {
    opts = options;
    return {
      async start() {},
      async stop() {},
      getState: () => 'online',
      async sendGroup(groupId, parts) { sent.push({ kind: 'group', to: groupId, parts }); return { messageId: String(sent.length) }; },
      async sendPrivate(userId, parts) { sent.push({ kind: 'private', to: userId, parts }); return { messageId: String(sent.length) }; },
      async getGroupHistory(groupId, count = 10, beforeSeq) {
        historyCalls += 1;
        if (historyFail) throw new Error('not supported');
        if (historySequence.length) {
          return historySequence.filter(seq => beforeSeq === undefined || seq <= Number(beforeSeq)).slice(-count)
            .map(seq => ({ id: `h${seq}`, seq, userId: '10001', name: '群友A', time: 1, text: `历史消息${seq}` }));
        }
        return [{ id: 'h1', userId: '10001', name: '群友A', time: Math.floor(Date.now() / 1000) - 60, text: `历史消息(${groupId},${count})` }];
      },
      async sendPoke(target) { pokes.push(target); },
      async publishQzone(content) { qzones.push(content); return { tid: 'qz1' }; },
      async deleteMessage(messageId) { recalls.push(messageId); },
      async setMsgEmojiLike(messageId, emojiId) { reacts.push({ messageId, emojiId }); },
      async getGroupMemberList() {
        return [
          { userId: '101', nickname: '阿轩', card: '轩轩', role: 'owner' },
          { userId: '102', nickname: '小鱼', card: '', role: 'member' },
        ];
      },
    };
  };

  const qq = createQqNativeModule({
    ctx,
    roomDir,
    inWorld: session => session.id === homeAgent.id,
    home: async () => homeAgent,
    config: () => configOf({ autoReply: false, groupTrigger: 'all', allowPrivate: ['100', '101'] }),
    partnerSent: (text, _at, proactive) => partnerSends.push([text, proactive]),
    logger: quiet,
    transport: transportFactory,
  });
  qq.start();
  cleanup.push(qq.stop);

  // Scoped tools attached only to inWorld agent
  const qqChats = homeAgent.ctx.tools.get('qq_chats', homeAgent);
  const qqHistory = homeAgent.ctx.tools.get('qq_history', homeAgent);
  const qqSend = homeAgent.ctx.tools.get('qq_send', homeAgent);
  const qqRecall = homeAgent.ctx.tools.get('qq_recall', homeAgent);
  const qqReact = homeAgent.ctx.tools.get('qq_react', homeAgent);
  const qqMembers = homeAgent.ctx.tools.get('qq_members', homeAgent);
  const qqFile = homeAgent.ctx.tools.get('qq_file', homeAgent);
  assert.ok(qqChats && qqHistory && qqSend && qqRecall && qqReact && qqMembers && qqFile, 'all 7 qq tools should be registered for inWorld agent');
  assert.equal(outsideAgent.ctx.tools.get('qq_chats', outsideAgent), undefined, 'outside agent must not get qq tools');

  // The group takes every message, but auto-reply is off, so the message becomes unread.
  opts!.onGroupMessage?.({
    kind: 'group',
    groupId: '200',
    userId: '10001',
    messageId: 'm1',
    selfId: '9',
    time: Math.floor(Date.now() / 1000) - 120,
    text: '群里聊了两句',
    sender: { nickname: '群友A', card: null },
    segments: [{ type: 'text', data: { text: '群里聊了两句' } }],
  });

  const newsBefore = qq.elsewhere.news(new Date(), homeAgent.session);
  assert.equal(newsBefore.length, 1);
  assert.match(newsBefore[0]!.text, /QQ 群「测试群」1 条我还没看到，最后是群友A/);

  const chatsRes = JSON.parse(await qqChats.execute({}, toolCtx()) as string);
  assert.equal(chatsRes.chats.length, 3);
  assert.equal(chatsRes.chats.find((c: { id: string }) => c.id === '200').unread, 1);
  assert.equal(chatsRes.chats.find((c: { id: string }) => c.id === '100').isOwner, true);
  const firstChat = JSON.parse(await qqChats.execute({ limit: 1 }, toolCtx()) as string);
  const nextChat = JSON.parse(await qqChats.execute({ limit: 1, offset: 2 }, toolCtx()) as string);
  assert.deepEqual([firstChat.chats[0].id, firstChat.hasMore], ['100', true]);
  assert.match(firstChat.note, /offset 填成 1/);
  assert.deepEqual([nextChat.chats[0].id, nextChat.hasMore, nextChat.note], ['200', false, undefined]);

  // qq_history reads via OneBot & clears unread
  const hist1 = JSON.parse(await qqHistory.execute({ targetId: '200', kind: 'group', limit: 5 }, toolCtx()) as string);
  assert.equal(historyCalls, 1);
  assert.equal(hist1.source, 'onebot');
  assert.equal(hist1.messages[0].text, '历史消息(200,5)');
  assert.equal(qq.elsewhere.news(new Date(), homeAgent.session).length, 0);

  // OneBot can include the cursor row in the next batch.
  historySequence = [4, 7, 9];
  const firstPage = JSON.parse(await qqHistory.execute({ targetId: '200', limit: 1 }, toolCtx()) as string);
  assert.equal(firstPage.nextBeforeSeq, '9');
  assert.match(firstPage.note, /nextBeforeSeq.*beforeSeq/);
  const nextPage = JSON.parse(await qqHistory.execute({ targetId: '200', limit: 1, beforeSeq: firstPage.nextBeforeSeq }, toolCtx()) as string);
  assert.deepEqual(nextPage.messages.map(({ id }: { id: string }) => id), ['h7']);
  assert.equal(nextPage.nextBeforeSeq, '7');

  // Fallback to cache when OneBot getGroupHistory fails
  historyFail = true;
  const hist2 = JSON.parse(await qqHistory.execute({ targetId: '200', kind: 'group', limit: 5 }, toolCtx()) as string);
  assert.equal(hist2.source, 'cache');
  assert.equal(hist2.messages[0].text, '群里聊了两句');

  // Whitelist guard
  await assert.rejects(() => qqHistory.execute({ targetId: '999', kind: 'group' }, toolCtx()), /不在白名单/);
  await assert.rejects(() => qqSend.execute({ action: 'message', kind: 'private', targetId: '999', text: 'hi' }, toolCtx()), /不在白名单/);
  await assert.rejects(() => qqMembers.execute({ groupId: '999' }, toolCtx()), /不在白名单/);

  // qq_send: message, poke, qzone
  const groupSend = await qqSend.execute({ action: 'message', kind: 'group', targetId: '200', text: '我来接话了' }, toolCtx());
  const ownerSend = await qqSend.execute({ action: 'message', kind: 'private', targetId: '100', text: '吃了吗' }, toolCtx());
  const otherSend = await qqSend.execute({ action: 'message', kind: 'private', targetId: '101', text: '你好' }, toolCtx());
  await qqSend.execute({ action: 'poke', kind: 'group', targetId: '200', userId: '101' }, toolCtx());
  await qqSend.execute({ action: 'qzone', text: '今天天气不错' }, toolCtx());
  assert.deepEqual(sent, [{ kind: 'group', to: '200', parts: '我来接话了' }, { kind: 'private', to: '100', parts: '吃了吗' }, { kind: 'private', to: '101', parts: '你好' }]);
  assert.equal(ownerSend, '已发送 QQ 私聊消息到 100。');
  assert.equal(groupSend, '已发送 QQ 群消息到 200。');
  assert.equal(otherSend, '已发送 QQ 私聊消息到 101。');
  assert.deepEqual(partnerSends, [['吃了吗', true]]);
  assert.deepEqual(pokes, [{ groupId: '200', userId: '101' }]);
  assert.deepEqual(qzones, ['今天天气不错']);

  // qq_recall & qq_react
  await qqRecall.execute({ messageId: '-239574434' }, toolCtx());
  assert.deepEqual(recalls, ['-239574434']);
  await assert.rejects(() => qqRecall.execute({ messageId: 'bad-id' }, toolCtx()), /platformMessageId/);
  await qqReact.execute({ messageId: '42', emoji: '赞' }, toolCtx());
  await qqReact.execute({ messageId: '43', emoji: '78' }, toolCtx());
  assert.deepEqual(reacts, [{ messageId: '42', emojiId: '66' }, { messageId: '43', emojiId: '78' }]);

  // qq_members
  const memOut = await qqMembers.execute({ groupId: '200', search: '小鱼' }, toolCtx()) as string;
  assert.ok(memOut.includes('102'));
  assert.ok(!memOut.includes('101'));

  // qq_file: reads room incoming file by bare name & full path, rejects outside paths, URLs, and binary PDFs
  const fileOut = await qqFile.execute({ path: 'note.txt' }, toolCtx()) as string;
  assert.match(fileOut, /房间里的附件正文/);
  const fullPathOut = await qqFile.execute({ path: join(incomingDir, 'note.txt') }, toolCtx()) as string;
  assert.match(fullPathOut, /房间里的附件正文/);
  const pdfOut = await qqFile.execute({ path: 'doc.pdf' }, toolCtx()) as string;
  assert.match(pdfOut, /二进制/);
  await assert.rejects(() => qqFile.execute({ path: outsideFile }, toolCtx()), /已存到/);
  await assert.rejects(() => qqFile.execute({ path: 'https://example.com/a.txt' }, toolCtx()), /直链/);

  // stop() detaches all 7 tools cleanly
  qq.stop();
  for (const name of ['qq_chats', 'qq_history', 'qq_send', 'qq_recall', 'qq_react', 'qq_members', 'qq_file']) {
    assert.equal(homeAgent.ctx.tools.get(name, homeAgent), undefined);
  }
});

test('被某个 QQ 会话叫醒的这一轮，qq_send 发往当前会话会被拦截避免重复发两条，但戳一戳与发往别的会话照常放行（#93）', async t => {
  const sent: Array<{ kind: string; to: string; parts: unknown }> = [];
  const pokes: Array<{ groupId?: string; userId: string }> = [];
  let onGroupMessage: ((msg: unknown) => void) | undefined;
  let toolSendResult = '';
  let otherChatResult = '';
  let pokeResult = '';

  const { ctx, cleanup } = await hostFixture(t, async function* () {
    const tool = homeAgent.ctx.tools.get('qq_send', homeAgent)!;
    const tctx = { agent: homeAgent } as unknown as Parameters<typeof tool.execute>[1];
    toolSendResult = await tool.execute({ action: 'message', kind: 'group', targetId: '200', text: '工具里想再发一遍' }, tctx) as string;
    otherChatResult = await tool.execute({ action: 'message', kind: 'private', targetId: '100', text: '去私聊通知一下' }, tctx) as string;
    pokeResult = await tool.execute({ action: 'poke', kind: 'group', targetId: '200', userId: '101' }, tctx) as string;
    yield* textResponse('这是最终回复');
  });

  const homeAgent = (await ctx.agents.create({ sessionId: SessionId('home-93'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const qq = createQqNativeModule({
    ctx,
    home: async () => homeAgent,
    inWorld: s => s.id === homeAgent.id,
    logger: quiet,
    config: () => ({
      enabled: true, wsUrl: 'ws://127.0.0.1:1', accessToken: '',
      allowPrivate: ['100'], ownerQQ: '100', allowGroups: ['200'],
      autoReply: true, contextMessages: 6, batchQuietMs: 0,
      groupTrigger: 'all', groupTriggers: {}, groupKeywords: [],
      mutedUntil: '', forwardOwn: false, aliases: {},
      bridge: { port: 0, token: '', title: '阳台', contextMessages: 6 },
      bindHomeSession: 'owner',
    }),
    transport: opts => {
      onGroupMessage = opts.onGroupMessage;
      return {
        start: async () => {},
        stop: async () => {},
        getState: () => 'online',
        sendGroup: async (to, parts) => { sent.push({ kind: 'group', to, parts }); return { messageId: 'g1' }; },
        sendPrivate: async (to, parts) => { sent.push({ kind: 'private', to, parts }); return { messageId: 'p1' }; },
        sendPoke: async target => { pokes.push(target); },
      };
    },
  });
  qq.start();
  cleanup.push(qq.stop);

  onGroupMessage?.({
    kind: 'group', messageId: 'm-93', groupId: '200', userId: '101', selfId: '999',
    text: '在吗', time: Math.floor(Date.now() / 1000),
    sender: { nickname: '群友' }, segments: [{ type: 'text', data: { text: '在吗' } }],
  });
  for (let i = 0; i < 60 && !sent.some(s => s.kind === 'group'); i++) {
    await new Promise(r => setTimeout(r, 25));
  }

  assert.match(toolSendResult, /直接把要说的话写在最终回复里/);
  assert.match(otherChatResult, /已发送 QQ 私聊消息到 100/);
  assert.match(pokeResult, /发送戳一戳/);
  assert.deepEqual(pokes, [{ groupId: '200', userId: '101' }]);
  assert.deepEqual(sent.filter(s => s.kind === 'group'), [{ kind: 'group', to: '200', parts: '这是最终回复' }]);
  assert.deepEqual(sent.filter(s => s.kind === 'private'), [{ kind: 'private', to: '100', parts: '去私聊通知一下' }]);

  // Turn ended: idle qq_send to group 200 works again
  const tool = homeAgent.ctx.tools.get('qq_send', homeAgent)!;
  const idleRes = await tool.execute({ action: 'message', kind: 'group', targetId: '200', text: '回合外主动发一句' }, { agent: homeAgent } as unknown as Parameters<typeof tool.execute>[1]) as string;
  assert.match(idleRes, /已发送 QQ 群消息到 200/);
});

test('a queued QQ reply never blocks an ongoing browser turn from using qq_send', { timeout: 5000 }, async t => {
  function gate<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  }
  const started = gate<void>();
  const queued = gate<void>();
  const sent = gate<unknown>();
  const toolResult = gate<string>();
  let calls = 0;
  let onGroupMessage: QqTransportOptions['onGroupMessage'];
  const { ctx, cleanup } = await hostFixture(t, async function* () {
    if (++calls === 1) {
      started.resolve();
      await queued.promise;
      const tool = agent.ctx.tools.get('qq_send', agent)!;
      const result = await tool.execute({ kind: 'group', targetId: '200', text: '由网页回合发出' },
        { agent } as unknown as Parameters<typeof tool.execute>[1]);
      toolResult.resolve(String(result));
    }
    yield* textResponse('回话');
  });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('qq-and-browser'), agentOptions: { provider: 'test', model: 'test' } });
  const qq = createQqNativeModule({
    ctx,
    home: async () => { setImmediate(() => queued.resolve()); return agent; },
    config: () => configOf({ groupTrigger: 'all', batchQuietMs: 0, forwardOwn: false }),
    logger: quiet,
    transport: options => {
      onGroupMessage = options.onGroupMessage;
      return {
        start: async () => {}, stop: async () => {}, getState: () => 'online',
        sendGroup: async (_target, parts) => { sent.resolve(parts); return { messageId: 'reply' }; },
        sendPrivate: async () => ({ messageId: 'private' }),
      };
    },
  });
  qq.start();
  cleanup.push(qq.stop);
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '网页请求' }] }));
  await started.promise;
  onGroupMessage?.({ kind: 'group', messageId: 'queued', groupId: '200', userId: '101', selfId: '999', text: 'QQ 请求' });
  assert.match(await toolResult.promise, /已发送 QQ 群消息/);
  assert.equal(await sent.promise, '由网页回合发出');
});

test('QQ 工具容忍可选枚举与分页的空值/零值补位，不猜测发送目标并保留非法值校验', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('好'));
  const homeAgent = (await ctx.agents.create({ sessionId: SessionId('qq-padding-home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const sent: Array<{ kind: string; to: string; parts: string | QqPart[] }> = [];
  const pokes: Array<{ groupId?: string; userId: string }> = [];
  const qzones: string[] = [];
  const historyCalls: Array<{ groupId: string; count: number; beforeSeq?: string }> = [];

  const qq = createQqNativeModule({
    ctx,
    inWorld: session => session.id === homeAgent.id,
    home: async () => homeAgent,
    config: () => configOf({ autoReply: false, groupTrigger: 'all', allowPrivate: ['100', '101'] }),
    logger: quiet,
    transport: () => ({
      start: async () => {},
      stop: async () => {},
      getState: () => 'online',
      async sendGroup(groupId, parts) { sent.push({ kind: 'group', to: groupId, parts }); return { messageId: 'g1' }; },
      async sendPrivate(userId, parts) { sent.push({ kind: 'private', to: userId, parts }); return { messageId: 'p1' }; },
      async getGroupHistory(groupId, count = 10, beforeSeq) {
        historyCalls.push({ groupId, count, beforeSeq });
        return [{ id: 'm1', seq: 10, userId: '101', name: 'A', time: 1, text: 'hi' }];
      },
      async sendPoke(target) { pokes.push(target); },
      async publishQzone(content) { qzones.push(content); return { tid: 'q1' }; },
    }),
  });
  qq.start();
  cleanup.push(qq.stop);

  const qqChats = homeAgent.ctx.tools.get('qq_chats', homeAgent)!;
  const qqHistory = homeAgent.ctx.tools.get('qq_history', homeAgent)!;
  const qqSend = homeAgent.ctx.tools.get('qq_send', homeAgent)!;

  // qq_chats: empty/whitespace kind and 0 limit -> defaults ('all', 20, 0); invalid values rejected
  const cDefault = JSON.parse(await qqChats.execute({}, toolCtx()) as string);
  const cPadded1 = JSON.parse(await qqChats.execute({ kind: '', limit: 0 }, toolCtx()) as string);
  const cPadded2 = JSON.parse(await qqChats.execute({ kind: '   ', offset: 0 }, toolCtx()) as string);
  assert.deepEqual(cPadded1.chats.map((c: { id: string }) => c.id), cDefault.chats.map((c: { id: string }) => c.id));
  assert.deepEqual(cPadded2.chats.map((c: { id: string }) => c.id), cDefault.chats.map((c: { id: string }) => c.id));
  await assert.rejects(() => qqChats.execute({ offset: null as never }, toolCtx()), /must be an integer/);
  await assert.rejects(() => qqChats.execute({ kind: 'channel' }, toolCtx()), /kind/);
  await assert.rejects(() => qqChats.execute({ limit: -1 }, toolCtx()), /limit/);
  await assert.rejects(() => qqChats.execute({ limit: 101 }, toolCtx()), /limit/);
  await assert.rejects(() => qqChats.execute({ offset: -1 }, toolCtx()), /offset/);

  // qq_history: empty/whitespace kind, 0 limit, empty/whitespace beforeSeq -> defaults ('group', 10, undefined)
  const h1 = JSON.parse(await qqHistory.execute({ targetId: '200', kind: '', limit: 0, beforeSeq: '' }, toolCtx()) as string);
  const h2 = JSON.parse(await qqHistory.execute({ targetId: '200', kind: '   ', beforeSeq: '   ' }, toolCtx()) as string);
  assert.equal(h1.kind, 'group');
  assert.equal(h2.kind, 'group');
  assert.deepEqual(historyCalls, [{ groupId: '200', count: 10, beforeSeq: undefined }, { groupId: '200', count: 10, beforeSeq: undefined }]);
  await assert.rejects(() => qqHistory.execute({ targetId: '200', kind: 'dm' }, toolCtx()), /kind/);
  await assert.rejects(() => qqHistory.execute({ targetId: '200', limit: -1 }, toolCtx()), /limit/);
  await assert.rejects(() => qqHistory.execute({ targetId: '200', limit: 21 }, toolCtx()), /limit/);
  await assert.rejects(() => qqHistory.execute({ targetId: '200', beforeSeq: 'abc' }, toolCtx()), /游标/);
  await assert.rejects(() => qqHistory.execute({ targetId: '' }, toolCtx()), /targetId/);

  // qq_send: empty action -> default 'message', never guesses target or qzone
  await qqSend.execute({ action: '', kind: 'private', targetId: '101', text: '补位消息' }, toolCtx());
  await qqSend.execute({ action: 'poke', kind: 'private', targetId: '101', userId: '' }, toolCtx());
  await qqSend.execute({ action: 'qzone', kind: '', targetId: '', userId: '', text: '补位说说' }, toolCtx());
  assert.deepEqual(sent, [{ kind: 'private', to: '101', parts: '补位消息' }]);
  assert.deepEqual(pokes, [{ userId: '101' }]);
  assert.deepEqual(qzones, ['补位说说']);
  await assert.rejects(() => qqSend.execute({ action: '', text: '没给目标' }, toolCtx()), /kind 必须是/);
  await assert.rejects(() => qqSend.execute({ action: 'recall', kind: 'private', targetId: '101', text: 'x' }, toolCtx()), /action 只能是/);
  await assert.rejects(() => qqSend.execute({ action: 'message', kind: '', targetId: '101', text: 'x' }, toolCtx()), /kind 必须是/);
  await assert.rejects(() => qqSend.execute({ action: 'poke', kind: 'group', targetId: '200', userId: '' }, toolCtx()), /userId/);
  await assert.rejects(() => qqSend.execute({ action: 'message', kind: 'private', targetId: '101', text: '' }, toolCtx()), /非空 text/);
});

test('QQ 工具通过真实 DSH 工具调用入口处理补位并拒绝缺失目标', async t => {
  const sent: Array<{ kind: string; to: string; parts: string | QqPart[] }> = [];
  let step = 0;
  async function* call(name: string, args: object): AsyncIterable<StreamChunk> {
    const id = ToolCallId(`${name}-${step}`);
    const block = { type: 'tool-call' as const, id, name, arguments: JSON.stringify(args) };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const { ctx, cleanup, errors } = await hostFixture(t, () => {
    const idx = step++;
    if (idx === 0) return call('qq_chats', { kind: '', limit: 0, offset: 0 });
    if (idx === 1) return call('qq_history', { targetId: '200', kind: '', limit: 0, beforeSeq: '' });
    if (idx === 2) return call('qq_send', { action: '', kind: 'private', targetId: '101', text: '真实DSH补位' });
    if (idx === 3) return call('qq_send', { action: '', kind: '', targetId: '', text: '无目标不该发' });
    if (idx === 4) return call('qq_chats', { offset: null });
    return textResponse('好');
  });
  const homeAgent = (await ctx.agents.create({ sessionId: SessionId('qq-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const qq = createQqNativeModule({
    ctx,
    inWorld: session => session.id === homeAgent.id,
    home: async () => homeAgent,
    config: () => configOf({ autoReply: false, groupTrigger: 'all', allowPrivate: ['100', '101'] }),
    logger: quiet,
    transport: () => ({
      start: async () => {},
      stop: async () => {},
      getState: () => 'online',
      async sendGroup(groupId, parts) { sent.push({ kind: 'group', to: groupId, parts }); return { messageId: 'g1' }; },
      async sendPrivate(userId, parts) { sent.push({ kind: 'private', to: userId, parts }); return { messageId: 'p1' }; },
      async getGroupHistory() { return [{ id: 'm1', seq: 10, userId: '101', name: 'A', time: 1, text: 'hi' }]; },
    }),
  });
  qq.start();
  cleanup.push(qq.stop);

  homeAgent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '试试QQ工具' }] }));
  await homeAgent.whenIdle();

  assert.equal(errors.length, 0);
  const results = homeAgent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 5);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, false);
  assert.equal(results[1]!.data.message.isError, false);
  assert.equal(results[2]!.data.message.isError, false);
  assert.deepEqual(sent, [{ kind: 'private', to: '101', parts: '真实DSH补位' }]);
  assert.equal(results[3]!.data.message.isError, true);
  assert.match(msgText(3), /kind 必须是/);
  assert.equal(results[4]!.data.message.isError, true);
  assert.match(msgText(4), /must be an integer/);
});
