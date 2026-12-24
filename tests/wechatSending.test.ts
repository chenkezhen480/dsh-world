import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { deliveryOf } from 'dsh-world-core/internal/channelDelivery';
import { createWechatModule } from '../src/ecosystem/wechat/index.ts';
import { createWechatRecorder } from '../src/ecosystem/wechat/archive.ts';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createWechatSending } from '../src/ecosystem/wechat/sending.ts';
import { createStickerLibrary } from '../src/ecosystem/wechat/stickerLibrary.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

const chats = [{ id: 'owner', name: '伙伴' }, { id: 'family@chatroom', name: '家庭群' }];
const registration = { accountId: 'wxid_bot', chats, adapterId: '1'.repeat(32) };
const words = [{ type: 'text', text: '想跟你说句话' }, { type: 'sticker', stickerId: 'st_hello' }, { type: 'text', text: '晚安' }];
async function* call(name: string, args: object): AsyncIterable<StreamChunk> {
  const block = { type: 'tool-call' as const, id: ToolCallId(name), name, arguments: JSON.stringify(args) };
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments };
  yield { type: 'block-end', index: 0, block };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

test('a second adapter can claim eligible queued jobs without taking the first adapter’s claim', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const file = join(root, 'outbox.sqlite');
  const sending = createWechatSending({ ctx, file, worldId: 'test' });
  cleanup.push(() => sending.stop());
  const db = new DatabaseSync(file);
  try {
    const enqueue = db.prepare("INSERT INTO jobs(id,sessionId,messageId,status,body) VALUES (?,'home',?,'queued',?)");
    for (const [id, chatId] of [['first', 'owner'], ['private', 'owner'], ['group', 'family@chatroom']]) {
      enqueue.run(id!, id!, JSON.stringify({ id, accountId: registration.accountId, chatId, messages: words }));
    }
  } finally { db.close(); }
  assert.equal((await sending.poll(registration))?.id, 'first');
  const other = { ...registration, adapterId: '2'.repeat(32), chats: [chats[1]!] };
  assert.equal((await sending.poll(other))?.id, 'group');
  assert.equal((await sending.poll(other))?.id, 'group');
  await assert.rejects(sending.receipt({ id: 'first', confirmed: 3, status: 'sent' }, other.adapterId), /归属其他适配器/);
  await sending.receipt({ id: 'first', confirmed: 3, status: 'sent' }, registration.adapterId);
  assert.equal((await sending.poll(registration))?.id, 'private');
  assert.equal((await sending.poll(other))?.id, 'group');
});

test('a job whose receipt says uncertain leaves the queue for good, so it is never handed out twice', async t => {
  // The adapter settles an uncertain reply from WeChat's own store before reporting it, exactly because of this.
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const file = join(root, 'outbox.sqlite');
  const sending = createWechatSending({ ctx, file, worldId: 'test' });
  cleanup.push(() => sending.stop());
  const db = new DatabaseSync(file);
  try {
    db.prepare("INSERT INTO jobs(id,sessionId,messageId,status,body) VALUES ('only','home','only','queued',?)")
      .run(JSON.stringify({ id: 'only', accountId: registration.accountId, chatId: 'owner', messages: words }));
  } finally { db.close(); }
  assert.equal((await sending.poll(registration))?.id, 'only');
  assert.equal((await sending.poll(registration))?.id, 'only', 'a claim is still handed back to its own adapter');
  await sending.receipt({ id: 'only', confirmed: 1, status: 'uncertain' }, registration.adapterId);
  assert.equal(await sending.poll(registration), undefined, 'an uncertain job is never offered again');
  assert.equal(await sending.poll({ ...registration, adapterId: '3'.repeat(32) }), undefined, 'nor to another adapter');
});

test('a cancellation awaiting an archive retry cannot be claimed by another adapter', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('嗯'));
  const file = join(root, 'outbox.sqlite');
  const receipts: string[] = [];
  const sending = createWechatSending({ ctx, file, worldId: 'test', async receipt({ id, status }) {
    receipts.push(`${id}:${status}`);
    if (receipts.length === 1) throw new Error('archive temporarily unavailable');
  } });
  cleanup.push(() => sending.stop());
  const db = new DatabaseSync(file);
  try {
    const enqueue = db.prepare("INSERT INTO jobs(id,sessionId,messageId,status,body) VALUES (?,'home',?,'queued',?)");
    for (const [id, chatId] of [['removed', 'owner'], ['next', 'family@chatroom']]) {
      enqueue.run(id!, id!, JSON.stringify({ id, accountId: registration.accountId, chatId, messages: words }));
    }
  } finally { db.close(); }
  await assert.rejects(sending.poll({ ...registration, chats: [chats[1]!] }), /archive temporarily unavailable/);
  assert.equal((await sending.poll({ ...registration, adapterId: '2'.repeat(32) }))?.id, 'next');
  assert.deepEqual(receipts, ['removed:failed', 'removed:failed']);
});

