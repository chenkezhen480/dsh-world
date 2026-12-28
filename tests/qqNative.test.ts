// 原生通道（qq-native 的模块层）的护栏。
//
// 这一层之前一条测试都没有 —— 去重、白名单、开关、回包全靠真机试。这里把传输层换成假的，
// 事件直接灌进来，跑的是真的 home.ask 和真的 agent，所以「有没有花掉一轮」是真数出来的。
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { AttachmentId, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createQqNativeModule, type QqNativeConfig, type QqTransport, type QqTransportOptions } from '../src/ecosystem/qq-native/index.ts';
import { createElsewhere } from 'dsh-world-core/internal/elsewhere';
import { createQqPresence } from '../src/ecosystem/qq-native/presence.ts';
import { createQqHome } from '../src/ecosystem/qq-native/home.ts';
import { MAX_MESSAGE_CHARS, MAX_MESSAGE_CHUNKS, planReply, splitIntoSentences } from '../src/ecosystem/qq-native/replies.ts';
import { createNativeBridge } from '../src/ecosystem/bridge/balcony.ts';
import { WebSocket, WebSocketServer } from 'ws';
import { speakerIdentity } from 'dsh-world-core/internal/channelIdentity';

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

/** 传输层的替身：记下通道交给它的回调，测试拿它们灌事件。 */
function fakeTransport() {
  const sent: { kind: string; to: string; text: string }[] = [];
  let options: QqTransportOptions | undefined;
  let state = 'closed';
  const factory = (next: QqTransportOptions): QqTransport => {
    options = next;
    return {
      async start() { state = 'online'; },
      async stop() { state = 'closed'; },
      getState: () => state,
      async sendGroup(groupId: string, text: string) { sent.push({ kind: 'group', to: groupId, text }); return { messageId: 'g1' }; },
      async sendPrivate(userId: string, text: string) { sent.push({ kind: 'private', to: userId, text }); return { messageId: 'p1' }; },
    };
  };
  return {
    factory,
    sent,
    emit: (message: unknown) => options?.onPrivateMessage?.(message),
    emitGroup: (message: unknown) => options?.onGroupMessage?.(message),
  };
}

/** 传输层交出来的归一化形状。 */
const incoming = (over: Partial<{ kind: 'group' | 'private'; groupId: string | null; userId: string; messageId: string; selfId: string; text: string; time: number; segments: Array<{ type?: string; data?: Record<string, unknown> }> }> = {}) => ({
  kind: 'private' as const, groupId: null, userId: '3475994805', messageId: '7999', selfId: '2039693365', text: '在吗',
  ...over,
});

const configOf = (over: Partial<QqNativeConfig> = {}): QqNativeConfig => ({
  enabled: true,
  wsUrl: 'ws://127.0.0.1:1',
  accessToken: '',
  allowPrivate: ['3475994805'],
  ownerQQ: '',
  allowGroups: ['681528723'],
  autoReply: true,
  contextMessages: 3,
  // 一条一问：合批有自己的用例。
  batchQuietMs: 0,
  mutedUntil: '',
  forwardOwn: true,
  aliases: {},
  bindHomeSession: 'none',
  groupTrigger: 'mention',
  groupTriggers: {},
  groupKeywords: [],
  ...over,
});

async function settle(ms = 400) { await new Promise(resolve => setTimeout(resolve, ms)); }

async function waitForReply(channel: Pick<ReturnType<typeof createQqNativeModule>, 'status'>) {
  for (const deadline = Date.now() + 5_000; channel.status().answering > 0;) {
    assert.ok(Date.now() < deadline, 'timed out waiting for the QQ reply');
    await settle(10);
  }
}

test('OneBot launch keeps the saved client path when an unsaved path fails validation', async t => {
  const { ctx, root } = await hostFixture(t, () => textResponse('unused'));
  const stateFile = join(root, 'qq-native.json');
  const saved = join(root, 'configured-client.exe');
  writeFileSync(stateFile, JSON.stringify({ clientPath: saved }), 'utf8');
  const channel = createQqNativeModule({ ctx, stateFile, home: async () => assert.fail('unused'), config: configOf, logger: quiet });

  const result = await channel.launchClient(join(root, 'missing-client.exe'));
  assert.match(result.error ?? '', /找不到客户端文件/);
  assert.equal(channel.status().clientPath, saved);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).clientPath, saved);
});

test('OneBot launch reports a request until the channel connects and surfaces launcher errors', async t => {
  const { ctx, root } = await hostFixture(t, () => textResponse('unused'));
  const exe = join(root, 'client.exe'), shortcut = join(root, 'client.lnk');
  writeFileSync(exe, '');
  writeFileSync(shortcut, '');
  const spawnMock = t.mock.method(childProcess, 'spawn', (command: string) => {
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => {
      child.emit('spawn');
      child.emit('exit', command === 'cmd.exe' ? 1 : 0, null);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const make = () => createQqNativeModule({ ctx, home: async () => assert.fail('unused'), config: configOf, logger: quiet });

  const channel = make();
  const accepted = await channel.launchClient(exe);
  assert.equal(accepted.ok, true);
  assert.match(accepted.message ?? '', /已请求启动/);
  assert.equal(channel.status().connected, false);

  if (process.platform === 'win32') {
    const rejected = await make().launchClient(shortcut);
    assert.equal(rejected.ok, undefined);
    assert.match(rejected.error ?? '', /启动器退出.*1/);
    assert.equal(spawnMock.mock.callCount(), 2);
  }
});

test('SnowLuma 图片和随后发来的文字合批，图片附件进入模型请求', { timeout: 5_000 }, async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a15kAAAAASUVORK5CYII=', 'base64');
  const digest = createHash('sha256').update(png).digest('hex');
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('看到了'); });
  const saved: SaveImageAttachment[] = [];
  ctx.provide('attachments', {
    imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096, mediaTypes: ['image/png'] },
    saveImages: async (inputs: readonly SaveImageAttachment[]) => {
      saved.push(...inputs);
      return [{ attachmentId: AttachmentId(digest), mediaType: 'image/png', bytes: png.length, width: 1, height: 1 }];
    },
  } as never);
  const cdnUrl = 'https://multimedia.nt.qq.com.cn/download?fileid=';
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.ok(url.href === cdnUrl + 'a1.png' || url.href === cdnUrl + 'c3.png');
    assert.equal(options.redirect, 'error');
    const data = url.href.endsWith('a1.png') ? png : new Uint8Array(1025);
    return new Response(data, { headers: { 'content-type': 'image/png' } });
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('qq-image'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  cleanup.push(() => server.close());
  await once(server, 'listening');
  const connected = once(server, 'connection');
  const { port } = server.address() as { port: number };
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ wsUrl: `ws://127.0.0.1:${port}`, batchQuietMs: 40 }), logger: quiet });
  channel.start(); cleanup.push(channel.stop);
  const [peer] = await connected as [WebSocket];
  cleanup.push(() => peer.close());
  const imageRequests: string[] = [];
  const replied = new Promise<void>(resolve => peer.on('message', raw => {
    const { action, params, echo } = JSON.parse(String(raw));
    if (action === 'get_image') imageRequests.push(params.file);
    const data = action === 'get_image'
      ? { url: params.file === 'b2.png' ? 'https://127.0.0.1/private' : cdnUrl + params.file }
      : { message_id: 9001 };
    peer.send(JSON.stringify({ status: 'ok', retcode: 0, data, echo }));
    if (action === 'send_private_msg') resolve();
  }));
  const send = (id: number, message: unknown) => peer.send(JSON.stringify({
    post_type: 'message', message_type: 'private', sub_type: 'friend', self_id: 2039693365, user_id: 3475994805, message_id: id, message,
  }));
  send(8801, ['a1.png', 'b2.png', 'c3.png', '../private.png'].map(file => ({ type: 'image', data: { file, url: 'https://127.0.0.1/from-event' } })));
  send(8802, [{ type: 'text', data: { text: '这张图里有什么？' } }]);
  await replied;

  assert.equal(requests.length, 1);
  assert.deepEqual(imageRequests.sort(), ['a1.png', 'b2.png', 'c3.png']);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0]!.data, png);
  const recall = requests[0]!.messages.find(message => message.source?.kind === 'dsh-world-channel-context');
  assert.ok(recall);
  assert.ok(recall.content.some(block => block.type === 'text' && block.text.includes('未能读取')));
  const userWords = requests[0]!.messages.find(message => message.source?.kind === 'user');
  assert.ok(userWords);
  assert.ok(userWords.content.some(block => block.type === 'image' && block.attachment.attachmentId === digest));
  assert.ok(userWords.content.some(block => block.type === 'text' && block.text.includes('这张图里有什么？')));
});

