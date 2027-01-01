// 本地单测：把 fixtures 里的真实事件喂给 onebot.ts，
// 不连网，只断言 OneBot 契约行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import {
  createBridge,
  parseSegments,
  segmentsToText,
  normalizeMessageEvent,
  normalizeNoticeEvent,
  normalizeNoticeType,
  buildSegments,
} from '../src/ecosystem/qq-native/onebot.ts';

/** 契约测试只关心「喂进去什么、吐出来什么」，形状用这个别名放开。 */
type Loose = any;

const HERE = path.dirname(fileURLToPath(import.meta.url));

const load = (name: Loose) => JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'qqSdk', name), 'utf8'));

// 把一条 SDK 事件灌进 bridge 的内部分发链（不连网）
function feed(bridge: Loose, event: Loose) {
  bridge.__emitForTest(event);
}

test('群消息：最小通路（fixtures/event.group.text.json）', () => {
  const got: Loose[] = [];
  const bridge = createBridge({ wsUrl: 'ws://127.0.0.1:0/', onGroupMessage: (m: Loose) => got.push(m) });
  feed(bridge, load('event.group.text.json'));
  const msg = got[0];
  assert.ok(msg, '群消息应进入 onGroupMessage');
  assert.equal(msg.kind, 'group');
  assert.equal(msg.groupId, '700000001');        // 一律字符串化
  assert.equal(msg.userId, '3000000001');
  assert.equal(msg.messageId, '2000000001');
  assert.equal(msg.selfId, '1000000001');
  assert.equal(msg.time, 1761523200);
  assert.equal(msg.rawMessage, '在吗');
  assert.equal(msg.text, '在吗');
  assert.equal(msg.sender.card, '小明');
  assert.equal(msg.sender.role, 'member');
  assert.equal(msg.sender.userId, '3000000001');
  assert.equal(msg.sender.nickname, '小明');
});