test('a tool continuation removes WeChat schemas and execution after leaving the workspace without new inbox input', async t => {
  let inside = true;
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    requests.push(request);
    return requests.length === 1 ? call('leave_workspace', {}) : requests.length === 2 ? call('wechat_chats', {}) : textResponse('已经移出');
  });
  cleanup.push(ctx.tools.register(defineTool({ name: 'leave_workspace', description: '切换工作区', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => { inside = false; return '已移出'; } })));
  const agent = (await ctx.agents.create({ sessionId: SessionId('moving'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const module = createWechatModule({ ctx, file: join(root, 'wechat.json'), inWorld: candidate => inside && candidate === agent.session, home: async () => agent, origin: () => 'http://127.0.0.1:1', allowedHosts: [] });
  module.start(); cleanup.push(() => module.stop());
  let inboxInsertions = 0;
  cleanup.push(ctx.on('agent/inbox/inserted', ({ agent: candidate }) => { if (candidate === agent) inboxInsertions++; }));
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '切换后继续工具回合' }] }));
  await agent.whenIdle();
  assert.equal(requests.length, 3);
  assert.equal(inboxInsertions, 1, 'no new inbox event can trigger the scope synchronization');
  assert.ok(requests[0].tools?.some(tool => tool.name === 'wechat_send'));
  assert.deepEqual(requests[1].tools?.filter(tool => tool.name.startsWith('wechat_')), []);
  assert.ok(requests[1].tools?.some(tool => tool.name === 'leave_workspace'), 'the native host tool stays available');
  const result = agent.session.snapshotEvents().find(event => event.type === 'tool/result' && event.data.step === 2);
  assert.equal(result?.type === 'tool/result' && result.data.message.isError, true);
  assert.equal(result?.type === 'tool/result' && result.data.error?.code, 'UNKNOWN_TOOL');
  assert.equal(agent.ctx.tools.get('wechat_send', agent), undefined);
});

test('a model request already in flight cannot send WeChat messages after its agent leaves the workspace', async t => {
  let inside = true;
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    requests.push(request);
    if (requests.length === 1) { inside = false; return call('wechat_send', { chatId: 'owner', messages: words }); }
    return textResponse('这条没有发出');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('inflight'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const file = join(root, 'wechat.json');
  const module = createWechatModule({ ctx, file, inWorld: candidate => inside && candidate === agent.session, home: async () => agent, origin: () => 'http://127.0.0.1:1', allowedHosts: [] });
  module.start(); cleanup.push(() => module.stop());
  const server = createServer((req, res) => { void module.route.handler(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const { token, path } = JSON.parse(await readFile(file, 'utf8'));
  const poll = () => fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-world-token': token }, body: JSON.stringify({ outbox: registration }) });
  assert.equal((await poll()).status, 200);
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '在途期间移出工作区' }] }));
  await agent.whenIdle();
  assert.ok(requests[0].tools?.some(tool => tool.name === 'wechat_send'), 'the request captured the tool before membership changed');
  const result = agent.session.snapshotEvents().find(event => event.type === 'tool/result');
  assert.equal(result?.type === 'tool/result' && result.data.message.isError, true);
  assert.equal(module.status().pending, 0);
  assert.equal((await (await poll()).json()).job, undefined);
  assert.equal(agent.session.deriveMessages().some(message => message.source.kind === 'dsh-world-channel-outgoing'), false);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].tools ?? [], []);
});