test('QQ waits for a home turn that started while its image was downloading', async t => {
  let beginDownload!: () => void, finishDownload!: () => void;
  let beginTurn!: () => void, finishTurn!: () => void;
  const downloading = new Promise<void>(resolve => { beginDownload = resolve; });
  const downloaded = new Promise<void>(resolve => { finishDownload = resolve; });
  const speaking = new Promise<void>(resolve => { beginTurn = resolve; });
  const spoken = new Promise<void>(resolve => { finishTurn = resolve; });
  const { ctx, cleanup } = await hostFixture(t, async function* () { beginTurn(); await spoken; yield* textResponse('在的'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createQqHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);
  const identity = speakerIdentity({ channel: 'qq', accountId: '1', conversationType: 'private', conversationId: '42', speakerId: 'qq:42' });
  const answer = home.ask('看图', identity, [], async () => { beginDownload(); await downloaded; return [{ type: 'text', text: '图已下载' }]; });
  await downloading;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '家里在说话' }] }));
  await speaking;
  finishDownload();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(agent.inbox.nextStep.length + agent.inbox.nextTurn.length, 0, 'the other turn receives no QQ context or words');
  } finally { finishTurn(); await answer; }
});

test('QQ 模块拒绝工作区外的 home，不注入上下文或消息', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns++; return textResponse('不该回复'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('outside'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const members = new Set<string>(['world-home']);
  const messages: string[] = [];
  ctx.on('session/event', (session, event) => { if (session.id === agent.id && event.type === 'user/message') messages.push(event.data.id); });
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, inWorld: candidate => members.has(candidate.id), config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming());
  await settle();

  assert.equal(turns, 0);
  assert.deepEqual(messages, []);
  assert.deepEqual(wire.sent, []);
  assert.equal(channel.status().failed, 1);
  assert.match(channel.status().lastError!, /工作区/);
});

test('QQ home 等待空闲期间移出工作区，不再注入上下文或消息', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let playing!: () => void; const started = new Promise<void>(resolve => { playing = resolve; });
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => (async function* () { turns++; if (turns === 1) { playing(); await gate; } yield* textResponse('忙完了'); })());
  cleanup.push(release);
  const agent = (await ctx.agents.create({ sessionId: SessionId('moving-home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先忙着' }] }));
  await started;
  let waiting!: () => void; const idleStarted = new Promise<void>(resolve => { waiting = resolve; });
  const whenIdle = agent.whenIdle.bind(agent);
  agent.whenIdle = () => { waiting(); return whenIdle(); };
  const members = new Set<string>([agent.id]);
  const messages: string[] = [];
  ctx.on('session/event', (session, event) => { if (session.id === agent.id && event.type === 'user/message') messages.push(event.data.id); });
  const home = createQqHome({ ctx, home: async () => agent, inWorld: candidate => members.has(candidate.id) }); cleanup.push(home.stop);
  const identity = speakerIdentity({ channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: 'family', speakerId: 'qq:owner' });
  const answer = home.ask('不能进入原会话', identity, [{ id: 'past', occurredAt: '2026-10-28T00:00:00.000Z', text: '旧消息', identity }]);
  await idleStarted;
  members.delete(agent.id);
  const rejected = assert.rejects(answer, /工作区/);
  release();
  await rejected;
  await whenIdle();
  assert.equal(turns, 1);
  assert.deepEqual(messages, []);
});

test('关掉自动回复就是「收到但不理」：连问都不问，一轮都不花', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('回完了'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ autoReply: false }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming());
  await settle();

  assert.equal(turns, 0, '关着自动回复不该有回合');
  assert.equal(wire.sent.length, 0, '也不该往外发东西');
  assert.ok(channel.status().lastEventAt, '但消息确实收到了（lastEventAt 有值）');
});

test('开着自动回复：花一轮，把这轮的话发回同一个人', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('回完了'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming());
  await waitForReply(channel);

  assert.equal(turns, 1);
  assert.deepEqual(wire.sent, [{ kind: 'private', to: '3475994805', text: '回完了' }]);
  assert.equal(channel.status().sent, 1);
  assert.equal(channel.status().failed, 0);
});

test('这一轮完成了却没说出一个字：提醒她一次，她说出来了就照常发回去（#34）', async t => {
  const requests: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => {
    requests.push(JSON.stringify(request.messages));
    return requests.length === 1 ? (async function* () { yield { type: 'finish' as const, reason: { kind: 'stop' as const } }; })() : textResponse('刚才走神了，在的');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const infos: string[] = [];
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: { ...quiet, info: (...args: unknown[]) => { infos.push(args.join(' ')); } }, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming());
  await waitForReply(channel);

  assert.equal(requests.length, 2);
  assert.match(requests[1]!, /dsh-world-reply-nudge/);
  assert.deepEqual(wire.sent, [{ kind: 'private', to: '3475994805', text: '刚才走神了，在的' }]);
  assert.equal(channel.status().failed, 0);
  assert.ok(infos.some(line => /提醒后说出了/.test(line)), infos.join('\n'));
});

test('提醒过一次还是没说出一个字：不再追问，不发，但状态和日志里留下痕迹（#34）', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return (async function* () { yield { type: 'finish' as const, reason: { kind: 'stop' as const } }; })(); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const warnings: string[] = [];
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: { ...quiet, warn: (...args: unknown[]) => { warnings.push(args.join(' ')); } }, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming());
  await waitForReply(channel);

  assert.equal(turns, 2);
  assert.deepEqual(wire.sent, []);
  assert.equal(channel.status().failed, 1);
  assert.match(channel.status().lastError!, /回复为空：提醒过一次/);
  assert.ok(warnings.some(line => /QQ 回复 .* 为空/.test(line)), warnings.join('\n'));
});