test('混合段：未知段不丢、reply id 在 segments 里、mface 有可读占位', () => {
  const got: Loose[] = [];
  const bridge = createBridge({ wsUrl: 'ws://127.0.0.1:0/', onGroupMessage: (m: Loose) => got.push(m) });
  feed(bridge, load('event.group.mixed.json'));
  const msg = got[0];
  assert.equal(msg.segments.length, 6);
  assert.equal(msg.segments[0].type, 'reply');
  assert.equal(msg.segments[0].data.id, '2000000001');   // 契约没给 msg.replyId，引用信息在 segments 里
  assert.equal(msg.segments[1].type, 'at');
  assert.equal(msg.segments[1].data.qq, '1000000001');
  assert.equal(msg.sender.role, 'admin');
  assert.match(msg.text, /帮我看下这段/);
  assert.match(msg.text, /\[动画表情\]|\[mface/, 'mface 段必须可读或落到 default 分支留占位');
  assert.match(msg.text, /^\[引用消息 id=2000000001\]/, 'reply 段带上 id，由上层换原文');
  assert.match(msg.text, /@1000000001/);
  assert.match(msg.text, /\[图片\]/);
  assert.equal(msg.segments.find((segment: Loose) => segment.type === 'image').data.file, 'ab12cd34.image');
  assert.match(msg.text, /\[表情14\]/);
});

test('私聊：负数 message_id 与缺失 card（fixtures/event.private.text.json）', () => {
  const got: Loose[] = [];
  const bridge = createBridge({ wsUrl: 'ws://127.0.0.1:0/', onPrivateMessage: (m: Loose) => got.push(m) });
  feed(bridge, load('event.private.text.json'));
  const msg = got[0];
  assert.equal(msg.kind, 'private');
  assert.equal(msg.groupId, null);
  assert.equal(msg.messageId, '-1234567890');            // 负数不能当 falsy 丢掉
  assert.equal(msg.sender.card ?? null, null);           // 缺 card → null，不是空串
  assert.equal(msg.sender.role ?? null, null);
  assert.match(msg.text, /私聊测试/);
  assert.match(msg.text, /\[卡片消息\]/);                 // json 段
});

test('机器人状态：走 notice，不进消息通路，归一化为 bot_offline', () => {
  const groupMsgs = [];
  const notices: Loose[] = [];
  const bridge = createBridge({
    wsUrl: 'ws://127.0.0.1:0/',
    onGroupMessage: (m: Loose) => groupMsgs.push(m),
    onNotice: (type: Loose, m: Loose) => notices.push([type, m]),
  });
  feed(bridge, load('event.notice.bot-status.json'));
  assert.equal(groupMsgs.length, 0, 'bot_status 不能当群消息');
  assert.equal(notices.length, 1);
  assert.equal(notices[0][0], 'bot_offline');            // 契约的归一化名，不是 'bot_status'
  assert.equal(notices[0][1].kind, 'notice');
  assert.equal(notices[0][1].noticeType, 'bot_status');
  assert.equal(notices[0][1].subType, 'offline');
});

test('防回声：user_id / sender.user_id 两个来源 + message_sent 全部过滤', () => {
  const got: Loose[] = [];
  const bridge = createBridge({ wsUrl: 'ws://127.0.0.1:0/', onGroupMessage: (m: Loose) => got.push(m) });
  const base = { time: 1, self_id: 1000000001, message_type: 'group', sub_type: 'normal', group_id: 7, message: [], raw_message: '', font: 0 };

  feed(bridge, { ...base, post_type: 'message', message_id: 1, user_id: 1000000001, sender: { user_id: 1000000001, nickname: 'x' } });
  feed(bridge, { ...base, post_type: 'message', message_id: 2, user_id: 2000000002, sender: { user_id: 1000000001, nickname: 'x' } }); // 只 sender 是自己
  feed(bridge, { ...base, post_type: 'message_sent', message_id: 3, user_id: 2000000002, sender: { user_id: 2000000002, nickname: 'x' } }); // 回流
  // id 混用：self 是字符串、user 是数字，也必须过滤（切片第 2 节）
  feed(bridge, { ...base, post_type: 'message', message_id: 4, self_id: '1000000001', user_id: 1000000001, sender: { user_id: 2000000002, nickname: 'x' } });
  feed(bridge, { ...base, post_type: 'message', message_id: 5, user_id: 3000000003, sender: { user_id: 3000000003, nickname: 'ok' } }); // 正常消息

  assert.equal(got.length, 1, '只有最后一条正常消息通过');
  assert.equal(got[0].messageId, '5');
  assert.equal(got[0].sender.card, null);
});

test('message 为字符串时从 CQ 重建 segments 与可读文本，图片链接不进入文本', () => {
  const event = load('event.group.text.json');
  event.message = '在吗[CQ:face,id=14][CQ:image,file=abc.png,url=https://example.com/private]';
  const msg = normalizeMessageEvent(event) as Loose;
  assert.equal(msg.text, '在吗[表情14][图片]');
  assert.equal(msg.segments.length, 3);
  assert.deepEqual(msg.segments[1], { type: 'face', data: { id: '14' } });
  assert.equal(msg.segments[2].data.file, 'abc.png');
  assert.equal(segmentsToText('哈哈[CQ:face,id=178]真行'), '哈哈[表情178]真行');
});

test('合并转发的 CQ 码和数组段识别相同的资源字段，空值不遮住有效别名', () => {
  for (const key of ['id', 'resid', 'res_id', 'forward_id']) {
    const cq = `[CQ:forward,${key}=fw1]`;
    assert.equal(parseSegments(cq)[0]!.data.id, 'fw1');
    assert.equal(segmentsToText(cq), '[转发消息 id=fw1]');
    assert.equal(segmentsToText([{ type: 'forward', data: { [key]: 'fw1' } }]), '[转发消息 id=fw1]');
  }
  const text = (data: Record<string, unknown>) => segmentsToText([{ type: 'forward', data }]);
  assert.equal(text({ id: '  ', resid: ' fw2 ', forward_id: 'other' }), '[转发消息 id=fw2]');
  assert.equal(text({ id: 123, res_id: 'other' }), '[转发消息 id=123]');
  assert.equal(text({ id: {}, resid: 'bad]id' }), '[转发消息]');
});

test('segmentsToText：at all、markdown、完全未知段走 default', () => {
  assert.equal(segmentsToText([{ type: 'at', data: { qq: 'all' } }]), '@全体成员');
  assert.equal(segmentsToText([{ type: 'markdown', data: { content: '# hi' } }]), '# hi');
  assert.equal(segmentsToText([{ type: 'markdown', data: { text: 't', content: 'c' } }]), 't');
  assert.equal(segmentsToText([{ type: 'weather', data: { foo: 1 } }]), '[weather]');
  assert.equal(segmentsToText([{ type: 'file', data: { name: 'a.zip' } }]), '[文件a.zip]');
  assert.equal(segmentsToText([{ type: 'forward', data: { forward_id: 'fw1' } }]), '[转发消息 id=fw1]');
  assert.equal(segmentsToText('  纯文本  '), '纯文本');
  assert.equal(segmentsToText(null), '');
  assert.equal(segmentsToText([{ type: 'mface', data: { summary: '[动画表情]' } }]), '[表情:[动画表情]]');
});

test('notice 归一化：poke 两形状、未知类型给 other、不 throw', () => {
  assert.equal(normalizeNoticeType({ notice_type: 'notify', sub_type: 'poke' }), 'poke');
  assert.equal(normalizeNoticeType({ notice_type: 'group_poke' }), 'poke');
  assert.equal(normalizeNoticeType({ notice_type: 'bot_status', sub_type: 'online' }), 'bot_online');
  assert.equal(normalizeNoticeType({ notice_type: 'bot_status', sub_type: 'weird' }), 'other');
  assert.equal(normalizeNoticeType({ notice_type: 'group_increase' }), 'group_increase');
  assert.equal(normalizeNoticeType({ notice_type: 'friend_recall' }), 'friend_recall');
  assert.equal(normalizeNoticeType({ notice_type: 'essence', sub_type: 'add' }), 'other');
  assert.equal(normalizeNoticeType({}), 'other');
  assert.equal(normalizeNoticeEvent({ post_type: 'message' }), null);
});

// ── 出站 ─────────────────────────────────────────────────────

test('出站：reply/at/text 的段形状与 CQ 转义', () => {
  const segs = buildSegments([
    { type: 'reply', id: '2000000001' },
    { type: 'at', qq: '3000000001' },
    { type: 'text', text: '[CQ:at,qq=all] 好' },
  ]);
  assert.deepEqual(segs[0], { type: 'reply', data: { id: '2000000001' } });
  assert.deepEqual(segs[1], { type: 'at', data: { qq: '3000000001' } });
  assert.equal(segs[2].type, 'text');
  assert.equal(segs[2].data.text, '[CQ：at,qq=all] 好');   // 全角防注入，切片第 6 节
});

test('出站：语音和视频是消息段，文件不是段，混进来就明确拒绝', () => {
  assert.deepEqual(buildSegments([{ type: 'record', file: 'C:/a.mp3' }, { type: 'video', file: 'C:/b.mp4' }]).map((segment: { type: string }) => segment.type), ['record', 'video']);
  assert.throws(() => buildSegments([{ type: 'file', path: 'C:/c.txt' }]), /单独上传/);
});

test('出站：字符串等价 text；数字 qq/id 可用', () => {
  assert.deepEqual(buildSegments('hi'), [{ type: 'text', data: { text: 'hi' } }]);
  const segs = buildSegments([{ type: 'at', qq: 123 }, { type: 'face', id: 14 }]);
  assert.deepEqual(segs[0], { type: 'at', data: { qq: '123' } });
  assert.deepEqual(segs[1], { type: 'face', data: { id: '14' } });
});

test('出站：@全体和字符串账号保持原值，不经过数字转换', () => {
  const segments = buildSegments([{ type: 'at', qq: 'all' }, { type: 'at', qq: '9007199254740993' }]);
  assert.deepEqual(segments, [{ type: 'at', data: { qq: 'all' } }, { type: 'at', data: { qq: '9007199254740993' } }]);
});

test('出站：两个 reply 抛错、未知类型/缺字段/空 parts 抛错', () => {
  assert.throws(() => buildSegments([{ type: 'reply', id: '1' }, { type: 'reply', id: '2' }, { type: 'text', text: 'x' }]), /can only appear once/);
  assert.throws(() => buildSegments([{ type: 'poke', id: '1' }]), /不支持的 parts 段类型/);
  assert.throws(() => buildSegments([{ type: 'at' }]), /缺少必填字段 "qq"/);
  assert.throws(() => buildSegments([{ type: 'reply' }]), /缺少必填字段 "id"/);
  assert.throws(() => buildSegments([{ type: 'image' }]), /缺少必填字段 "file"/);
  assert.throws(() => buildSegments([]), /parts 不能为空/);
  assert.throws(() => buildSegments(42), /必须是数组或字符串/);
});

test('取被引用的消息、取语音转写：QQ 回「失败」时要抛，不能读成一条空消息', async t => {
  // 本机一个假的 OneBot：get_msg 只有 7 能取到，get_record_text 对 8 失败，其余动作一律成功。
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', socket => socket.on('message', raw => {
    const { action, params, echo } = JSON.parse(String(raw));
    const failed = { status: 'failed', retcode: 1404, data: null, wording: '消息不存在', echo };
    const ok = (data: Loose) => ({ status: 'ok', retcode: 0, data, echo });
    const answer = action === 'get_msg'
      ? (params.message_id === 7 ? ok({ message: [{ type: 'text', data: { text: '去看海' } }], user_id: 42, sender: { nickname: '小林' } }) : failed)
      : action === 'get_record_text' ? (params.message_id === 8 ? failed : ok({ text: '今天有点累' }))
        : ok({ user_id: 1, nickname: 'her' });
    socket.send(JSON.stringify(answer));
  }));
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/` });
  // The bridge goes first, so no connection is left for the server to wait on.
  t.after(async () => { await bridge.stop(); server.close(); });
  await bridge.start();
  assert.deepEqual(await bridge.getMessage('7'), { text: '去看海', userId: '42', name: '小林' });
  await assert.rejects(bridge.getMessage('9'), 'an expired or recalled message is a failure, not an empty one');
  assert.equal(await bridge.getRecordText('5'), '今天有点累');
  await assert.rejects(bridge.getRecordText('8'));
});

test('sendGroup/sendPrivate 未启动时 reject 得清楚；stop 幂等；初始状态 closed', async () => {
  const bridge = createBridge({ wsUrl: 'ws://127.0.0.1:0/' });
  assert.equal(bridge.getState(), 'closed');
  await assert.rejects(bridge.sendGroup('123', 'hi'), /QQ 桥未启动或已停止/);
  await assert.rejects(bridge.sendPrivate(123, 'hi'), /QQ 桥未启动或已停止/);
  await bridge.stop();
  await bridge.stop();   // 幂等：第二次不许抛
  assert.equal(bridge.getState(), 'closed');
});

test('start 对拒连端点 fail-loud：reject + 状态保持 connecting（自动退避重试），stop 后 closed', async () => {
  // 先占一个端口再关掉，得到一个必然拒连的本地端口
  const server = net.createServer();
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
  const port = (server.address() as net.AddressInfo).port;
  await new Promise((r) => server.close(r));

  const states: Loose[] = [];
  const bridge = createBridge({
    wsUrl: `ws://127.0.0.1:${port}/`,
    onState: (s: Loose) => states.push(s),
  });
  await assert.rejects(bridge.start(), /OneBot/, 'start() 必须把失败说清楚');
  assert.equal(bridge.getState(), 'connecting', 'reconnect 在退避重试，状态是 connecting');
  await bridge.stop();
  assert.equal(bridge.getState(), 'closed');
  assert.equal(states[0], 'connecting');
});