test('a desktop turn can send to either bound chat through persistent tools and one durable queue', async t => {
  let calls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, () => {
    const step = calls++;
    if (step === 0) return call('wechat_send', { chatId: 'family@chatroom', messages: words });
    if (step === 2) return call('wechat_send', { chatId: 'owner', messages: [{ type: 'text', text: '吃了吗' }] });
    if (step === 4) return call('wechat_send', { chatId: 'owner', messages: [{ type: 'text', text: '知道了' }] });
    return textResponse('这段留在家里');
  });
  const store = createArchiveStore({ root, worldId: 'test', agentPreset: 'test', timeZone: 'UTC' }); cleanup.push(() => store.close());
  const world = createWorldRuntime(ctx, { worldId: 'test', agentPreset: 'test', timeZone: 'UTC' }, store);
  await world.start(); cleanup.push(() => world.stop());
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'test' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const file = join(root, 'wechat.json');
  await createStickerLibrary(join(root, 'stickers')).add(Buffer.concat([Buffer.from('GIF89a'), Buffer.from('hello sticker....')]), { id: 'st_hello', tags: ['你好'] });
  const queued: [string, string][] = [];
  const module = createWechatModule({ ctx, file, worldId: 'test', inWorld: candidate => candidate.id === agent.id, home: async () => agent, origin: () => 'http://127.0.0.1:1', allowedHosts: [], ...createWechatRecorder(store, 'test'),
    queuedMessage(_id, chatId, text) { queued.push([chatId, text]); } });
  module.start(); cleanup.push(() => module.stop());
  const send = agent.ctx.tools.get('wechat_send', agent);
  assert.ok(send, 'sending is available before any WeChat inbound message');
  assert.equal(send.description, 'Send WeChat messages. Use the chatId from an inbound message header, or call wechat_chats first to find a group. Text, images, and stickers can be queued in one batch; delivery failures are reported separately.');
  assert.ok(agent.ctx.tools.get('wechat_chats', agent));
  assert.equal(agent.ctx.tools.get('wechat_delivery', agent), undefined);
  assert.ok(agent.ctx.tools.get('wechat_history', agent));
  const server = createServer((req, res) => { void module.route.handler(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const { token, path } = JSON.parse(await readFile(file, 'utf8'));
  const post = (body: unknown) => fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-world-token': token }, body: JSON.stringify(body) });
  assert.equal(module.status().lastContactAt, null);
  const first = await (await post({ outbox: registration })).json();
  assert.deepEqual(first.settings, { contextMessages: 5, bufferSeconds: 3 }, 'the adapter learns the defaults on its first poll');
  assert.equal(module.status().accountId, 'wxid_bot');
  assert.equal(module.status().account, 'online', 'a successful poll means the account is logged in');
  assert.equal((await post({ status: { wechat: 'offline' } })).status, 200);
  assert.equal(module.status().account, 'offline');
  assert.equal((await post({ status: { wechat: 'maybe' } })).status, 400);
  assert.equal(module.status().pending, 0);
  assert.ok(module.status().lastContactAt);
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '去跟家人打招呼' }] }));
  await agent.whenIdle(); await ctx.sessions.flush(agent.session); await world.flush();
  const sent = agent.session.snapshotEvents().find(event => event.type === 'tool/result');
  assert.ok(sent?.type === 'tool/result');
  const response = JSON.parse(sent.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''));
  assert.equal(response.status, 'queued');
  assert.equal(module.status().account, 'offline');
  const outbox = new DatabaseSync(join(root, 'wechat-outbox.sqlite'), { readOnly: true });
  try {
    const row = outbox.prepare('SELECT status FROM jobs WHERE id=? LIMIT 1').get(response.id);
    assert.ok(row?.status === 'staged' || row?.status === 'queued');
  } finally { outbox.close(); }
  assert.match(response.note, /微信离线.*重连/);
  const result = await (await post({ outbox: registration })).json();
  assert.equal(module.status().account, 'online');
  assert.equal(result.job.id, response.id);
  assert.equal(module.status().pending, 1, 'a claimed job still counts as waiting');
  assert.equal(result.job.chatId, 'family@chatroom');
  assert.equal(result.job.accountId, 'wxid_bot');
  assert.deepEqual(result.job.messages, words);
  assert.deepEqual((await (await post({ outbox: registration })).json()).job, result.job, 'an unacknowledged claim is returned with the same ID');
  const other = { ...registration, adapterId: '2'.repeat(32), chats: [chats[0]!] };
  assert.equal((await (await post({ outbox: other })).json()).job, undefined, 'a separate adapter cannot take or discard the existing claim');
  assert.equal((await post({ receipt: { adapterId: other.adapterId, id: result.job.id, confirmed: 3, status: 'sent' } })).status, 503);
  assert.ok(agent.ctx.tools.get('wechat_send', agent), 'the tool survives the end of the turn');
  const record = (await store.readPage({ limit: 10 })).records.find(item => item.recordId === result.job.id);
  assert.ok(record);
  assert.match(record.content, /想跟你说句话[\s\S]*st_hello[\s\S]*晚安/);
  assert.doesNotMatch(record.content, /arguments|tool-call/);
  assert.equal(record.speakerId, 'wechat:wxid_bot');
  assert.equal((await post({ receipt: { adapterId: registration.adapterId, id: result.job.id, confirmed: 3, status: 'sent' } })).status, 200);
  assert.equal((await (await post({ outbox: registration })).json()).job, undefined);
  const confirmed = (await store.readPage({ limit: 10 })).records.find(item => item.recordId === result.job.id)!;
  assert.equal(confirmed.delivery?.status, 'sent');
  assert.equal(deliveryOf(confirmed)?.status, 'sent');
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '问问阿明' }] }));
  await agent.whenIdle();
  const privateSend = agent.session.snapshotEvents().findLast(event => event.type === 'tool/result');
  assert.ok(privateSend?.type === 'tool/result');
  const privateResult = JSON.parse(privateSend.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''));
  assert.deepEqual(queued, [['owner', '吃了吗']]);
  const identity = { channel: 'wechat', accountId: 'wxid_bot', conversationId: 'owner', speakerId: 'wechat:owner', conversationType: 'private' as const };
  agent.followup(createUserMessage({ source: { kind: 'user', identity }, content: [{ type: 'text', text: '我刚吃完' }] }));
  await agent.whenIdle();
  const reply = agent.session.snapshotEvents().findLast(event => event.type === 'tool/result');
  assert.ok(reply?.type === 'tool/result');
  const replyResult = JSON.parse(reply.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''));
  assert.equal(replyResult.status, 'queued');
  assert.deepEqual(queued, [['owner', '吃了吗']], 'a reply in the same chat does not start pending outreach');
  assert.equal((await post({ outbox: { ...registration, accountId: 'other_bot' } })).status, 400);
});