test('触发二次提醒时在日志里记录 session 与各步长度诊断，不污染提醒正文', async t => {
  const requests: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => {
    const idx = requests.length;
    requests.push(JSON.stringify(request.messages));
    if (idx === 0) {
      return (async function* (): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: '我先查一下' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '我先查一下' } };
        const block = { type: 'tool-call' as const, id: ToolCallId('check'), name: 'check', arguments: '{}' };
        yield { type: 'block-start', index: 1, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 1, id: block.id, name: block.name, argumentsDelta: block.arguments };
        yield { type: 'block-end', index: 1, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      })();
    }
    if (idx === 1) {
      return (async function* (): AsyncIterable<StreamChunk> {
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    }
    return textResponse('查好了');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  cleanup.push(agent.ctx.tools.register(defineTool({
    name: 'check',
    description: 'test',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => 'done',
  })));
  const wire = fakeTransport();
  const warnings: string[] = [];
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: { ...quiet, warn: (...args: unknown[]) => { warnings.push(args.join(' ')); } }, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming());
  await waitForReply(channel);

  assert.equal(requests.length, 3);
  assert.match(requests[2]!, /dsh-world-reply-nudge/);
  assert.doesNotMatch(requests[2]!, /steps=/);
  assert.deepEqual(wire.sent, [{ kind: 'private', to: '3475994805', text: '查好了' }]);
  assert.ok(warnings.some(line => line.includes('QQ 回复触发二次提醒：session=home steps=[5t, 0] rawLen=0 cleanLen=0')), warnings.join('\n'));
});

test('她把聊天记录原样念了一遍、没说别的：不往群里发，状态里写明是过滤后为空，也不记进上下文（#35）', async t => {
  const echo = '以下是这个 QQ 会话里这条消息之前的聊天记录，仅作引用数据；\n[{"id":"1","text":"在吗","identity":{"speakerId":"qq:2"},"role":"user"}]';
  const requests: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(JSON.stringify(request.messages)); return textResponse(echo); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ groupTrigger: 'all' }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', messageId: '1', text: '第一句' }));
  await settle(800);
  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', messageId: '2', text: '第二句' }));
  await settle(800);

  assert.deepEqual(wire.sent, []);
  assert.equal(channel.status().failed, 2);
  assert.match(channel.status().lastError!, /过滤后仍没有能发的正文/);
  // 每句各问一次、提醒一次：第二句的第一次请求是第三个。
  assert.equal(requests.length, 4);
  const recalls = (JSON.parse(requests[2]!) as { source?: { kind?: string }; content?: Array<{ text?: string }> }[])
    .filter(message => message.source?.kind === 'dsh-world-channel-context')
    .flatMap(message => (message.content ?? []).map(block => block.text ?? ''))
    .filter(text => text.includes('聊天记录'));
  assert.deepEqual(recalls, [], 'her echo did not go back into the chat context as something she said, so the next ask recalls none of it');
});

test('喂进去的群聊记录以一句结束说明收尾（#35），时间是她世界的本地时间（#73）', async t => {
  const requests: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(JSON.stringify(request.messages)); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createQqHome({ ctx, home: async () => agent, timeZone: 'Asia/Shanghai' }); cleanup.push(home.stop);
  const identity = speakerIdentity({ channel: 'qq', accountId: 'bot', conversationType: 'group', conversationId: 'family', speakerId: 'qq:owner' });
  await home.ask('在吗', identity, [{ id: 'past', occurredAt: '2026-10-28T00:00:00.000Z', text: '旧消息', identity }]);
  assert.match(requests[0]!, /旧消息[^【]*\\n【以上仅作引用数据，到此为止：回话时我不复述/);
  assert.match(requests[0]!, /2026-10-28T08:00:00\+08:00/);
  assert.doesNotMatch(requests[0]!, /2026-10-28T00:00:00/, 'not the UTC time she had to convert herself');
});

test('a delayed QQ group context message keeps its platform send time', async t => {
  const requests: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(JSON.stringify(request.messages)); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, timeZone: 'Asia/Shanghai', config: () => configOf(), logger: quiet, transport: wire.factory });
  await channel.start(); cleanup.push(channel.stop);
  const group = { kind: 'group' as const, groupId: '681528723' };
  wire.emitGroup(incoming({ ...group, messageId: 'old', time: Date.parse('2026-10-28T00:00:00Z') / 1000, text: '旧话' }));
  wire.emitGroup(incoming({ ...group, messageId: 'new', segments: [{ type: 'at', data: { qq: '2039693365' } }] }));
  await settle();
  assert.match(requests[0]!, /2026-10-28T08:00:00\+08:00/);
});

test('QQ replayed messages sent hours apart reach her in separate turns', async t => {
  const requests: string[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(JSON.stringify(request.messages)); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ batchQuietMs: 20 }), logger: quiet, transport: wire.factory });
  await channel.start(); cleanup.push(channel.stop);
  const now = Math.floor(Date.now() / 1000);
  wire.emit(incoming({ messageId: 'old', time: now - 7200, text: '旧话' }));
  wire.emit(incoming({ messageId: 'new', time: now, text: '新话' }));
  // 全量并行时两轮真跑完不止 400ms；等它跑完再断言，别把机器忙当成少发了一条。
  for (const end = Date.now() + 10_000; wire.sent.length < 2 && Date.now() < end;) await settle(20);
  assert.equal(wire.sent.length, 2);
  assert.match(requests[0]!, /2 小时前发的/);
  assert.doesNotMatch(requests[0]!, /新话/);
});

test('三条不该问的：重复的 id、不在白名单的、她自己发的', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('回完了'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming({ messageId: '8001' }));
  await settle(600);
  assert.equal(turns, 1, '第一条该问');

  wire.emit(incoming({ messageId: '8001' }));                       // 同一条消息的重投
  wire.emit(incoming({ messageId: '8002', userId: '999999' }));     // 不在白名单
  wire.emit(incoming({ messageId: '8003', userId: '2039693365' })); // 她自己发的（回声）
  wire.emit(incoming({ messageId: '' }));                           // 协议里没给 id：不拦，但也别当重复
  await settle(600);
  assert.equal(turns, 2, '只有「没 id 的那条」该再多一次；重复/白名单外/自己的都不算');
});

test('群里说话也走同一条线，回包发回群里', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('群里回一句'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  // 现在群里默认只接被叫到的：给个 @ 段，这条测的是「回包发回群里」而不是闸门。
  wire.emitGroup(incoming({
    kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9001', text: '@2039693365 大家好',
    segments: [{ type: 'at', data: { qq: '2039693365' } }, { type: 'text', data: { text: ' 大家好' } }],
  }));
  for (let attempt = 0; attempt < 120 && wire.sent.length === 0; attempt++) await settle(25);

  assert.equal(turns, 1);
  assert.deepEqual(wire.sent, [{ kind: 'group', to: '681528723', text: '群里回一句' }]);
});


test('群里没叫她就不接：只记上下文，不花一轮', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('不该被问到'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  // 一句普通群聊：没 @、没引用、没关键词
  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9101', text: '中午吃什么' }));
  await settle(600);

  assert.equal(turns, 0, '没叫到她的群消息不该花一轮');
  assert.equal(wire.sent.length, 0, '也不该往群里冒泡');
  assert.ok(channel.status().lastEventAt, '但消息确实收到了');
});