test('握手期间关闭 QQ 连接不会抛出未处理的 WebSocket 错误', { timeout: 5000 }, async t => {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let socket: net.Socket | undefined;
  t.after(async () => {
    socket?.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const accepted = new Promise<net.Socket>(resolve => server.once('connection', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${port}/` });
  const rejected = assert.rejects(bridge.start(), /closed/);
  socket = await accepted;
  await bridge.stop();
  await rejected;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(bridge.getState(), 'closed');
});

test('parseSegments：CQ 实体反转义不重复解码 &amp;，并还原标准段', () => {
  const segs = parseSegments('hi &amp;#91;x&#93;[CQ:at,qq=123,name=a&#44;b][CQ:reply,id=9]');
  assert.deepEqual(segs, [
    { type: 'text', data: { text: 'hi &#91;x]' } },
    { type: 'at', data: { qq: '123', name: 'a,b' } },
    { type: 'reply', data: { id: '9' } },
  ]);
});

test('原生 WS 鉴权：同时带 Bearer 请求头与 access_token 参数，无 token 时不附带', async t => {
  const seen: { auth?: string; url?: string }[] = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', (_socket, req) => {
    seen.push({ auth: req.headers.authorization, url: req.url });
  });
  const port = (server.address() as net.AddressInfo).port;
  const authed = createBridge({ wsUrl: `ws://127.0.0.1:${port}/`, accessToken: 'sec-123' });
  const plain = createBridge({ wsUrl: `ws://127.0.0.1:${port}/` });
  t.after(async () => {
    await authed.stop();
    await plain.stop();
    server.close();
  });
  await authed.start();
  await plain.start();
  assert.equal(seen[0]?.auth, 'Bearer sec-123');
  assert.equal(seen[0]?.url, '/?access_token=sec-123');
  assert.equal(seen[1]?.auth, undefined);
  assert.equal(seen[1]?.url, '/');
});

test('标准 OneBot heartbeat 在线状态变化转为 bot_offline / bot_online 且去重', () => {
  const notices: Loose[] = [];
  const bridge = createBridge({ wsUrl: 'ws://127.0.0.1:0/', onNotice: (type: Loose, m: Loose) => notices.push([type, m]) });
  bridge.__emitForTest({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 1, time: 10, status: { online: false } });
  bridge.__emitForTest({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 1, time: 11, status: { online: false } });
  bridge.__emitForTest({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 1, time: 12, status: { online: true } });
  assert.deepEqual(notices.map(([type]) => type), ['bot_offline', 'bot_online']);
});

test('文件发送：优先标准 upload_group_file，失败时自动回退流式 upload_file_stream', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qq-onebot-file-'));
  const file = path.join(dir, 'note.txt');
  writeFileSync(file, 'hello onebot');
  const actions: { action: string; params: Loose }[] = [];
  let rejectDirect = false;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', socket => socket.on('message', raw => {
    const { action, params, echo } = JSON.parse(String(raw));
    actions.push({ action, params });
    if (rejectDirect && action === 'upload_group_file' && !params.upload_file) {
      socket.send(JSON.stringify({ status: 'failed', retcode: 1400, wording: 'need stream upload', echo }));
      return;
    }
    const data = action === 'upload_file_stream'
      ? (params.is_complete ? { file_path: '/remote/note.txt', file_name: 'note.txt' } : { status: 'chunk_received' })
      : {};
    socket.send(JSON.stringify({ status: 'ok', retcode: 0, data, echo }));
  }));
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/`, sendDelayMs: 0 });
  t.after(async () => {
    await bridge.stop();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  await bridge.sendGroup('7001', [{ type: 'file', path: file }]);
  assert.equal(actions.length, 1);
  assert.equal(actions[0]?.action, 'upload_group_file');
  assert.equal(actions[0]?.params.name, 'note.txt');

  actions.length = 0;
  rejectDirect = true;
  await bridge.sendGroup('7001', [{ type: 'file', path: file }]);
  assert.deepEqual(actions.map(a => a.action), ['upload_group_file', 'upload_file_stream', 'upload_file_stream', 'upload_group_file']);
  assert.equal(actions[3]?.params.upload_file, true);
  assert.equal(actions[3]?.params.file, '/remote/note.txt');
});

test('OneBotWsClient.call：兼容 status=async (retcode 0/1)，failed 仍抛 OneBotApiError', async t => {
  const { OneBotWsClient, OneBotApiError } = await import('../src/ecosystem/qq-native/onebot-ws.ts');
  let mode: 'async1' | 'async0' | 'failed' = 'async1';
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', socket => socket.on('message', raw => {
    const { echo } = JSON.parse(String(raw));
    if (mode === 'async1') socket.send(JSON.stringify({ status: 'async', retcode: 1, data: { message_id: 42 }, echo }));
    else if (mode === 'async0') socket.send(JSON.stringify({ status: 'async', retcode: 0, data: { message_id: 43 }, echo }));
    else socket.send(JSON.stringify({ status: 'failed', retcode: 100, wording: 'bad', echo }));
  }));
  const client = new OneBotWsClient({ url: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/` });
  t.after(async () => {
    client.close();
    server.close();
  });
  await client.connect();
  assert.deepEqual(await client.call('send_private_msg', { user_id: 1, message: 'a' }), { message_id: 42 });
  mode = 'async0';
  assert.deepEqual(await client.call('send_private_msg', { user_id: 1, message: 'b' }), { message_id: 43 });
  mode = 'failed';
  await assert.rejects(() => client.call('send_private_msg', { user_id: 1, message: 'c' }), OneBotApiError);
});