test('a desktop turn reads an unmentioned group and sends to that chatId', async t => {
  let step = 0;
  let historyOccurredAt: string | undefined;
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => {
    requests.push(request);
    const result = () => JSON.parse(request.messages.filter(message => message.role === 'tool').at(-1)!.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''));
    if (step++ === 0) return call('wechat_history', { chatId: 'family@chatroom', limit: 3 });
    if (step === 2) {
      assert.equal(result().messages[0].text, '今晚吃面');
      historyOccurredAt = result().messages[0].occurredAt;
      return call('wechat_send', { chatId: result().chatId, messages: [{ type: 'text', text: '我也想吃面' }] });
    }
    assert.equal(result().status, 'queued');
    return textResponse('看过群聊，也安排好发言了');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('reader'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const file = join(root, 'wechat.json');
  await createStickerLibrary(join(root, 'stickers')).add(Buffer.concat([Buffer.from('GIF89a'), Buffer.from('hello sticker....')]), { id: 'st_hello', tags: ['你好'] });
  const module = createWechatModule({ ctx, file, worldId: 'test', timeZone: 'Asia/Shanghai', inWorld: candidate => candidate.id === agent.id, home: async () => { assert.fail('history must not start an inbound home request'); }, origin: () => 'http://127.0.0.1:1', allowedHosts: [] });
  module.start(); cleanup.push(() => module.stop());
  const server = createServer((req, res) => { void module.route.handler(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const { token, path } = JSON.parse(await readFile(file, 'utf8'));
  const post = async (body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-world-token': token }, body: JSON.stringify(body) });
    assert.equal(response.status, 200); return response.json();
  };
  await post({ outbox: registration });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '看看群里聊什么，想说就说' }] }));
  let finished = false, read = false, sent = false;
  const idle = agent.whenIdle().then(() => { finished = true; });
  for (let i = 0; i < 400 && (!finished || !sent); i++) {
    const work = await post({ outbox: registration });
    if (work.read) {
      read = true;
      assert.equal(work.read.chatId, 'family@chatroom');
      await post({ readResult: { id: work.read.id, accountId: registration.accountId, chatId: work.read.chatId,
        messages: [{ id: 'm.db:12', occurredAt: '2026-10-27T10:00:00Z', text: '今晚吃面', identity: { channel: 'wechat', accountId: registration.accountId, speakerId: 'wechat:dad', conversationType: 'group', conversationId: work.read.chatId } }] } });
    }
    if (work.job) {
      assert.equal(work.job.chatId, 'family@chatroom'); assert.equal(work.job.messages[0].text, '我也想吃面'); sent = true;
      await post({ receipt: { adapterId: registration.adapterId, id: work.job.id, confirmed: 1, status: 'sent' } });
    }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(finished && read && sent); await idle;
  assert.equal(requests.length, 3); assert.equal(errors.length, 0, errors.map(value => String((value as { error?: unknown }).error)).join('\n'));
  assert.equal(historyOccurredAt, '2026-10-27T18:00:00+08:00');
  assert.equal(module.status().pending, 0);
});