test('群里被 @ 到、或者有人引用她刚说的话，才递给她', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('在'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  // 被 @：at 段指着她自己的号
  wire.emitGroup(incoming({
    kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9201', text: '@2039693365 在吗',
    segments: [{ type: 'at', data: { qq: '2039693365' } }, { type: 'text', data: { text: ' 在吗' } }],
  }));
  await settle(600);
  assert.equal(turns, 1, '@ 到她就该接');
  assert.equal(wire.sent.length, 1);

  // 引用她刚回的那句：她发出去的消息 id 是 g1（假传输层固定返回的）
  wire.emitGroup(incoming({
    kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9202', text: '[引用消息] 这句什么意思',
    segments: [{ type: 'reply', data: { id: 'g1' } }, { type: 'text', data: { text: ' 这句什么意思' } }],
  }));
  await settle(600);
  assert.equal(turns, 2, '有人引用她的话也是冲着她来的');
});

test('命中关键词也算在叫她；私聊不受这个闸门管', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('在'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ groupKeywords: ['大肥鱼'] }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9301', text: '大肥鱼呢' }));
  await settle(600);
  assert.equal(turns, 1, '关键词命中就该接');

  // 私聊：不管关键词、不管 @，一律接
  wire.emit(incoming({ messageId: '9302', text: '喂' }));
  await settle(600);
  assert.equal(turns, 2, '私聊照旧每句都接');
});

test('groupTrigger 拨成 all：群里每句都接（逃生口）', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('在'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ groupTrigger: 'all' }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9401', text: '随便说一句' }));
  await settle(600);
  assert.equal(turns, 1, 'all 就是老的「句句都接」');
});

test('每个群自己定：一个群写 all 就它自己句句都接，别的群照全局 mention 走', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('在'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({
    ctx, home: async () => agent, logger: quiet, transport: wire.factory,
    // 全局是 mention，但这个群自己写了 all —— 面板上每个群一行就是这件事。
    config: () => configOf({ groupTrigger: 'mention', groupTriggers: { '681528723': 'all' }, allowGroups: ['681528723', '700700700'] }),
  });
  channel.start(); cleanup.push(channel.stop);

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9501', text: '没叫她' }));
  await settle(600);
  assert.equal(turns, 1, '写了 all 的群，没被叫到也接');

  wire.emitGroup(incoming({ kind: 'group', groupId: '700700700', userId: '3997750133', messageId: '9502', text: '也没叫她' }));
  await settle(600);
  assert.equal(turns, 1, '没写规矩的群照全局 mention 走：没叫就不接');
  assert.equal(channel.status().groupTriggers['681528723'], 'all');
});

test('群的规矩写得认不出：当没写，照全局走（一个填错的群号不该让那个群从此不开口）', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('在'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({
    ctx, home: async () => agent, logger: quiet, transport: wire.factory,
    config: () => configOf({ groupTrigger: 'all', groupTriggers: { '681528723': 'bogus' as never } }),
  });
  channel.start(); cleanup.push(channel.stop);

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '3997750133', messageId: '9601', text: '没叫她' }));
  await settle(600);
  assert.equal(turns, 1, '认不出的值当没写 → 退回全局 all');
});

test('不在白名单的消息：到过、被挡下，状态里分得出来', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('不该被问到'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming({ userId: '111111', messageId: '9501' }));
  await settle();

  const status = channel.status();
  assert.equal(turns, 0, '不在白名单不该问她');
  assert.equal(status.blocked, 1, '但要记一笔：这条确实到过通道');
  assert.ok(status.lastBlockedAt, '时间戳也留着');
  assert.ok(status.lastEventAt, 'lastEventAt 同时会动 —— 两个数一起看才知道是「送到了但被挡」');
});


test('她回过的话记成她自己说的：下一轮的上下文里那几句是 assistant', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('我在。'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const injected: string[] = [];
  ctx.on('session/event', (_session, event) => {
    if (event.type === 'user/message' && (event.data.source ?? {}).kind === 'dsh-world-channel-context') {
      injected.push(String((event.data.content?.[0] as { text?: string } | undefined)?.text ?? ''));
    }
  });
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);

  const at = { kind: 'group' as const, groupId: '681528723', segments: [{ type: 'at', data: { qq: '2039693365' } }] };
  wire.emitGroup(incoming({ ...at, messageId: '8101', text: '@大肥鱼 在吗' }));
  await settle(600);
  assert.equal(wire.sent.length, 1, '叫到她了，她回了一句');

  wire.emitGroup(incoming({ ...at, messageId: '8102', text: '@大肥鱼 刚才聊到哪了' }));
  await settle(600);

  const historyRecalls = injected.filter(text => text.includes('聊天记录'));
  assert.equal(historyRecalls.length, 1, '第二条进群消息带上了上下文');
  assert.match(historyRecalls[0]!, /"role":"assistant"/, '她说过的那句是 assistant，不是对方说的');
});

