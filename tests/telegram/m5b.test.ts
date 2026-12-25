import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Context } from '@deepseek-ai/cordis';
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

function groupUpdate(updateId: number, messageId: number, text: string, entities?: TelegramMessage['entities']): TelegramUpdate {
  return {
    update_id: updateId,
    message: { message_id: messageId, date: 1_700_000_000 + updateId, chat: GROUP_CHAT, from: FROM, text, ...(entities === undefined ? {} : { entities }) },
  };
}

async function textLine(t: test.TestContext, config: TelegramTextLineConfig, media?: import('../../src/ecosystem/telegram/media.ts').TelegramMedia) {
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
    reply: input => { replies.push(input); return '好的'; },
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

test('M5b textline：batchQuietMs 攒批期间 offset 不前进（重启/stop 不丢消息），整批回复后才推进', async t => {
  const h = await textLine(t, { allowUsers: ['42'], batchQuietMs: 200 });
  h.fake.pushUpdate(privateUpdate(100, 11, '第一句'));
  const summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  assert.equal(h.replies.length, 0);
  // 还没有回复：offset 不能越过这条 update（否则重启后 getUpdates 不会再给这条消息）；
  // 也不能先 remember 成「已处理」（否则窗口内别处 state.save() 会把它落盘，重投时被当重复丢掉）。
  assert.equal(h.state.data.offset, 0);
  assert.equal(h.state.hasRecent('update:100'), false);
  await waitFor(() => h.replies.length === 1, 'batch flushed');
  await waitFor(() => h.state.data.offset === 101, 'offset committed after batch reply');
  assert.equal(h.state.hasRecent('update:100'), true, 'update remembered only after the batch reply is done');
});

test('M5b textline：距离上次攒批超过静默窗口后，下一条可独立入批并整批提交', async t => {
  const h = await textLine(t, { allowUsers: ['42'], batchQuietMs: 30 });
  h.fake.pushUpdate(privateUpdate(100, 11, '第一句'));
  h.fake.pushUpdate(privateUpdate(101, 12, '第二句'));
  await h.line.pollOnce({ timeout: 0 });
  await waitFor(() => h.replies.length === 1, 'batch flushed');
  await waitFor(() => h.state.data.offset === 102, 'offset after first batch');
  h.fake.pushUpdate(privateUpdate(102, 13, '第三句'));
  await h.line.pollOnce({ timeout: 0 });
  await waitFor(() => h.replies.length === 2, 'second batch flushed');
  assert.equal(h.replies[1]!.text, '第三句');
  await waitFor(() => h.state.data.offset === 103, 'offset after second batch');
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
  emit('session/event', session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '该喝水了' }] }, interrupted: false } });
  emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await waitFor(() => fake.requestsFor('sendMessage').length === 1, 'forwardOwn sent');
  assert.equal(fake.requestsFor('sendMessage')[0]!.params.chat_id, '42');
  assert.equal(fake.requestsFor('sendMessage')[0]!.params.text, '该喝水了');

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
    { kind: 'group', targetId: String(GROUP), text: '主动问候' },
    { agent, deferContext: (msg: unknown) => deferred.push(msg) } as unknown as Parameters<typeof tool.execute>[1],
  );
  assert.match(String(res), /已发送 Telegram 群消息/);
  assert.equal(deferred.length, 1);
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

test('M5b home：回复进行中 replyTarget 记录当前私聊/群，回合结束清除（家会话防重复发）', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('好的'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-home-reply-target'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const { createTelegramHome } = await import('../../src/ecosystem/telegram/home.ts');
  const home = createTelegramHome({ ctx, home: async () => agent });
  t.after(() => home.stop());
  const identity = {
    channel: 'telegram', accountId: '777', conversationType: 'private', conversationId: '42',
    speakerId: 'telegram:42', conversationName: 'Alice',
  } as const;
  assert.equal(home.replyTarget(agent), undefined);
  const reply = await home.ask('在吗', identity as never);
  assert.ok(reply.text.length > 0);
  // 回合结束后不应残留 replyTarget（否则同一 agent 后续别的回复会被误拦）。
  assert.equal(home.replyTarget(agent), undefined);
});