test('restarting memory keeps retained WeChat words once and recalls the full words in another session', async t => {
  const marker = '这句微信正文只出现一次';
  const requests: GenerateOptions[] = [];
  let calls = 0;
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => {
    requests.push(request);
    return calls++ === 0 ? call('wechat_send', { chatId: 'owner', messages: [{ type: 'text', text: marker }] }) : textResponse('留在家里的话');
  });
  const config = { worldId: 'test', agentPreset: 'test', timeZone: 'UTC' };
  const store = createArchiveStore({ ...config, root }); cleanup.push(() => store.close());
  let world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop());
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'test' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const sending = createWechatSending({ ctx, file: join(root, 'outbox.sqlite'), worldId: 'test', ...createWechatRecorder(store, 'test') });
  cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  await sending.poll(registration);
  const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  agent.followup(user('安排一条微信消息')); await agent.whenIdle(); await world.flush();
  const job = await sending.poll(registration); assert.ok(job);
  await world.stop();
  await sending.receipt({ id: job.id, confirmed: 1, status: 'sent' }, registration.adapterId);
  world = createWorldRuntime(ctx, config, store); await world.start();
  agent.followup(user('重载后的下一轮')); await agent.whenIdle(); await world.flush();
  const messages = requests.at(-1)!.messages;
  // The words she sent stay once in the request: in her wechat_send call, not again in its queue note or the recalled memory.
  const content = messages.map(message => JSON.stringify(message.content)).join('\n');
  const recalled = messages.filter(message => message.source?.kind === 'dsh-world-history').flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text)).join('\n');
  assert.equal(content.split(marker).length - 1, 1, 'retained outgoing content must not be repeated in recalled memory');
  assert.doesNotMatch(recalled, new RegExp(marker));
  assert.match(recalled, /"sent":"已发"/);
  const other = (await ctx.agents.create({ sessionId: SessionId('other'), meta: { agentPreset: 'test' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  other.followup(user('在另一个会话继续')); await other.whenIdle();
  const otherMemory = requests.at(-1)!.messages.filter(message => message.source?.kind === 'dsh-world-history').flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text)).join('\n');
  assert.match(otherMemory, new RegExp(marker));
  assert.match(otherMemory, /"sent":"已发"/);
  assert.deepEqual(errors, []);
});

test('a batch whose result is unknown is told once to the session that sent it, and a sent one says nothing', async t => {
  const requests: GenerateOptions[] = [];
  let calls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    requests.push(request);
    const step = calls++;
    return step === 0 ? call('wechat_send', { chatId: 'owner', messages: [{ type: 'text', text: '第一批' }] }) : step === 2 ? call('wechat_send', { chatId: 'owner', messages: [{ type: 'text', text: '第二批' }, { type: 'text', text: '第二批续' }] }) : textResponse('好');
  });
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const sending = createWechatSending({ ctx, file: join(root, 'outbox.sqlite'), worldId: 'test' });
  cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  await sending.poll(registration);
  const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const notices = () => requests.at(-1)!.messages.filter(message => message.source?.kind === 'dsh-world-wechat-delivery').map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''));
  agent.followup(user('发第一批')); await agent.whenIdle();
  const first = await sending.poll(registration); assert.ok(first);
  await sending.receipt({ id: first.id, confirmed: 1, status: 'sent' }, registration.adapterId);
  agent.followup(user('发第二批')); await agent.whenIdle();
  assert.deepEqual(notices(), [], 'a batch that went out is not reported');
  const second = await sending.poll(registration); assert.ok(second);
  await sending.receipt({ id: second.id, confirmed: 1, status: 'uncertain' }, registration.adapterId);
  await sending.receipt({ id: second.id, confirmed: 1, status: 'uncertain' }, registration.adapterId);
  agent.followup(user('下一轮')); await agent.whenIdle();
  assert.deepEqual(notices(), ['【微信结果不明】发往微信「伙伴」的 2 条（开头是「第二批」）：前 1 条已发，第 2 条不知道发没发出，后面的没发。不要自动重发，先弄清对方收到了什么。']);
});