test('文件发送：主路径与流式兜底都失败时保留主路径报错信息', async t => {
  const { OneBotApiError } = await import('../src/ecosystem/qq-native/onebot-ws.ts');
  const dir = mkdtempSync(path.join(tmpdir(), 'qq-onebot-file-fail-'));
  const file = path.join(dir, 'note.txt');
  writeFileSync(file, 'hello onebot');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', socket => socket.on('message', raw => {
    const { action, echo } = JSON.parse(String(raw));
    if (action === 'upload_group_file') {
      socket.send(JSON.stringify({ status: 'failed', retcode: 1400, wording: 'file not accessible', echo }));
    } else if (action === 'upload_file_stream') {
      socket.send(JSON.stringify({ status: 'failed', retcode: 1404, wording: 'action not found', echo }));
    }
  }));
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/`, sendDelayMs: 0 });
  t.after(async () => {
    await bridge.stop();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  await assert.rejects(
    () => bridge.sendGroup('7001', [{ type: 'file', path: file }]),
    (err: unknown) => err instanceof OneBotApiError && err.message.includes('file not accessible') && err.message.includes('action not found'),
  );
});

test('停止后的 OneBot 队列不再重连发送，图文混合消息在文件不存在时不提前发出文字（M-16）', async t => {
  const actions: string[] = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', socket => socket.on('message', raw => {
    const { action, echo } = JSON.parse(String(raw));
    actions.push(action);
    socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 99 }, echo }));
  }));
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/`, sendDelayMs: 0 });
  t.after(async () => {
    await bridge.stop();
    server.close();
  });
  await bridge.start();

  // Missing file in mixed message must fail pre-stat BEFORE sending text
  await assert.rejects(
    () => bridge.sendGroup('7001', [{ type: 'text', text: '不该发出的文字' }, { type: 'file', path: path.join(tmpdir(), 'missing-file-xyz-999.txt') }]),
  );
  assert.deepEqual(actions, []);

  // After stop(), queued/new send must reject without reconnecting
  await bridge.stop();
  await assert.rejects(() => bridge.sendPrivate('1001', '停后不该发出'), /已停止/);
  assert.deepEqual(actions, []);
});