test('M5b textline：stop() 时把攒批中的消息先回掉（不丢半截批次），offset 在整批完成后推进', async t => {
  const h = await textLine(t, { allowUsers: ['42'], batchQuietMs: 5000 });
  h.fake.pushUpdate(privateUpdate(100, 11, '攒批里的话'));
  const summary = await h.line.pollOnce({ timeout: 0 });
  assert.equal(summary.handled, 1);
  assert.equal(h.replies.length, 0);
  assert.equal(h.state.data.offset, 0);
  await h.line.stop();
  assert.equal(h.replies.length, 1, 'stop flushed pending batch');
  assert.equal(h.replies[0]!.text, '攒批里的话');
  await waitFor(() => h.state.data.offset === 101, 'offset committed after stop flush');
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

test('M5b-fix：ledger 攒批期间 only remember 落盘（不把未回复的 update 记成已处理）', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const replies: string[] = [];
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'], batchQuietMs: 5000 },
    reply: (i) => { replies.push(i.text); return '好'; }, sleep: async () => {}, random: () => 0,
  });
  t.after(() => line.stop());
  fake.pushUpdate(privateUpdate(300, 21, '第一条'));
  await line.pollOnce({ timeout: 0 });
  // 还在窗口里：不能 remember 成「已处理」，否则窗口内其它 save() 会把它落盘、重投时被当重复丢掉。
  assert.equal(state.data.offset, 0);
  assert.equal(state.hasRecent('update:300'), false);
  const reloaded = openTelegramState(join(dir, 'telegram.json'));
  assert.equal(reloaded.hasRecent('update:300'), false, '未回复的 update 不落盘为已处理');
  await line.stop();
  assert.equal(state.hasRecent('update:300'), true, 'stop 收尾后才 remember');
  assert.equal(state.data.offset, 301);
});

test('M5b-fix：攒批窗口内来了不走 batch 的 update，offset 不越过仍在攒批的旧 update', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-oob-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const replies: string[] = [];
  const config = { allowUsers: [], allowGroups: [String(GROUP)], groupTrigger: 'mention' as const, batchQuietMs: 200 };
  const line = createTelegramTextLine({
    api, state, config,
    reply: (i) => { replies.push(i.text); return '好'; }, sleep: async () => {}, random: () => 0,
  });
  t.after(() => line.stop());
  // 200 是群 @（进 batch），201 是白名单外私聊（被忽略，但 handleUpdate 会提交它）
  fake.pushUpdate(groupUpdate(200, 21, '@test_bot 你好', [{ type: 'mention', offset: 0, length: 9 }]));
  fake.pushUpdate(privateUpdate(201, 22, '外面'));
  await line.pollOnce({ timeout: 0 });
  // 200 还在攒批里：offset 不能越过它（201 被 ignored 也不能把 offset 推过 200）。
  assert.equal(state.data.offset, 0);
  assert.equal(state.hasRecent('update:200'), false);
  await waitFor(() => replies.length === 1, 'batch flushed');
  await waitFor(() => state.data.offset === 202, 'offset reaches past both after batch reply');
});

test('M5b-fix：stop() 等待进行中的回复，打断等待中的气泡间隔', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-stopwait-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const state = openTelegramState(join(dir, 'telegram.json'));
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const replies: string[] = [];
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'] },
    reply: () => '第一段\n\n第二段', sleep: async () => {}, random: () => 0,
  });
  // 气泡间隔用真的 setTimeout（不注入 sleep），stop 应把它打断而不是等 600ms。
  const realSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const line2 = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'] },
    reply: () => '第一段\n\n第二段', sleep: realSleep, random: () => 0,
  });
  t.after(() => line.stop());
  void replies;
  fake.pushUpdate(privateUpdate(400, 31, '来'));
  const p = line2.pollOnce({ timeout: 0 });
  await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  await line2.stop();
  const elapsed = Date.now() - t0;
  await p;
  assert.ok(elapsed < 500, `stop 在百毫秒内返回（实际 ${elapsed}ms）`);
  assert.equal(fake.requestsFor('sendMessage').length, 1, '第一条气泡已发，第二条被 stop 打断');
});