test('an unconfigured target is rejected without queuing or archiving words as sent', async t => {
  let calls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, () => calls++ === 0 ? call('wechat_send', { chatId: 'stranger', messages: words }) : textResponse('没有发出'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const sending = createWechatSending({ ctx, file: join(root, 'outbox.sqlite'), worldId: 'test' }); cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  await sending.poll(registration);
  assert.ok(agent.ctx.tools.get('wechat_send', agent));
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '主动说话' }] })); await agent.whenIdle();
  const failed = agent.session.snapshotEvents().find(event => event.type === 'tool/result');
  assert.equal(failed?.type === 'tool/result' && failed.data.message.isError, true);
  assert.ok(!agent.session.deriveMessages().some(message => message.source.kind === 'dsh-world-channel-outgoing'));
  assert.equal(await sending.poll(registration), undefined);
});

for (const receiptWins of [false, true]) test(`removed targets unblock valid work ${receiptWins ? 'when a late receipt wins' : 'without a receipt'}`, async t => {
  const requests: GenerateOptions[] = [];
  const jobs = [
    { chatId: 'owner', text: '已领取的回复' },
    { chatId: 'owner', text: '还未领取的回复' },
    { chatId: 'family@chatroom', text: '保留的回复' },
  ];
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    requests.push(request);
    const job = (requests.length % 2) === 1 && jobs.shift();
    return job ? call('wechat_send', { chatId: job.chatId, messages: [{ type: 'text', text: job.text }] }) : textResponse('好');
  });
  const store = createArchiveStore({ root, worldId: 'test', agentPreset: 'test', timeZone: 'UTC' }); cleanup.push(() => store.close());
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const recorder = createWechatRecorder(store, 'test');
  let finishing = receiptWins;
  const sending: ReturnType<typeof createWechatSending> = createWechatSending({
    ctx, file: join(root, 'outbox.sqlite'), worldId: 'test', ...recorder,
    async receipt(receipt) {
      if (finishing && receipt.status === 'uncertain') {
        finishing = false;
        await sending.receipt({ id: receipt.id, confirmed: 1, status: 'sent' }, registration.adapterId);
      }
      await recorder.receipt(receipt);
    },
  });
  cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  const ask = async () => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '下一轮' }] }));
    await agent.whenIdle();
  };
  await sending.poll(registration);
  await ask();
  const first = await sending.poll(registration); assert.ok(first);
  await ask();
  await ask();
  const remaining = { ...registration, chats: [chats[1]!] };
  const valid = await sending.poll(remaining);
  assert.equal(valid?.chatId, 'family@chatroom');
  assert.equal(sending.status().pending, 1);
  assert.equal(sending.status().uncertain, receiptWins ? 0 : 1);
  const { records } = await store.readPage({ limit: 10 });
  assert.equal(deliveryOf(records.find(row => row.recordId === first.id)!)?.status, receiptWins ? 'sent' : 'uncertain');
  const waiting = records.find(row => row.content.includes('还未领取的回复'));
  assert.equal(deliveryOf(waiting!)?.status, 'failed');
  assert.deepEqual(await sending.poll(remaining), valid);
  await ask();
  const notices = requests.at(-1)!.messages.filter(message => message.source?.kind === 'dsh-world-wechat-delivery');
  assert.equal(notices.length, receiptWins ? 1 : 2);
  if (!receiptWins) assert.match(JSON.stringify(notices), /微信结果不明.*已领取的回复/);
  assert.match(JSON.stringify(notices), /微信没发出.*还未领取的回复/);
  assert.ok(notices.every(message => message.source?.kind === 'dsh-world-wechat-delivery' && message.source.worldId === 'test'));
  await sending.receipt({ id: first.id, confirmed: 1, status: 'sent' }, registration.adapterId);
  const confirmed = (await store.readPage({ limit: 10 })).records.find(row => row.recordId === first.id);
  assert.equal(deliveryOf(confirmed!)?.status, 'sent', 'a late receipt can still confirm delivery');
});