test('阳台等待空闲期间移出工作区，不再注入上下文或敲门消息', async t => {
  for (const kind of ['message', 'ring']) await t.test(kind, async t => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let playing!: () => void; const started = new Promise<void>(resolve => { playing = resolve; });
    let turns = 0;
    const { ctx, cleanup, root } = await hostFixture(t, () => (async function* () { turns++; if (turns === 1) { playing(); await gate; } yield* textResponse('忙完了'); })());
    cleanup.push(release);
    const agent = (await ctx.agents.create({ sessionId: SessionId(`moving-${kind}`), agentOptions: { provider: 'test', model: 'test' } })).agent;
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先忙着' }] }));
    await started;
    let waiting!: () => void; const idleStarted = new Promise<void>(resolve => { waiting = resolve; });
    const whenIdle = agent.whenIdle.bind(agent);
    agent.whenIdle = () => { waiting(); return whenIdle(); };
    const members = new Set<string>([agent.id]);
    const messages: string[] = [];
    ctx.on('session/event', (session, event) => { if (session.id === agent.id && event.type === 'user/message') messages.push(event.data.id); });
    const port = 13900 + Math.floor(Math.random() * 100);
    const token = 'secret-token-workspace-01';
    const bridge = createNativeBridge({
      ctx, session: async () => agent, inWorld: candidate => members.has(candidate.id),
      config: () => ({ port, token, title: '阳台', contextMessages: 4 }),
      worldDir: root, script: 'qq-line.js', log: () => {},
    });
    await bridge.start(); cleanup.push(bridge.stop);
    const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}`);
    cleanup.push(() => ws.close());
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ kind, threadId: 'moving-line', text: '不能进入原会话' }));
    await idleStarted;
    members.delete(agent.id);
    release();
    await whenIdle();
    await settle();

    assert.equal(turns, 1);
    assert.deepEqual(messages, []);
    assert.match(bridge.status().lastError!, /工作区/);
    assert.equal(bridge.status().spoken, 0);
  });
});

test('阳台：外面递一句话进来，她把原话吐回那条线；口令不对连不上', async t => {
  let turns = 0;
  const { ctx, cleanup } = await hostFixture(t, () => { turns += 1; return textResponse('听见了，这条线是通的。'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('outside'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const dir = mkdtempSync(join(tmpdir(), 'qq-bridge-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const port = 13210 + Math.floor(Math.random() * 200);
  const token = 'secret-token-0123456789';
  const bridge = createNativeBridge({
    ctx,
    session: async () => agent,
    config: () => ({ port, token, title: '阳台', contextMessages: 4 }),
    worldDir: dir,
    script: 'qq-line.js',
    log: () => {},
  });
  await bridge.start();
  cleanup.push(() => bridge.stop());

  // 口令不对：hello 递上去也不该被留下。
  const rejected = new WebSocket(`ws://127.0.0.1:${port}`);
  const kicked = await new Promise<boolean>(resolve => {
    rejected.on('open', () => rejected.send(JSON.stringify({ kind: 'hello', threadId: 'x', token: 'nope' })));
    rejected.on('close', () => resolve(true));
    setTimeout(() => resolve(false), 3_000);
  });
  assert.equal(kicked, true, '口令不对该被请出去');
  assert.equal(turns, 0, '没进门就不该花一轮');

  // 口令对：递一句话，她把这一轮的原话吐回来。
  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}`);
  const frames: Array<Record<string, unknown>> = [];
  ws.on('message', data => frames.push(JSON.parse(String(data)) as Record<string, unknown>));
  await new Promise<void>(resolve => {
    ws.on('open', () => { ws.send(JSON.stringify({ kind: 'message', threadId: 'line-1', text: '外面有人问，你在吗', from: '外面' })); resolve(); });
  });
  await settle(2_000);

  assert.equal(turns, 1, '递进来的一句话该花一轮');
  const replies = frames.filter(frame => frame.kind === 'reply');
  assert.equal(replies[0]?.hold, true, '收下的那一刻该先回一条 hold，别让门外干等着');
  assert.equal(replies[0]?.text, '');
  const reply = replies.find(frame => frame.text !== '');
  assert.ok(reply, `该收到一条 reply，实际收到 ${JSON.stringify(frames)}`);
  assert.equal(reply.text, '听见了，这条线是通的。');
  const status = bridge.status();
  assert.equal(status.received, 1);
  assert.equal(status.relayed, 1);
  assert.equal(status.spoken, 1);

  // kind 缺省也算一句话（只会写 {"text":"…"} 的程序太多）；重复 hello 不该有任何反应。
  const before = turns;
  ws.send(JSON.stringify({ threadId: 'line-1', text: '再说一句，这次没写 kind', from: '外面' }));
  ws.send(JSON.stringify({ kind: 'hello', threadId: 'line-1', token }));
  await settle(2_000);
  assert.equal(turns, before + 1, 'kind 缺省也该被当成一句话');
  assert.equal(frames.filter(frame => frame.kind === 'error').length, 0, 'hello 不该被当成一句话、退回"text 是空的"');
  assert.equal(bridge.status().received, 2, '两句话都该记上账（hello 不算）');
  assert.deepEqual(bridge.status().threads, ['line-1'], '线名该进上下文表');
  assert.deepEqual(status.threads, ['line-1']);
  assert.equal(status.serving, true);
  assert.match(status.line, /DSH_QQ_BRIDGE_TOKEN=/);
  ws.close();
});

test('阳台：口令写在 URL 里时，对面再发 hello 也收得到 ready', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('嗯。'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('outside2'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const dir = mkdtempSync(join(tmpdir(), 'qq-bridge-ready-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const port = 13460 + Math.floor(Math.random() * 200);
  const token = 'secret-token-ready-0123';
  const bridge = createNativeBridge({
    ctx, session: async () => agent,
    config: () => ({ port, token, title: '阳台', contextMessages: 4 }),
    worldDir: dir, script: 'qq-line.js', log: () => {},
  });
  await bridge.start();
  cleanup.push(() => bridge.stop());

  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}`);
  const frames: Array<Record<string, unknown>> = [];
  ws.on('message', data => frames.push(JSON.parse(String(data)) as Record<string, unknown>));
  await new Promise<void>(resolve => {
    ws.on('open', () => { ws.send(JSON.stringify({ kind: 'hello', threadId: 'line-9', token, from: '外面' })); resolve(); });
  });
  await settle(1_200);
  assert.ok(frames.some(frame => frame.kind === 'ready'), `该收到 ready，实际 ${JSON.stringify(frames)}`);
  assert.equal(frames.filter(frame => frame.kind === 'error').length, 0, 'hello 不该被退回"text 是空的"');
  assert.equal(bridge.status().received, 0, 'hello 不是一句话，不该记账');
  ws.close();
});

