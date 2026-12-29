import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
import type { GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createTelegramApi, type TelegramMessage, type TelegramUpdate } from '../../src/ecosystem/telegram/api.ts';
import { resolveTelegramConfig, type TelegramConfig } from '../../src/ecosystem/telegram/config.ts';
import { createTelegramTextLine, type TelegramInboundNotice, type TelegramTextLineConfig, type TelegramTextLineReplyInput } from '../../src/ecosystem/telegram/index.ts';
import { createTelegramModule } from '../../src/ecosystem/telegram/module.ts';
import { createTelegramMedia } from '../../src/ecosystem/telegram/media.ts';
import { openTelegramState } from '../../src/ecosystem/telegram/state.ts';
import { hostFixture, textResponse } from '../hostFixture.ts';
import { startFakeBotApi } from './fakeBotApi.ts';

async function waitFor(check: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${what}`);
    await new Promise<void>(resolve => setTimeout(resolve, 5));
  }
}

const GROUP = -100123;
const GROUP_CHAT = { id: GROUP, type: 'supergroup' as const, title: '测试群' };
const FROM = { id: 7, is_bot: false, first_name: '小明' };

function privateUpdate(updateId: number, messageId: number, text: string): TelegramUpdate {
  return {
    update_id: updateId,
    message: { message_id: messageId, date: 1_700_000_000 + updateId, chat: { id: 42, type: 'private', first_name: 'Alice' }, from: { id: 42, is_bot: false, first_name: 'Alice' }, text },
  };
}

function dmUpdate(updateId: number, messageId: number, chatId: number, text: string): TelegramUpdate {
  const name = `User${chatId}`;
  return {
    update_id: updateId,
    message: { message_id: messageId, date: 1_700_000_000 + updateId, chat: { id: chatId, type: 'private', first_name: name }, from: { id: chatId, is_bot: false, first_name: name }, text },
  };
}

function lastUserText(request: GenerateOptions): string {
  const words = request.messages.filter(message => message.source?.kind === 'user').at(-1);
  return words?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('') ?? '';
}

function groupUpdate(updateId: number, messageId: number, text: string, entities?: TelegramMessage['entities']): TelegramUpdate {
  return {
    update_id: updateId,
    message: { message_id: messageId, date: 1_700_000_000 + updateId, chat: GROUP_CHAT, from: FROM, text, ...(entities === undefined ? {} : { entities }) },
  };
}

async function textLine(t: test.TestContext, config: TelegramTextLineConfig, media?: import('../../src/ecosystem/telegram/media.ts').TelegramMedia, answer = '好的') {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-m5b-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const replies: TelegramTextLineReplyInput[] = [];
  const notices: TelegramInboundNotice[] = [];
  const line = createTelegramTextLine({
    api, state, config,
    reply: input => { replies.push(input); return answer; },
    onInbound: notice => notices.push(notice),
    ...(media === undefined ? {} : { media }),
    sleep: async () => {},
    random: () => 0,
  });
  t.after(() => line.stop());
  return { line, fake, state, replies, notices };
}

test('M5b textline：autoReply=false 收到但不理（不调 reply，onInbound replied:false）', async t => {
  const h = await textLine(t, { allowUsers: ['42'], autoReply: false });
  h.fake.pushUpdate(privateUpdate(100, 11, '在吗'));
  const summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 0);
  assert.equal(summary.ignored, 1);
  assert.equal(h.replies.length, 0);
  assert.equal(h.fake.requestsFor('sendMessage').length, 0);
  assert.equal(h.notices.length, 1);
  assert.equal(h.notices[0]!.replied, false);
});

test('M5b textline：mutedUntil 未来不回，过期恢复', async t => {
  const config: TelegramTextLineConfig = { allowUsers: ['42'], mutedUntil: new Date(Date.now() + 60_000).toISOString() };
  const h = await textLine(t, config);
  h.fake.pushUpdate(privateUpdate(100, 11, '在吗'));
  let summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 0);
  assert.equal(h.fake.requestsFor('sendMessage').length, 0);
  config.mutedUntil = '';
  h.fake.pushUpdate(privateUpdate(101, 12, '在吗2'));
  summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  assert.equal(h.fake.requestsFor('sendMessage').length, 1);
});

test('M5b textline：batchQuietMs 把同一会话几句攒成一轮（合并正文、以最后一条为回复目标）', async t => {
  const h = await textLine(t, { allowUsers: ['42'], batchQuietMs: 30 });
  h.fake.pushUpdate(privateUpdate(100, 11, '第一句'));
  h.fake.pushUpdate(privateUpdate(101, 12, '第二句'));
  const summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 2);
  assert.equal(summary.sent, 0);
  assert.equal(h.replies.length, 0);
  await waitFor(() => h.replies.length === 1, 'batch flushed');
  await waitFor(() => h.fake.requestsFor('sendMessage').length === 1, 'batch sent');
  assert.equal(h.replies[0]!.text, '第一句\n第二句');
  assert.equal(h.replies[0]!.message.message_id, 12);
  assert.equal(h.fake.requestsFor('sendMessage').length, 1);
  await waitFor(() => h.state.data.counters.received === 2, 'batch received counter updated');
  assert.equal(h.state.data.counters.received, 2);
});

test('M5b textline：批内多句写 [[quote]] 时只引用本批最后一条入站消息，第一条气泡带标记外的正文', async t => {
  const h = await textLine(t, { allowUsers: ['42'], batchQuietMs: 30 }, undefined, '[[quote]]收到啦');
  h.fake.pushUpdate(privateUpdate(100, 11, '第一句'));
  h.fake.pushUpdate(privateUpdate(101, 12, '第二句'));
  const summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 2);
  await waitFor(() => h.fake.requestsFor('sendMessage').length === 1, 'batch quote sent');
  const sent = h.fake.requestsFor('sendMessage')[0]!;
  assert.equal(sent.params.text, '收到啦');
  assert.deepEqual(sent.params.reply_parameters, { message_id: 12, allow_sending_without_reply: true });
});

test('M5b textline：contextMessages 群聊上下文（含她上一轮的回复），没叫她的群消息也入上下文并报 onInbound', async t => {
  const h = await textLine(t, { allowGroups: [String(GROUP)], groupTrigger: 'mention', contextMessages: 4 });
  h.fake.pushUpdate(groupUpdate(100, 1, '大家好'));
  let summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 0);
  assert.equal(h.notices.length, 1);
  assert.equal(h.notices[0]!.replied, false);

  h.fake.pushUpdate(groupUpdate(101, 2, '@test_bot 在吗', [{ type: 'mention', offset: 0, length: 9 }]));
  summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  assert.ok(h.replies[0]!.context?.some(item => item.text === '大家好'), '没叫她的群消息也进了上下文');

  h.fake.pushUpdate(groupUpdate(102, 3, '@test_bot 再说说', [{ type: 'mention', offset: 0, length: 9 }]));
  await h.line.pollOnce({ timeout: 0 });
  const context = h.replies[1]!.context ?? [];
  assert.ok(context.some(item => item.text === '好的'), '包含她上一轮的回复');
  assert.ok(context.some(item => item.text === '@test_bot 在吗'));
  assert.ok(!context.some(item => item.text === '@test_bot 再说说'), '不含当前这条');
  assert.equal(h.notices.filter(notice => notice.replied).length, 2);
});

function fakeCtx() {
  const listeners = new Map<string, Array<(...args: any[]) => any>>();
  const ctx = {
    on: (name: string, fn: (...args: any[]) => any) => {
      const list = listeners.get(name) ?? [];
      list.push(fn); listeners.set(name, list);
      return () => {};
    },
  } as unknown as Context;
  return { ctx, emit: (name: string, ...args: unknown[]) => { for (const fn of listeners.get(name) ?? []) fn(...args); } };
}

function moduleDeps(over: {
  ctx: Context; config: TelegramConfig; api: ReturnType<typeof createTelegramApi>;
  store?: unknown; isHome?: (id: string) => boolean; inWorld?: (session: { id: string }) => boolean;
}) {
  return {
    ctx: over.ctx,
    host: {} as never,
    store: over.store ?? { channelSession: () => undefined, bindChannelSession: () => {}, channelKey: () => undefined, readPage: async () => ({ records: [], nextCursor: undefined }), readTurn: async () => [] },
    roomDir: 'Z:/none', roomTitle: '房间', agentPreset: 'test',
    logger: { info() {}, warn() {}, error() {} },
    config: () => over.config,
    consoleEnabled: () => true,
    api: over.api,
    sleep: async () => {},
    pollTimeoutSec: 0,
    ...(over.isHome === undefined ? {} : { isHome: over.isHome }),
    ...(over.inWorld === undefined ? {} : { inWorld: over.inWorld as never }),
  } as Parameters<typeof createTelegramModule>[0];
}

test('M5b module：非触发群消息进 unread presence（ElsewhereSource.news）与 groupSpokeSince，并进 recentMessages', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const { ctx } = fakeCtx();
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, allowGroups: [String(GROUP)], groupTrigger: 'mention' });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule(moduleDeps({ ctx, config, api }));
  t.after(() => module.stop());
  fake.pushUpdate(groupUpdate(100, 1, '群里随便聊'));
  module.start();
  await waitFor(() => module.elsewhere.news(new Date(), { id: 's' } as never).length > 0, 'telegram unread news');
  const news = module.elsewhere.news(new Date(), { id: 's' } as never);
  assert.match(news[0]!.text, /Telegram 群「测试群」1 条我还没看到/);
  assert.equal(module.groupSpokeSince(new Date(), Date.now() - 5_000), true);
  assert.equal(module.recentMessages().length, 1);
  assert.equal(module.recentMessages()[0]!.direction, 'in');
});

test('M5b module：forwardOwn 只把 schedule 轮次说的话推给 owner；user / dsh-world-life 不推', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const { ctx, emit } = fakeCtx();
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, ownerTelegramId: '42', forwardOwn: true });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule(moduleDeps({ ctx, config, api, isHome: id => id === 'home' }));
  t.after(() => module.stop());
  module.start();

  const session = { id: 'home' };
  emit('session/event', session, { type: 'turn/start' });
  emit('session/event', session, { type: 'user/message', data: { source: { kind: 'schedule' } } });
  emit('session/event', session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '[[quote]]该喝水了' }] }, interrupted: false } });
  emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await waitFor(() => fake.requestsFor('sendMessage').length === 1, 'forwardOwn sent');
  assert.equal(fake.requestsFor('sendMessage')[0]!.params.chat_id, '42');
  assert.equal(fake.requestsFor('sendMessage')[0]!.params.text, '该喝水了');
  assert.equal('reply_parameters' in fake.requestsFor('sendMessage')[0]!.params, false, '排程没有可引用来源');

  emit('session/event', session, { type: 'turn/start' });
  emit('session/event', session, { type: 'user/message', data: { source: { kind: 'user' } } });
  emit('session/event', session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '普通回话' }] }, interrupted: false } });
  emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  emit('session/event', session, { type: 'turn/start' });
  emit('session/event', session, { type: 'user/message', data: { source: { kind: 'dsh-world-life' } } });
  emit('session/event', session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '生活线' }] }, interrupted: false } });
  emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await new Promise<void>(resolve => setTimeout(resolve, 30));
  assert.equal(fake.requestsFor('sendMessage').length, 1, 'user / dsh-world-life 不转');

  // 别的非家会话也不转
  emit('session/event', { id: 'other' }, { type: 'turn/start' });
  emit('session/event', { id: 'other' }, { type: 'user/message', data: { source: { kind: 'schedule' } } });
  emit('session/event', { id: 'other' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '别处' }] }, interrupted: false } });
  emit('session/event', { id: 'other' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await new Promise<void>(resolve => setTimeout(resolve, 30));
  assert.equal(fake.requestsFor('sendMessage').length, 1);
});

test('M5b module：in-world agent 挂上 7 个 telegram 工具；stop 后卸下', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('ok'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-tools-agent'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, allowUsers: ['42'] });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule(moduleDeps({ ctx, config, api, inWorld: () => true }));
  t.after(() => module.stop());
  module.start();
  const names = ['telegram_chats', 'telegram_history', 'telegram_send', 'telegram_recall', 'telegram_react', 'telegram_members', 'telegram_file'];
  for (const name of names) assert.ok(agent.ctx.tools.get(name, agent), name);
  module.stop();
  for (const name of names) assert.equal(agent.ctx.tools.get(name, agent), undefined, `stop 后 ${name} 卸下`);
});

test('M5b module：telegram_send 主动发消息写入 dsh-world-channel-outgoing，近期记忆块按 via/sent/正文渲染', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('ok'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-outgoing-agent'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, allowUsers: ['42'], allowGroups: [String(GROUP)] });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({ ...moduleDeps({ ctx, config, api, inWorld: () => true }), worldId: 'fish' } as never);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');
  const tool = agent.ctx.tools.get('telegram_send', agent)!;
  const deferred: unknown[] = [];
  const res = await tool.execute(
    { kind: 'group', targetId: String(GROUP), text: '[[quote]]主动问候' },
    { agent, deferContext: (msg: unknown) => deferred.push(msg) } as unknown as Parameters<typeof tool.execute>[1],
  );
  assert.match(String(res), /已发送 Telegram 群消息/);
  assert.equal(deferred.length, 1);
  assert.equal(fake.requestsFor('sendMessage')[0]!.params.text, '主动问候');
  assert.equal('reply_parameters' in fake.requestsFor('sendMessage')[0]!.params, false, '主动发送没有可引用来源');
  const msg = deferred[0] as { source: { kind: string; form: string; worldId?: string; identity: { channel: string; accountId: string; conversationType?: string; conversationId: string; speakerId: string }; messages: Array<{ type: string; text: string }>; delivery: { status: string; confirmed: number; total: number } } };
  assert.equal(msg.source.kind, 'dsh-world-channel-outgoing');
  assert.equal(msg.source.form, 'recall');
  assert.equal(msg.source.worldId, 'fish');
  assert.equal(msg.source.identity.channel, 'telegram');
  assert.equal(msg.source.identity.accountId, '777');
  assert.equal(msg.source.identity.speakerId, 'telegram:777');
  assert.equal(msg.source.identity.conversationType, 'group');
  assert.equal(msg.source.identity.conversationId, String(GROUP));
  assert.deepEqual(msg.source.messages, [{ type: 'text', text: '主动问候' }]);
  assert.deepEqual(msg.source.delivery, { status: 'sent', confirmed: 1, total: 1 });
  const { extractConversationRecords } = await import('dsh-world-core/internal/archive');
  const extracted = extractConversationRecords({ type: 'user/message', seq: 1, time: Date.parse('2026-10-23T12:00:00.000Z'), surfaceOp: 'append', data: msg } as never, {
    worldId: 'fish', header: { id: 'home', origin: 'user', delegationDepth: 0 } as never, inheritedEventCount: 0, turn: 1,
  });
  assert.equal(extracted.length, 1);
  const { renderRecentMessages } = await import('dsh-world-core/internal/history');
  const { WORLD_CHANNEL_REGISTRY } = await import('../../src/channels.ts');
  const text = renderRecentMessages(extracted, 'UTC', { companion: '鲸鲸', partner: '伙伴' }, { channels: WORLD_CHANNEL_REGISTRY });
  const row = JSON.parse(text.split('\n')[1]!);
  assert.equal(row.via, 'Telegram群「-100123」');
  assert.equal(row.sent, '已发');
  assert.equal(row.content, '主动问候');
});

test('M5b module：401 fault 通过 onFault 报出去（core faults 列表用）', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  fake.failOnce('getUpdates', 401, 'Unauthorized');
  const { ctx } = fakeCtx();
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const faults: Array<string | undefined> = [];
  const deps = moduleDeps({ ctx, config, api });
  (deps as { onFault?: (message: string | undefined) => void }).onFault = message => { faults.push(message); };
  const module = createTelegramModule(deps);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().fault !== null, 'fault');
  assert.ok(faults.some(message => message !== undefined && /401/.test(message)));
});

test('M5b textline：相册 media_group_id 合批 → admitAlbum 一次、caption 作正文', async t => {
  const albumCalls: TelegramMessage[][] = [];
  const media = {
    admit: async () => ({ blocks: [], hasMedia: false }),
    admitAlbum: async (messages: TelegramMessage[]) => { albumCalls.push([...messages]); return { blocks: [{ type: 'text' as const, text: '[相册2张]' }], hasMedia: true }; },
    cleanupTmp: async () => 0,
  };
  const h = await textLine(t, { allowUsers: ['42'], batchQuietMs: 30 }, media as never);
  const photo = (id: string) => [{ file_id: id, file_unique_id: `u-${id}`, width: 10, height: 10 }];
  h.fake.pushUpdate({ update_id: 100, message: { message_id: 11, date: 1_700_000_100, chat: { id: 42, type: 'private', first_name: 'Alice' }, from: { id: 42, is_bot: false, first_name: 'Alice' }, photo: photo('p1'), caption: '看这两张', media_group_id: 'g1' } });
  h.fake.pushUpdate({ update_id: 101, message: { message_id: 12, date: 1_700_000_101, chat: { id: 42, type: 'private', first_name: 'Alice' }, from: { id: 42, is_bot: false, first_name: 'Alice' }, photo: photo('p2'), media_group_id: 'g1' } });
  await h.line.pollOnce({ timeout: 0 });
  await waitFor(() => h.replies.length === 1, 'album reply');
  assert.equal(albumCalls.length, 1);
  assert.equal(albumCalls[0]!.length, 2);
  assert.equal(h.replies[0]!.text, '看这两张');
  assert.deepEqual(h.replies[0]!.images, [{ type: 'text', text: '[相册2张]' }]);
});

test('M5b-fix F1：batch 模式相册只 admit 一次（getFile 2 次 / saveImages 2 次）', async t => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-album-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  fake.addFile({ file_id: 'p1', file_path: 'a/1.png', bytes: PNG });
  fake.addFile({ file_id: 'p2', file_path: 'a/2.png', bytes: PNG });
  const saved: unknown[] = [];
  const store = {
    saveImages: async (inputs: unknown[]) => {
      saved.push(...inputs);
      return inputs.map((_, i) => ({ attachmentId: `x${saved.length}-${i}`, mediaType: 'image/png', bytes: 1, width: 1, height: 1 }));
    },
  };
  const state = openTelegramState(join(dir, 'telegram.json'));
  const media = createTelegramMedia({ api, store: store as never, roomDir: dir });
  let replies = 0;
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'], batchQuietMs: 30 }, media,
    reply: () => { replies += 1; return 'ok'; }, sleep: async () => {},
  });
  t.after(() => line.stop());
  const albumMsg = (id: number) => ({
    update_id: id,
    message: {
      message_id: id, date: 1_700_000_000 + id,
      chat: { id: 42, type: 'private' as const, first_name: 'C' },
      from: { id: 42, is_bot: false, first_name: 'C' },
      photo: [{ file_id: `p${id}`, file_unique_id: `u${id}`, width: 1, height: 1 }],
      media_group_id: 'g1',
    },
  });
  fake.pushUpdate(albumMsg(1));
  fake.pushUpdate(albumMsg(2));
  await line.pollOnce({ timeout: 0 });
  await waitFor(() => replies === 1, 'album replied');
  assert.equal(fake.requestsFor('getFile').length, 2, '两张图各一次 getFile');
  assert.equal(saved.length, 2, '两张图各一次 saveImages');
});

test('M5b-fix F1：batch 模式单条相册回退单条 admit（不丢图）', async t => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-album-single-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  fake.addFile({ file_id: 'p1', file_path: 'a/1.png', bytes: PNG });
  const saved: unknown[] = [];
  const store = { saveImages: async (inputs: unknown[]) => { saved.push(...inputs); return inputs.map(() => ({ attachmentId: 'x', mediaType: 'image/png', bytes: 1, width: 1, height: 1 })); } };
  const state = openTelegramState(join(dir, 'telegram.json'));
  const media = createTelegramMedia({ api, store: store as never, roomDir: dir });
  let replies = 0;
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'], batchQuietMs: 30 }, media,
    reply: () => { replies += 1; return 'ok'; }, sleep: async () => {},
  });
  t.after(() => line.stop());
  fake.pushUpdate({ update_id: 1, message: { message_id: 1, date: 1_700_000_001, chat: { id: 42, type: 'private', first_name: 'C' }, from: { id: 42, is_bot: false, first_name: 'C' }, photo: [{ file_id: 'p1', file_unique_id: 'u1', width: 1, height: 1 }], media_group_id: 'solo' } });
  await line.pollOnce({ timeout: 0 });
  await waitFor(() => replies === 1, 'single album replied');
  assert.equal(fake.requestsFor('getFile').length, 1);
  assert.equal(saved.length, 1);
});

test('M5b module：自动回复默认不引用；模型写 [[quote]] 才引用本条，提示进上下文且正文与 recent 不留标记', async t => {
  const requests: GenerateOptions[] = [];
  const replies = ['好的', '[[quote]]收到'];
  const { ctx } = await hostFixture(t, request => {
    requests.push(request);
    return textResponse(replies[requests.length - 1] ?? '好的');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-optional-quote-home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, allowUsers: ['42'], ownerTelegramId: '42', forwardOwn: false, batchQuietMs: 0 });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({
    ...moduleDeps({ ctx, config, api, isHome: () => true, inWorld: () => true }),
    worldId: 'fish', home: () => Promise.resolve(agent),
  } as never);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');

  fake.pushUpdate(privateUpdate(700, 31, '在吗'));
  await waitFor(() => fake.requestsFor('sendMessage').length >= 1, 'plain auto reply');
  const plain = fake.requestsFor('sendMessage')[0]!;
  assert.equal(String(plain.params.chat_id), '42');
  assert.equal(plain.params.text, '好的');
  assert.equal('reply_parameters' in plain.params, false, '模型没写 [[quote]]，自动回复不带引用');
  assert.ok(JSON.stringify(requests[0]!.messages).includes('如果想引用本批最后一条可引用的 Telegram 消息，在回复中写 [[quote]]'), '按需引用提示随上下文给到模型');

  fake.pushUpdate(privateUpdate(701, 32, '再问一句'));
  await waitFor(() => fake.requestsFor('sendMessage').length >= 2, 'quoted auto reply');
  const quoted = fake.requestsFor('sendMessage')[1]!;
  assert.equal(quoted.params.text, '收到');
  assert.deepEqual(quoted.params.reply_parameters, { message_id: 32, allow_sending_without_reply: true });
  assert.ok(!JSON.stringify(fake.calls).includes('[[quote]]'), '控制标记不能发给 Telegram');

  const recentOut = module.recentMessages().filter(message => message.direction === 'out');
  assert.deepEqual(recentOut.slice(-2).map(message => message.text), ['好的', '收到']);
});

test('M5b 修复：家会话自动回复送达，结束后 telegram_send 的主动发送可用', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('ok'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-home-target'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi(); t.after(() => fake.close());
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, allowUsers: ['42'], allowGroups: ['-100999'], ownerTelegramId: '42', forwardOwn: false, batchQuietMs: 0 });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({ ...moduleDeps({ ctx, config, api, isHome: () => true, inWorld: () => true }), worldId: 'fish', home: () => Promise.resolve(agent) } as never);
  t.after(() => module.stop()); module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');
  fake.pushUpdate(privateUpdate(700, 31, '在吗'));
  await waitFor(() => module.status().counters.received === 1 && fake.requestsFor('sendMessage').length >= 1, 'home auto reply and release');
  const tool = agent.ctx.tools.get('telegram_send', agent)!;
  const success = fake.requestsFor('sendMessage').at(-1)!;
  assert.equal(String(success.params.chat_id), '42');
  assert.equal(success.params.text, 'ok');
  // received 在回复守卫释放之后更新，此时主动发送必须可用。
  const resent = await tool.execute({ kind: 'private', targetId: '42', text: '[偷笑]主动' }, { agent } as unknown as Parameters<typeof tool.execute>[1]);
  assert.match(String(resent), /已发送/);
  assert.equal(fake.requestsFor('sendMessage').length >= 2, true);
});

test('M5b 修复：主动发送气泡与排程正文的多气泡都在两次 sendMessage 之间等待 2500–6000ms，且转换表情', async t => {
  const waits: number[] = [];
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const { ctx } = await hostFixture(t, () => textResponse('ok'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-delay-agent'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, ownerTelegramId: '42', allowGroups: ['-100999'], forwardOwn: true });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({ ...moduleDeps({ ctx, config, api, isHome: () => true, inWorld: () => true }), sleep: async (ms: number) => { waits.push(ms); }, random: () => 0.5 } as never);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');
  const tool = agent.ctx.tools.get('telegram_send', agent)!;
  waits.length = 0;
  await tool.execute({ kind: 'group', targetId: '-100999', text: '一[偷笑]\n\n二[月亮]\n\n三' }, { agent } as unknown as Parameters<typeof tool.execute>[1]);
  await waitFor(() => fake.requestsFor('sendMessage').length >= 3, 'tool bubbles');
  assert.deepEqual(waits.slice(0, 2), [4250, 4250]);
  assert.deepEqual(fake.requestsFor('sendMessage').map(r => r.params.text), ['一🤭', '二🌙', '三']);
});

test('M5b 修复：forwardOwn 排程多气泡之间也等待且转换表情', async t => {
  const waits: number[] = [];
  const fake = await startFakeBotApi(); t.after(() => fake.close());
  const { ctx, emit } = fakeCtx();
  const config = resolveTelegramConfig({ enabled: true, botToken: fake.token, ownerTelegramId: '42', forwardOwn: true });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({ ...moduleDeps({ ctx, config, api, isHome: () => true }), sleep: async (ms: number) => { waits.push(ms); }, random: () => 0.5 } as never);
  t.after(() => module.stop()); module.start();
  emit('session/event', { id: 'home' }, { type: 'turn/start' });
  emit('session/event', { id: 'home' }, { type: 'user/message', data: { source: { kind: 'schedule' } } });
  emit('session/event', { id: 'home' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '甲[偷笑]\n\n乙[月亮]' }] }, interrupted: false } });
  emit('session/event', { id: 'home' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await waitFor(() => fake.requestsFor('sendMessage').length === 2, 'forward bubbles');
  assert.deepEqual(waits, [4250]);
  assert.deepEqual(fake.requestsFor('sendMessage').map(r => r.params.text), ['甲🤭', '乙🌙']);
});

test('M5b module：不同会话的自动回复重叠时各自保持拦截，先结束的一轮不会解除另一轮', async t => {
  const started = { A: false, B: false };
  let releaseA!: () => void;
  let releaseB!: () => void;
  const gateA = new Promise<void>(resolve => { releaseA = resolve; });
  const gateB = new Promise<void>(resolve => { releaseB = resolve; });
  const { ctx } = await hostFixture(t, async function* (request) {
    const text = lastUserText(request);
    if (text.includes('from-A')) {
      assert.equal(started.A, false);
      started.A = true;
      await gateA;
      yield* textResponse('auto-A');
      return;
    }
    if (text.includes('from-B')) {
      assert.equal(started.B, false);
      started.B = true;
      await gateB;
      yield* textResponse('auto-B');
      return;
    }
    assert.fail(`unexpected model request: ${text}`);
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-overlap-targets'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const config = resolveTelegramConfig({
    enabled: true, botToken: fake.token, allowUsers: ['42', '43'], ownerTelegramId: '42',
    forwardOwn: false, batchQuietMs: 30, bindHomeSession: 'all',
  });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({
    ...moduleDeps({ ctx, config, api, isHome: () => true, inWorld: () => true }),
    worldId: 'fish', home: () => Promise.resolve(agent),
  } as never);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');
  const tool = agent.ctx.tools.get('telegram_send', agent)!;
  const trySend = (targetId: string, text: string) =>
    tool.execute({ kind: 'private', targetId, text }, { agent } as unknown as Parameters<typeof tool.execute>[1]);

  try {
    fake.pushUpdate(dmUpdate(800, 41, 42, 'from-A'));
    await waitFor(() => started.A, 'A model started');
    fake.pushUpdate(dmUpdate(801, 51, 43, 'from-B'));
    await waitFor(() => module.recentMessages().some(message => message.direction === 'in' && message.conversationId === '43' && message.text === 'from-B'), 'B inbound observed');
    // 合批定时器先于本次等待触发并同步登记目标；这里只给登记留下 quiet 窗口之后的余量，不轮询 telegram_send。
    await new Promise<void>(resolve => setTimeout(resolve, 70));

    assert.match(String(await trySend('42', 'manual-A')), /直接.*最终回复/);
    assert.match(String(await trySend('43', 'manual-B')), /直接.*最终回复/);
    assert.equal(fake.requestsFor('sendMessage').length, 0, '两个会话都活跃时两条主动发送都必须被拦下');

    releaseA();
    await waitFor(() => started.B, 'B model started');
    await waitFor(() => module.status().counters.received === 1, 'A finished and released in finally');
    const afterA = fake.requestsFor('sendMessage');
    assert.equal(afterA.length, 1);
    assert.equal(String(afterA[0]!.params.chat_id), '42');
    assert.equal(afterA[0]!.params.text, 'auto-A');

    assert.match(String(await trySend('43', 'manual-B-still-active')), /直接.*最终回复/);
    assert.equal(fake.requestsFor('sendMessage').length, 1, 'A 的释放不能解除仍在处理的 B');

    releaseB();
    await waitFor(() => module.status().counters.received === 2, 'B finished and released in finally');
    await waitFor(() => fake.requestsFor('sendMessage').length >= 2, 'B auto reply sent');
    const autoB = fake.requestsFor('sendMessage').at(-1)!;
    assert.equal(String(autoB.params.chat_id), '43');
    assert.equal(autoB.params.text, 'auto-B');

    assert.match(String(await trySend('43', 'manual-after-all')), /已发送/);
    await waitFor(() => fake.requestsFor('sendMessage').length >= 3, 'manual send after release');
    assert.equal(fake.requestsFor('sendMessage').at(-1)!.params.text, 'manual-after-all');
  } finally {
    releaseA();
    releaseB();
  }
});

test('M5b module：同一会话两轮自动回复重叠时，第一轮释放后目标仍保持拦截直到第二轮结束', async t => {
  const started = { first: false, second: false };
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const gateFirst = new Promise<void>(resolve => { releaseFirst = resolve; });
  const gateSecond = new Promise<void>(resolve => { releaseSecond = resolve; });
  const { ctx } = await hostFixture(t, async function* (request) {
    const text = lastUserText(request);
    if (text.includes('same-target-first')) {
      assert.equal(started.first, false);
      started.first = true;
      await gateFirst;
      yield* textResponse('reply-first');
      return;
    }
    if (text.includes('same-target-second')) {
      assert.equal(started.second, false);
      started.second = true;
      await gateSecond;
      yield* textResponse('reply-second');
      return;
    }
    assert.fail(`unexpected model request: ${text}`);
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-overlap-same-target'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const config = resolveTelegramConfig({
    enabled: true, botToken: fake.token, allowUsers: ['42'], ownerTelegramId: '42',
    forwardOwn: false, batchQuietMs: 30, bindHomeSession: 'all',
  });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({
    ...moduleDeps({ ctx, config, api, isHome: () => true, inWorld: () => true }),
    worldId: 'fish', home: () => Promise.resolve(agent),
  } as never);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');
  const tool = agent.ctx.tools.get('telegram_send', agent)!;
  const trySend = (text: string) =>
    tool.execute({ kind: 'private', targetId: '42', text }, { agent } as unknown as Parameters<typeof tool.execute>[1]);

  try {
    fake.pushUpdate(privateUpdate(820, 61, 'same-target-first'));
    await waitFor(() => started.first, 'first model started');
    fake.pushUpdate(privateUpdate(821, 62, 'same-target-second'));
    await waitFor(() => module.recentMessages().some(message => message.direction === 'in' && message.text === 'same-target-second'), 'second inbound observed');
    await new Promise<void>(resolve => setTimeout(resolve, 70));

    assert.match(String(await trySend('manual-while-two-active')), /直接.*最终回复/);
    assert.equal(fake.requestsFor('sendMessage').length, 0);

    releaseFirst();
    await waitFor(() => started.second, 'second model started');
    await waitFor(() => module.status().counters.received === 1, 'first finished and released in finally');
    assert.equal(fake.requestsFor('sendMessage').length, 1);
    assert.equal(fake.requestsFor('sendMessage')[0]!.params.text, 'reply-first');

    assert.match(String(await trySend('manual-still-active')), /直接.*最终回复/);
    assert.equal(fake.requestsFor('sendMessage').length, 1, '第一轮的令牌不能删掉第二轮仍持有的令牌');

    releaseSecond();
    await waitFor(() => module.status().counters.received === 2, 'second finished and released in finally');
    await waitFor(() => fake.requestsFor('sendMessage').length >= 2, 'second auto reply sent');
    assert.equal(fake.requestsFor('sendMessage').at(-1)!.params.text, 'reply-second');
    assert.match(String(await trySend('manual-after-two')), /已发送/);
    await waitFor(() => fake.requestsFor('sendMessage').length >= 3, 'manual send after both releases');
    assert.equal(fake.requestsFor('sendMessage').at(-1)!.params.text, 'manual-after-two');
  } finally {
    releaseFirst();
    releaseSecond();
  }
});

test('M5b module：自动回复首次与重试都失败后仍释放目标，随后 telegram_send 可用', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('auto-will-fail'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-failed-auto-release'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const config = resolveTelegramConfig({
    enabled: true, botToken: fake.token, allowUsers: ['42'], ownerTelegramId: '42',
    forwardOwn: false, batchQuietMs: 30, bindHomeSession: 'all',
  });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const module = createTelegramModule({
    ...moduleDeps({ ctx, config, api, isHome: () => true, inWorld: () => true }),
    worldId: 'fish', home: () => Promise.resolve(agent),
  } as never);
  t.after(() => module.stop());
  module.start();
  await waitFor(() => module.status().botId !== null, 'bot id');
  const tool = agent.ctx.tools.get('telegram_send', agent)!;

  fake.failOnce('sendMessage', 500, 'first failure');
  fake.failOnce('sendMessage', 500, 'retry failure');
  fake.pushUpdate(privateUpdate(840, 71, 'trigger failed reply'));
  await waitFor(() => module.status().counters.errors === 1, 'failed auto reply counted after finally');
  assert.equal(fake.requestsFor('sendMessage').length, 2, '自动发送首次和重试均失败');

  const manual = await tool.execute({ kind: 'private', targetId: '42', text: 'manual-after-failure' }, { agent } as unknown as Parameters<typeof tool.execute>[1]);
  assert.match(String(manual), /已发送/);
  await waitFor(() => fake.requestsFor('sendMessage').length >= 3, 'manual send after failed auto reply');
  assert.equal(fake.requestsFor('sendMessage').at(-1)!.params.text, 'manual-after-failure');
});