test('a sticker the library does not have is refused when queued, not discovered later as a failed send', async t => {
  let calls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, () => calls++ === 0 ? call('wechat_send', { chatId: 'family@chatroom', messages: words }) : textResponse('没有排队'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const sending = createWechatSending({ ctx, file: join(root, 'outbox.sqlite'), worldId: 'test', hasSticker: async id => id === 'st_known' }); cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  await sending.poll(registration);
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '发个表情' }] })); await agent.whenIdle();
  const failed = agent.session.snapshotEvents().find(event => event.type === 'tool/result');
  assert.equal(failed?.type === 'tool/result' && failed.data.message.isError, true);
  assert.match(JSON.stringify(failed), /表情库里没有 st_hello/);
  assert.equal(await sending.poll(registration), undefined, 'nothing was queued');
});

test('claimed sends survive a host restart and group-origin sends respect the home-only archive', async t => {
  let calls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, () => calls++ === 0 ? call('wechat_send', { chatId: 'owner', messages: words }) : textResponse('已安排'));
  const config = { root, worldId: 'test', agentPreset: 'test', timeZone: 'UTC', archiveScope: 'home' as const };
  const store = createArchiveStore(config); cleanup.push(() => store.close());
  const isHome = (id: string) => id === 'home';
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鲸鲸', partner: '伙伴' } }, isHome, archiveSession: isHome }); await world.start(); cleanup.push(() => world.stop());
  const agent = (await ctx.agents.create({ sessionId: SessionId('group'), meta: { agentPreset: 'test' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const file = join(root, 'outbox.sqlite');
  let sending = createWechatSending({ ctx, file, worldId: 'test', ...createWechatRecorder(store, 'test', isHome) });
  cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  await sending.poll(registration);
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '从群会话主动联系伙伴' }] }));
  await agent.whenIdle(); await world.flush();
  const claimed = await sending.poll(registration); assert.ok(claimed);
  assert.equal((await store.readPage({ limit: 10 })).records.length, 0);
  assert.match(JSON.stringify(agent.session.snapshotEvents()), /dsh-world-channel-outgoing/);
  await sending.stop();
  sending = createWechatSending({ ctx, file, worldId: 'test', ...createWechatRecorder(store, 'test', isHome) });
  assert.deepEqual(await sending.poll(registration), claimed);
  await sending.receipt({ id: claimed.id, confirmed: 3, status: 'sent' }, registration.adapterId);
  assert.equal(await sending.poll(registration), undefined);
  assert.equal(store.delivery(claimed.id)?.status, 'sent');
  assert.equal((await store.readPage({ limit: 10 })).records.length, 0);
  await world.stop();
  const expanded = createWorldRuntime(ctx, { ...config, archiveScope: 'workspace' }, store, { prompt: { names: { companion: '鲸鲸', partner: '伙伴' } }, isHome, archiveSession: () => true });
  await expanded.start(); cleanup.push(() => expanded.stop()); await expanded.flush();
  let recovered = (await store.readPage({ limit: 10 })).records.find(record => record.recordId === claimed.id);
  assert.equal(recovered?.delivery?.status, 'sent', 'scope expansion preserves the receipt already confirmed outside shared memory');
  await sending.receipt({ id: claimed.id, confirmed: 3, status: 'sent' }, registration.adapterId);
  recovered = (await store.readPage({ limit: 10 })).records.find(record => record.recordId === claimed.id);
  assert.equal(recovered?.delivery?.confirmed, 3);
});

test('a send never becomes deliverable when its originating session cannot be flushed', async t => {
  let calls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, () => calls++ === 0 ? call('wechat_send', { chatId: 'owner', messages: words }) : textResponse('留在家里'));
  const agent = (await ctx.agents.create({ sessionId: SessionId('home'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const sending = createWechatSending({ ctx, file: join(root, 'outbox.sqlite'), worldId: 'test' }); cleanup.push(() => sending.stop());
  for (const tool of sending.tools) cleanup.push(agent.ctx.tools.register(tool));
  await sending.poll(registration);
  const off = ctx.on('session/flush', async session => {
    if (session.id === agent.id && session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'dsh-world-channel-outgoing')) throw new Error('source disk failure');
  });
  try {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '试着发送' }] })); await agent.whenIdle();
    assert.equal(await sending.poll(registration), undefined);
  } finally { off(); }
});