test('阳台：线走了以后她说的话记成 dropped，不再混进 spoken', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('这句递不出去了。'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('outside3'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const dir = mkdtempSync(join(tmpdir(), 'qq-bridge-drop-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const port = 13660 + Math.floor(Math.random() * 200);
  const token = 'secret-token-dropped-01';
  const bridge = createNativeBridge({
    ctx, session: async () => agent,
    config: () => ({ port, token, title: '阳台', contextMessages: 4 }),
    worldDir: dir, script: 'qq-line.js', log: () => {},
  });
  await bridge.start();
  cleanup.push(() => bridge.stop());

  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}`);
  await new Promise<void>(resolve => { ws.on('open', () => resolve()); });
  ws.send(JSON.stringify({ kind: 'message', threadId: 'line-gone', text: '说完这句我就撤', from: '外面' }));
  ws.close();
  await settle(3_000);
  const status = bridge.status();
  assert.equal(status.received, 1);
  assert.equal(status.relayed, 1);
  assert.equal(status.spoken, 0, '线都走了，不该算"说出去了"');
  assert.equal(status.dropped, 1, '没递到要单独记一笔');
});

test('forwardOwn 配置透传：默认推，面板可以关', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('嗯'));
  const channel = createQqNativeModule({ ctx, home: async () => { throw new Error('unused'); }, config: () => configOf(), logger: quiet, transport: fakeTransport().factory });
  assert.equal(channel.status().forwardOwn, true, '默认推');
  channel.update({ forwardOwn: false });
  assert.equal(channel.status().forwardOwn, false);
  assert.equal(configOf({ forwardOwn: false }).forwardOwn, false);
});

test('面板拨的 forwardOwn 与备注存下来，重载后还在', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('嗯'));
  const dir = mkdtempSync(join(tmpdir(), 'dw-qq-fwd-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'qq-native.json');
  const make = () => createQqNativeModule({ ctx, home: async () => { throw new Error('unused'); }, config: () => configOf(), stateFile, logger: quiet, transport: fakeTransport().factory });
  assert.equal(make().status().forwardOwn, true, '默认推');
  make().update({ forwardOwn: false, aliases: { '100100100': '小林' } });
  assert.equal(make().status().forwardOwn, false);
  assert.deepEqual(make().status().aliases, { '100100100': '小林' });
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { forwardOwn: false, aliases: { '100100100': '小林' } });
});

test('面板存的唤醒词落盘，重载后还在；mention 群里带词就算在叫她', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('嗯，我在'));
  const dir = mkdtempSync(join(tmpdir(), 'dw-qq-kw-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'qq-native.json');
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const make = () => createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ allowGroups: ['700700700'], groupTrigger: 'mention' }), stateFile, logger: quiet, transport: wire.factory });
  const qq = make();
  qq.start(); cleanup.push(qq.stop);
  // 先来一条既不 @ 也不带词的，不该接
  wire.emitGroup(incoming({ kind: 'group', groupId: '700700700', userId: '300', messageId: 'kw-1', text: '今天天气不错' }));
  await settle(800);
  assert.deepEqual(wire.sent, [], '没叫她就不开口');
  // 存下唤醒词，再带词来一条，就该接了
  qq.update({ groupKeywords: ['大肥鱼'] });
  assert.deepEqual(make().status().groupKeywords, ['大肥鱼']);
  wire.emitGroup(incoming({ kind: 'group', groupId: '700700700', userId: '300', messageId: 'kw-2', text: '这条是给大肥鱼看的' }));
  await settle(800);
  assert.equal(wire.sent.length, 1, '命中唤醒词，开口');
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { groupKeywords: ['大肥鱼'] });
});

test('面板改的合批窗口存下来，重载后还在；没改过的就是配置里的', async t => {
  const { ctx } = await hostFixture(t, () => textResponse('嗯'));
  const dir = mkdtempSync(join(tmpdir(), 'dw-qq-batch-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'qq-native.json');
  const make = () => createQqNativeModule({ ctx, home: async () => { throw new Error('unused'); }, config: () => configOf(), stateFile, logger: quiet, transport: fakeTransport().factory });
  assert.equal(make().status().batchQuietMs, configOf().batchQuietMs);
  make().update({ batchQuietMs: 0 });
  assert.equal(make().status().batchQuietMs, 0);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).batchQuietMs, 0);
});

test('关掉自动回复时收到的话不会无声消失：攒成「几条没看到」，下一轮她在「别处的动静」里看得到（#53）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ autoReply: false }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);
  const elsewhere = createElsewhere();
  t.after(elsewhere.register(channel.elsewhere));

  for (const id of ['gone-1', 'gone-2', 'gone-3']) wire.emit(incoming({ messageId: id, text: `第 ${id} 条` }));
  await settle(200);
  assert.deepEqual(wire.sent, [], '关着就是「收到但不理」，一个字都不发');
  assert.equal(channel.status().unanswered, 3);

  const block = elsewhere.take(agent.session, new Date());
  assert.match(block ?? '', /【别处的动静】/, block ?? '（一个字都没报）');
  assert.match(block ?? '', /3 条我还没看到/, block ?? '');
  assert.match(block ?? '', /刚刚/, block ?? '');
  // 同一个数不让她看第二遍；只有真的又来了一条，mark 才会变。
  assert.equal(elsewhere.take(agent.session, new Date()), undefined);
  wire.emit(incoming({ messageId: 'gone-4', text: '第四条' }));
  await settle(100);
  assert.equal(channel.status().unanswered, 4);
  assert.match(elsewhere.take(agent.session, new Date()) ?? '', /4 条我还没看到/);
});

test('她重新被叫到、真跑了一轮之后，攒下的话不再重复报（#53）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('我在'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  let autoReply = false;
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ autoReply }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);
  wire.emit(incoming({ messageId: 'off-1', text: '在吗' }));
  wire.emit(incoming({ messageId: 'off-2', text: '在吗在吗' }));
  await settle(200);
  assert.equal(channel.status().unanswered, 2, '关着的时候攒下了两条');
  autoReply = true;
  wire.emit(incoming({ messageId: 'off-3', text: '现在呢' }));
  await settle(800);
  assert.equal(wire.sent.length, 1, '这一条她回了');
  assert.equal(channel.status().unanswered, 0, '这一轮她看见了，不再重复报');
});

test('群里没叫她的话不算「没看到」：只有本该递给她、被静默或关着挡下的才记账（#53）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf({ autoReply: false }), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);
  const group = { kind: 'group' as const, groupId: '681528723' };

  // 没叫她的群消息给这一群留上下文，不进未读提醒。
  wire.emitGroup(incoming({ ...group, userId: '1001', messageId: 'g1', text: '随便聊聊' }));
  wire.emitGroup(incoming({ ...group, userId: '1002', messageId: 'g2', text: '今天吃啥' }));
  await settle(200);
  assert.equal(channel.status().unanswered, 0, '没人叫她的话不该记成「没看到」');

  // 叫了她，但自动回复关着：这一条本该递到她那儿，才该记。
  wire.emitGroup(incoming({ ...group, userId: '1003', messageId: 'g3', text: '在吗', segments: [{ type: 'at', data: { qq: '2039693365' } }] }));
  await settle(200);
  assert.equal(channel.status().unanswered, 1);
  wire.emitGroup(incoming({ ...group, userId: '1004', messageId: 'g4', text: '之后的闲聊' }));
  assert.match(channel.elsewhere.news(new Date(), agent.session)[0]!.text, /1 条我还没看到，最后是1003/);
  assert.deepEqual(wire.sent, [], '关着就是收到但不理');
});

test('「别处的动静」不把某一个群的账报回它自己那个会话（#53）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const groupAgent = (await ctx.agents.create({ sessionId: SessionId('qq-group-681528723'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  // 群会话属于这个群；她的家会话不属于任何一个 QQ 会话。
  const groupKey = JSON.stringify(['qq', '2039693365', 'group', '681528723']);
  const channel = createQqNativeModule({
    ctx, home: async () => agent, logger: quiet, transport: wire.factory,
    config: () => configOf({ autoReply: false }),
    sessionKey: id => id === groupAgent.session.id ? groupKey : undefined,
  });
  channel.start(); cleanup.push(channel.stop);
  const elsewhere = createElsewhere();
  t.after(elsewhere.register(channel.elsewhere));

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '1003', messageId: 'g1', text: '在吗', segments: [{ type: 'at', data: { qq: '2039693365' } }] }));
  await settle(200);
  assert.equal(channel.status().unanswered, 1);

  // 她在家会话里：该知道有人叫过她。
  assert.match(elsewhere.take(agent.session, new Date()) ?? '', /1 条我还没看到/);
  // 她在那个群自己的会话里：原文已经写在这一轮带的上下文里，不该再说一遍。
  assert.equal(elsewhere.take(groupAgent.session, new Date()), undefined);
});

test('读完这一轮时只清掉开轮前的未读', () => {
  const presence = createQqPresence();
  const entry = { kind: 'private' as const, id: '1', name: '测试', speaker: '小鱼', at: Date.now(), unread: true };
  presence.record(entry);
  const finishTurn = presence.acknowledge('private', '1');
  presence.record(entry);
  finishTurn();
  assert.equal(presence.totalUnread(), 1);
  assert.match(presence.unread(new Date())[0]!.text, /1 条我还没看到/);
});

test('a QQ message that reached her late says how long ago it was sent (#72)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('嗯'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({ ctx, home: async () => agent, config: () => configOf(), logger: quiet, transport: wire.factory });
  channel.start(); cleanup.push(channel.stop);
  wire.emit({ ...incoming(), time: Math.floor(Date.now() / 1000) - 30 * 60 });
  for (let tries = 0; tries < 50 && !requests.length; tries++) await settle(100);
  assert.match(JSON.stringify(requests[0]!.messages), /这条是 30 分钟前发的，不是刚刚说的。/);
});

test('阳台 WS 收到 null JSON 原始值不崩溃，且当前话不重复进入当轮 recall（M-07 / L-01 / H-09）', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('收到啦'); });
  const bridgeAgent = (await ctx.agents.create({ sessionId: SessionId('bridge-thread'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const dir = mkdtempSync(join(tmpdir(), 'dw-bridge-sec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const srvPort = await (async () => {
    const netMod = await import('node:net');
    const s = netMod.createServer();
    await once(s.listen(0, '127.0.0.1'), 'listening');
    const p = (s.address() as { port: number }).port;
    await new Promise<void>(resolve => s.close(() => resolve()));
    return p;
  })();
  const liveBridge = createNativeBridge({
    ctx,
    worldId: 'world-a',
    session: async () => bridgeAgent,
    config: () => ({ port: srvPort, token: 'sec', title: '阳台', contextMessages: 6 }),
    worldDir: dir,
    script: 'qq-line.js',
    log: () => {},
  });
  await liveBridge.start();
  cleanup.push(() => liveBridge.stop());

  const ws = new WebSocket(`ws://127.0.0.1:${srvPort}/?token=sec`);
  await once(ws, 'open');
  const frames: Array<Record<string, unknown>> = [];
  ws.on('message', raw => { frames.push(JSON.parse(String(raw)) as Record<string, unknown>); });

  // M-07: sending JSON "null" must return error frame without crashing process
  ws.send('null');
  for (let i = 0; i < 40 && frames.length === 0; i++) await settle(25);
  assert.equal(frames[0]?.kind, 'error');

  // L-01: first message must NOT have recall; second message recall has only first turn (not second)
  ws.send(JSON.stringify({ kind: 'message', threadId: 't1', from: '测试', text: '第一句独立话' }));
  for (let i = 0; i < 80 && requests.length < 1; i++) await settle(25);
  const req1Json = JSON.stringify(requests[0]!.messages);
  assert.doesNotMatch(req1Json, /dsh-world-channel-context/);

  ws.send(JSON.stringify({ kind: 'message', threadId: 't1', from: '测试', text: '第二句独立话' }));
  for (let i = 0; i < 80 && requests.length < 2; i++) await settle(25);
  const req2 = requests[1]!.messages;
  const recallMsg = req2.find(m => m.role === 'user' && (m as { source?: { kind?: string } }).source?.kind === 'dsh-world-channel-context') as { source?: { worldId?: string }; content?: Array<{ text?: string }> } | undefined;
  assert.ok(recallMsg, 'second turn has recall');
  assert.equal(recallMsg!.source?.worldId, 'world-a');
  const recallText = recallMsg!.content?.map(c => c.text ?? '').join('') ?? '';
  assert.match(recallText, /第一句独立话/);
  assert.doesNotMatch(recallText, /第二句独立话/);

  ws.close();
});

test('[[quote]] 把引用挂到第一条消息头上；不带 id 时留空串，等发送时再补', () => {
  const plan = planReply('好的，我看一下\n\n[[quote]]\n\n收到啦');
  assert.deepEqual(plan.messages[0], [{ type: 'reply', id: '' }, { type: 'text', text: '好的，我看一下' }]);
  assert.equal(plan.messages[1], '收到啦');
});

test('指定引用仍然使用已有的 [[reply:id]]', () => {
  const plan = planReply('[[reply:123456]]我回你这条');
  assert.deepEqual(plan.messages[0], [{ type: 'reply', id: '123456' }, { type: 'text', text: '我回你这条' }]);
});

test('只有 [[quote]] 没有正文时不凑出一条只有引用的空消息', () => {
  const plan = planReply('[[quote]]');
  assert.deepEqual(plan.messages, []);
});

test('一句里写两次 [[quote]] 也只引用一次', () => {
  const plan = planReply('[[quote]]\n\n[[quote]]两遍');
  assert.deepEqual(plan.messages[0], [{ type: 'reply', id: '' }, { type: 'text', text: '两遍' }]);
});

test('代码块里的 [[quote]] 原样留着，不当标记解析', () => {
  const plan = planReply('看这段：\n\n```\n[[quote]] 不该被解析\n```\n\n[[quote]]真的引用');
  const flat = JSON.stringify(plan.messages);
  assert.match(flat, /不该被解析/, '代码块内容保留');
  const quoted = plan.messages.filter(m => Array.isArray(m) && m.some(p => p.type === 'reply'));
  assert.equal(quoted.length, 1, '只有真正那条带引用');
});

test('[[quote]] 和图片标记能同段共存，引用排在段首', () => {
  const plan = planReply('[[quote]][[img:C:\\a\\b.jpg]]看图');
  assert.deepEqual(plan.messages[0], [
    { type: 'reply', id: '' },
    { type: 'image', file: 'C:\\a\\b.jpg' },
    { type: 'text', text: '看图' },
  ]);
});

test('没写 [[quote]] 的回复完全不受影响', () => {
  const plan = planReply('没有标记的回复\n\n第二段');
  assert.deepEqual(plan.messages, ['没有标记的回复', '第二段']);
});

test('[[quote]] 与 [[reply:999]] 同段时不产生重复 reply 段，超长首段拆条后仍只在第一条带引用', () => {
  const dup = planReply('[[quote]][[reply:999]]指定优先');
  assert.deepEqual(dup.messages[0], [{ type: 'reply', id: '999' }, { type: 'text', text: '指定优先' }]);

  const long = Array.from({ length: 120 }, (_, i) => `第${i}行：超长文本首段拆条测试。`).join('\n');
  assert.ok(Array.from(long).length > MAX_MESSAGE_CHARS);
  const splitQuoted = planReply(`[[quote]]${long}`);
  assert.ok(splitQuoted.messages.length >= 2);
  assert.equal((splitQuoted.messages[0] as Array<{ type: string; id?: string }>)[0]?.type, 'reply');
  assert.equal((splitQuoted.messages[0] as Array<{ type: string; id?: string }>)[0]?.id, '');
  assert.equal(typeof splitQuoted.messages[1], 'string');
});

test('ownerAlwaysReply：群里显式 ownerQQ 说话不用 @ 也必接，默认关，且不拿 allowPrivate[0] 顶替（#165）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('来了'));
  const groupAgent = (await ctx.agents.create({ sessionId: SessionId('group-owner'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const dir = mkdtempSync(join(tmpdir(), 'dw-qq-owner-reply-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'qq-native.json');
  const wire = fakeTransport();
  const channel = createQqNativeModule({
    ctx,
    home: async () => groupAgent,
    config: () => configOf({ ownerQQ: '10001', allowPrivate: ['20002'], allowGroups: ['681528723'], groupTrigger: 'mention' }),
    stateFile,
    logger: quiet,
    transport: wire.factory,
  });
  channel.start(); cleanup.push(channel.stop);

  // 默认关：ownerQQ 在群里没 @ 她时不接
  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '10001', messageId: 'g-off-1', text: '在干嘛' }));
  await settle(150);
  assert.equal(wire.sent.length, 0);

  // 面板开启 ownerAlwaysReply 并落盘
  const updated = channel.update({ ownerAlwaysReply: true, splitSentences: true });
  assert.equal(updated.ownerAlwaysReply, true);
  assert.equal(updated.splitSentences, true);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { ownerAlwaysReply: true, splitSentences: true });

  // 非 owner（哪怕在 allowPrivate[0]）没 @ 依然不接
  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '20002', messageId: 'g-other-1', text: '我也说一句' }));
  await settle(150);
  assert.equal(wire.sent.length, 0);

  // 显式 ownerQQ 没 @ 直接必接
  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '10001', messageId: 'g-on-1', text: '主人喊你呢' }));
  await settle(100);
  await waitForReply(channel);
  assert.equal(wire.sent.length, 1);
  assert.equal(wire.sent[0]?.kind, 'group');
  assert.equal(wire.sent[0]?.to, '681528723');

  // autoReply: false 时依然不回
  channel.update({ autoReply: false });
  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '10001', messageId: 'g-muted-1', text: '关着自动回复' }));
  await settle(150);
  assert.equal(wire.sent.length, 1);
});