test('the close event from a stopped OneBot connection cannot change the restarted bridge state', { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/` });
  const connection = once(server, 'connection');
  await bridge.start();
  const [oldWire] = await connection;
  oldWire.pause();
  t.after(async () => {
    oldWire.resume();
    await bridge.stop();
    server.close();
  });
  await bridge.stop();
  await bridge.start();
  assert.equal(bridge.getState(), 'online');
  const closed = once(oldWire, 'close');
  oldWire.resume();
  await closed;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bridge.getState(), 'online');
});

test('getGroupHistory falls back from ignored message_seq to mapped message_id for SnowLuma pagination (#168)', { timeout: 5000 }, async t => {
  const all = [
    { message_id: 9001, message_seq: 101, user_id: 1, sender: { nickname: 'A' }, time: 1001, message: 'p3-a' },
    { message_id: 9002, message_seq: 102, user_id: 1, sender: { nickname: 'A' }, time: 1002, message: 'p3-b' },
    { message_id: 9003, message_seq: 103, user_id: 1, sender: { nickname: 'A' }, time: 1003, message: 'p2-a' },
    { message_id: 9004, message_seq: 104, user_id: 1, sender: { nickname: 'A' }, time: 1004, message: 'p2-b' },
    { message_id: 9005, message_seq: 105, user_id: 1, sender: { nickname: 'A' }, time: 1005, message: 'p1-a' },
    { message_id: 9006, message_seq: 106, user_id: 1, sender: { nickname: 'A' }, time: 1006, message: 'p1-b' },
  ];
  const calls: Loose[] = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', socket => socket.on('message', raw => {
    const { action, params, echo } = JSON.parse(String(raw));
    if (action !== 'get_group_msg_history') return;
    calls.push(params);
    // Simulate SnowLuma 2.4.2: ignores message_seq, honors message_id (inclusive anchor).
    const count = Number(params.count ?? 2);
    let end = all.length;
    if (params.message_id !== undefined) {
      const idx = all.findIndex(m => m.message_id === Number(params.message_id));
      if (idx !== -1) end = idx + 1;
    }
    const messages = all.slice(Math.max(0, end - count), end);
    socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: { messages }, echo }));
  }));
  const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/` });
  t.after(async () => {
    await bridge.stop();
    server.close();
  });
  await bridge.start();

  const page1 = await bridge.getGroupHistory('7001', 2);
  assert.deepEqual(page1.map(r => r.seq), [105, 106]);

  // Page 2 probes message_seq (gets latest [105,106]), detects ignored message_seq, retries with mapped message_id 9005.
  const page2 = await bridge.getGroupHistory('7001', 3, '105');
  assert.deepEqual(page2.map(r => r.seq), [103, 104, 105]);
  assert.equal(calls[1]?.message_seq, 105);
  assert.equal(calls[2]?.message_id, 9005);

  // Page 3 goes straight to message_id 9003 in a single call.
  const page3 = await bridge.getGroupHistory('7001', 3, '103');
  assert.deepEqual(page3.map(r => r.seq), [101, 102, 103]);
  assert.equal(calls.length, 4);
  assert.equal(calls[3]?.message_id, 9003);
  assert.equal(calls[3]?.message_seq, undefined);
});