test('wechat_chats rejects zero limit but preserves zero offset', async t => {
  let step = 0;
  async function* call(name: string, args: object): AsyncIterable<StreamChunk> {
    const id = ToolCallId(`${name}-${step}`);
    const block = { type: 'tool-call' as const, id, name, arguments: JSON.stringify(args) };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const { ctx, root, cleanup, errors } = await hostFixture(t, () => {
    const idx = step++;
    if (idx === 0) return call('wechat_chats', { limit: 0, offset: 0 });
    if (idx === 1) return call('wechat_chats', { limit: -1 });
    if (idx === 2) return call('wechat_chats', { offset: null });
    if (idx === 3) return call('wechat_chats', { offset: 0 });
    return textResponse('好');
  });
  const sending = createWechatSending({ ctx, file: join(root, 'outbox.sqlite'), worldId: 'test' });
  cleanup.push(() => sending.stop());
  await sending.poll(registration);
  const tool = sending.tools.find(item => item.name === 'wechat_chats')!;
  const exec = (args: object) => tool.execute(args as never, { signal: new AbortController().signal } as never) as Promise<string>;

  const base = JSON.parse(await exec({}));
  await assert.rejects(exec({ limit: 0, offset: 0 }), /省略 limit/);
  assert.deepEqual(JSON.parse(await exec({ offset: 0 })), base);
  const pageOne = JSON.parse(await exec({ limit: 1, offset: 0 }));
  assert.equal(pageOne.chats.length, 1);
  assert.equal(pageOne.hasMore, true);

  await assert.rejects(exec({ offset: null }), /must be an integer/);
  await assert.rejects(exec({ limit: -1 }), /limit/);
  await assert.rejects(exec({ limit: 101 }), /limit/);
  await assert.rejects(exec({ offset: -1 }), /offset/);

  cleanup.push(ctx.tools.register(tool));
  const agent = (await ctx.agents.create({ sessionId: SessionId('wechat-chats-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '看看微信聊天' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 4);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, true);
  assert.match(msgText(0), /省略 limit/);
  assert.equal(results[1]!.data.message.isError, true);
  assert.match(msgText(1), /limit/);
  assert.equal(results[2]!.data.message.isError, true);
  assert.match(msgText(2), /must be an integer/);
  assert.equal(results[3]!.data.message.isError, false);
  assert.deepEqual(JSON.parse(msgText(3)), base);
});

test('CfC WeChat queue can only release a current binding and settles only the authenticated, complete receipt', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'));
  const receipts: string[] = [];
  let current = true;
  const sending = createWechatSending({ ctx, file: join(root, 'cfc-outbox.sqlite'), worldId: 'test',
    cfcAllowed: () => current,
    cfcReceipt: (receipt, target) => receipts.push(`${receipt.id}:${target}:${receipt.status}`),
    receipt: async () => assert.fail('CfC receipt handled by unrelated message recorder'),
  });
  cleanup.push(() => sending.stop());
  assert.equal(await sending.poll(registration), undefined);
  const id = 'a'.repeat(64);
  const { signal } = new AbortController();
  assert.equal(sending.cfcSend(id, 'family@chatroom', 'home', 'not authorized', signal), 'failed');
  assert.equal(sending.cfcSend(id, 'owner', 'home', '正文', signal), 'unknown');
  assert.equal(sending.cfcSend(id, 'owner', 'home', '正文', signal), 'unknown', 'stable ID, no second row');
  assert.equal(sending.cfcProof(id, 'owner'), undefined);
  assert.deepEqual((await sending.poll(registration))?.messages, [{ type: 'text', text: '正文' }]);
  await assert.rejects(sending.receipt({ id, confirmed: 1, status: 'sent' }, '2'.repeat(32)), /归属其他适配器/);
  await assert.rejects(sending.receipt({ id, confirmed: 0, status: 'sent' }, registration.adapterId), /无效/);
  assert.deepEqual(receipts, []);
  await sending.receipt({ id, confirmed: 1, status: 'sent' }, registration.adapterId);
  assert.deepEqual(receipts, [`${id}:owner:sent`]);
  assert.equal(sending.cfcProof(id, 'owner'), 'sent');
  assert.equal(sending.cfcProof(id, 'family@chatroom'), undefined);
  const stale = 'b'.repeat(64);
  assert.equal(sending.cfcSend(stale, 'owner', 'home', '不能偷发', signal), 'unknown');
  current = false;
  assert.equal(await sending.poll(registration), undefined);
  assert.equal(sending.cfcProof(stale, 'owner'), 'failed');
  assert.deepEqual(receipts, [`${id}:owner:sent`, `${stale}:owner:failed`]);
});