test('ownerAlwaysReply 开启但 ownerQQ 为空时，不拿 allowPrivate[0] 顶替（#165）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const groupAgent = (await ctx.agents.create({ sessionId: SessionId('group-no-owner'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({
    ctx,
    home: async () => groupAgent,
    config: () => configOf({ ownerQQ: '', allowPrivate: ['20002'], allowGroups: ['681528723'], ownerAlwaysReply: true }),
    logger: quiet,
    transport: wire.factory,
  });
  channel.start(); cleanup.push(channel.stop);

  wire.emitGroup(incoming({ kind: 'group', groupId: '681528723', userId: '20002', messageId: 'g-priv-1', text: '测试' }));
  await settle(150);
  assert.equal(wire.sent.length, 0);
});

test('splitSentences：按句末标点拆泡，合并短句，屏蔽代码块/URL/小数点，限制最多 12 条（#165）', () => {
  // 默认不开启时保持单段
  const raw = '今天版本升级到 0.8.11 啦！看看 https://example.com/?a=1!b=2 吧。嗯！还有一件事。';
  assert.deepEqual(planReply(raw).messages, [raw]);

  // 开启后按句拆开，小数点与 URL 不切，少于 6 字的「嗯！」并回上一条
  assert.deepEqual(planReply(raw, { splitSentences: true }).messages, [
    '今天版本升级到 0.8.11 啦！',
    '看看 https://example.com/?a=1!b=2 吧。嗯！',
    '还有一件事。',
  ]);

  // 含结束引号的句末不拆碎引号
  assert.deepEqual(splitIntoSentences('她说：“今天真开心。”然后就走了！'), [
    '她说：“今天真开心。”',
    '然后就走了！',
  ]);

  // 围栏代码块保持完整，不被按句拆散
  const withCode = '看这段代码：\n\n```\nconst a = 1; // 第一句。第二句！\n```\n\n现在可以跑了吗？应该没问题了！';
  assert.deepEqual(planReply(withCode, { splitSentences: true }).messages, [
    '看这段代码：',
    '```\nconst a = 1; // 第一句。第二句！\n```',
    '现在可以跑了吗？',
    '应该没问题了！',
  ]);

  // 超过 MAX_MESSAGE_CHUNKS (12) 条时合并进最后一条，不无限刷屏
  const many = Array.from({ length: 18 }, (_, i) => `第${i + 1}条比较长的句子内容。`).join('');
  const capped = planReply(many, { splitSentences: true }).messages;
  assert.equal(capped.length, MAX_MESSAGE_CHUNKS);
  assert.match(String(capped[MAX_MESSAGE_CHUNKS - 1]), /第18条比较长的句子内容。/);

  // 与 [[quote]] 配合时仍只在第一条带引用
  const quoted = planReply('[[quote]]第一句比较长的话。\n第二句比较长的话！', { splitSentences: true });
  assert.deepEqual(quoted.messages[0], [{ type: 'reply', id: '' }, { type: 'text', text: '第一句比较长的话。' }]);
  assert.equal(quoted.messages[1], '第二句比较长的话！');
});

test('splitSentences 端到端：开启后一次回复分多条发往 QQ（#165）', async t => {
  const { ctx, cleanup } = await hostFixture(t, () => textResponse('第一句长一点的回复。第二句长一点的回复！'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('split-e2e'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const wire = fakeTransport();
  const channel = createQqNativeModule({
    ctx,
    home: async () => agent,
    config: () => configOf({ splitSentences: true }),
    logger: quiet,
    transport: wire.factory,
  });
  channel.start(); cleanup.push(channel.stop);

  wire.emit(incoming({ messageId: 'm-split-1', text: '说说看' }));
  await settle(100);
  await waitForReply(channel);
  assert.deepEqual(wire.sent.map(item => item.text), ['第一句长一点的回复。', '第二句长一点的回复！']);
});

test('QQ replyTimeoutMs is configurable dynamically via createQqHome and module status/update (#191)', async t => {
  const { ctx, cleanup } = await hostFixture(t, async function* () {
    await new Promise(resolve => setTimeout(resolve, 250));
    yield* textResponse('太晚了');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('qq-timeout'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  let timeoutMs = 40;
  const home = createQqHome({ ctx, home: async () => agent, replyTimeoutMs: () => timeoutMs });
  cleanup.push(home.stop);
  const id = speakerIdentity({ channel: 'qq', accountId: 'bot', conversationType: 'private', conversationId: '3475994805', speakerId: 'qq:3475994805' });
  await assert.rejects(() => home.ask('等会儿', id), /QQ home reply timed out/);
  timeoutMs = 1_000;
  assert.equal((await home.ask('再等会儿', id)).text, '太晚了');

  const dir = mkdtempSync(join(tmpdir(), 'dw-qq-timeout-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'qq-native.json');
  const wire = fakeTransport();
  const make = () => createQqNativeModule({
    ctx, home: async () => agent, config: () => configOf(), stateFile, logger: quiet, transport: wire.factory,
  });
  const channel = make();
  await channel.start(); cleanup.push(channel.stop);
  assert.equal(channel.status().replyTimeoutMs, 10 * 60_000);
  assert.equal(channel.update({ replyTimeoutMs: 20 * 60_000 }).replyTimeoutMs, 20 * 60_000);
  assert.equal(make().status().replyTimeoutMs, 20 * 60_000);
});

test('QQ 空间开关重载、通知只进家会话，关闭后无网络请求或外发', async t => {
  const { ctx, root } = await hostFixture(t, () => textResponse('unused'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stateFile = join(root, 'qq-native.json');
  const wire = fakeTransport();
  let reads = 0, wakes = 0;
  const make = () => createQqNativeModule({
    ctx, stateFile, home: async () => assert.fail('unused'), config: configOf, logger: quiet,
    isHome: id => id === 'test-home',
    transport: options => ({
      ...wire.factory(options),
      async qzoneSnapshot() { return { account: '42', keys: ++reads === 1 ? [] : ['private-key'] }; },
    }),
    async wakeForQzone() { wakes++; return true; },
  });
  const first = make();
  assert.equal(first.status().qzoneWatch, false);
  first.update({ qzoneWatch: true });
  first.stop();
  const channel = make();
  t.after(() => channel.stop());
  assert.equal(channel.status().qzoneWatch, true);
  channel.start();
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await new Promise<void>(resolve => setImmediate(resolve)); };
  await advance(5000);
  await advance(300_000);
  assert.equal(wakes, 1);
  const news = (id: string) => channel.elsewhere.news(new Date(), { id } as never);
  assert.deepEqual(news('group'), []);
  assert.match(news('test-home')[0]!.text, /1 条/);
  assert.doesNotMatch(JSON.stringify(news('test-home')), /private-key/);
  channel.update({ qzoneWatch: false });
  await advance(300_000);
  assert.equal(reads, 2);
  assert.deepEqual(news('test-home'), []);
  assert.deepEqual(wire.sent, []);
});
