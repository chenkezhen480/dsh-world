import assert from 'node:assert/strict';
import test from 'node:test';
import { createUserMessage, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createWechatReading } from '../src/ecosystem/wechat/reading.ts';
import { speakerIdentity } from '../src/ecosystem/shared/identity.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

const identity = speakerIdentity({ channel: 'wechat', accountId: 'bot', speakerId: 'wechat:bot', conversationId: 'family@chatroom', conversationType: 'group', conversationName: '家人' });
const entry = { id: 'm.db:1', occurredAt: '2026-10-27T10:00:00Z', text: '今晚吃面', identity: { ...identity, speakerId: 'wechat:dad', speakerName: '爸爸' } };
function fixture(images?: (source: typeof identity, context: unknown[]) => Promise<unknown[]>, timeZone?: string) {
  let allowed = true;
  const deferred: { source: { kind: string; worldId?: string }; content: unknown[] }[] = [];
  const reading = createWechatReading({ worldId: 'fish', timeZone, target: (id: string) => { if (!allowed || id !== identity.conversationId) throw new Error('聊天不在配置中'); return identity; }, images: images as never });
  const controller = new AbortController();
  const tool = { signal: controller.signal, deferContext: (message: (typeof deferred)[number]) => { deferred.push(message); } } as never;
  const run = (args: object = {}) => reading.tool.execute({ chatId: identity.conversationId, ...args }, tool);
  const look = (args: object = {}) => reading.imageTool.execute({ chatId: identity.conversationId, messageId: 'm.db:9', ...args }, tool);
  return { reading, controller, run, look, deferred, revoke: () => { allowed = false; } };
}
const picture = { ...entry, id: 'm.db:9', text: '【群图片】', image: { file: 'a'.repeat(64) + '.png', quality: 'cached' as const } };

test('history reads a configured group without a mention and keeps the same chatId and stable cursor for sending', async t => {
  const { reading, run } = fixture(); t.after(reading.stop);
  const result = run({ limit: 2 });
  const job = reading.poll()!;
  assert.equal(job.chatId, identity.conversationId); assert.equal(job.accountId, 'bot'); assert.equal(job.limit, 2);
  assert.deepEqual(reading.poll(), job, 'read-only requests can safely be delivered again until answered');
  reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, messages: [entry], nextCursor: 'older-page' });
  const page = JSON.parse(await result as string);
  assert.equal(page.chatId, identity.conversationId); assert.equal(page.messages[0].identity.speakerId, 'wechat:dad');
  assert.match(page.note, /更早.*cursor/);
  const older = run({ cursor: page.nextCursor });
  const next = reading.poll()!; assert.equal(next.cursor, 'older-page');
  reading.accept({ id: next.id, accountId: 'bot', chatId: next.chatId, messages: [] });
  const last = JSON.parse(await older as string);
  assert.deepEqual(last.messages, []);
  assert.equal(last.note, undefined);
  assert.equal(reading.poll(), undefined);
});

test('history accepts zero/empty optional paging pads and rejects invalid pagination, private chats, another account and cross-group results', async t => {
  const { reading, run } = fixture(); t.after(reading.stop);
  for (const args of [{ limit: -1 }, { limit: 21 }, { chatId: 'private' }, { cursor: 'x'.repeat(1025) }]) await assert.rejects(run(args));
  await assert.rejects(run({ chatId: null as never }), /must be a string/);
  await assert.rejects(run({ cursor: 123 as never }), /must be a string/);
  for (const args of [{ limit: 0, cursor: '' }, { cursor: '   ' }]) {
    const req = run(args);
    const polled = reading.poll()!;
    assert.deepEqual([polled.limit, polled.cursor], [10, undefined]);
    reading.accept({ id: polled.id, accountId: 'bot', chatId: polled.chatId, messages: [] });
    JSON.parse(await req as string);
  }
  const result = run(); const job = reading.poll()!;
  assert.throws(() => reading.accept({ id: job.id, accountId: 'other', chatId: job.chatId, messages: [] }));
  assert.throws(() => reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, messages: [{ ...entry, identity: { ...entry.identity, conversationId: 'other@chatroom' } }] }));
  reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, error: '数据库快照不可读取' });
  await assert.rejects(result, /数据库快照不可读取/);
});

test('group reading tools direct callers who pass a group name to get the chatId from wechat_chats', async t => {
  const { reading, run, look } = fixture(async () => []); t.after(reading.stop);
  const args = { chatId: identity.conversationName };
  await assert.rejects(run(args), /chatId.*@chatroom.*wechat_chats/);
  await assert.rejects(look(args), /chatId.*@chatroom.*wechat_chats/);
  assert.equal(reading.poll(), undefined);
});

test('cancellation, stopping and a removed target release waiting reads; late results are harmless', async () => {
  const f = fixture();
  const pending = f.run(); const job = f.reading.poll()!;
  f.controller.abort(new Error('turn cancelled')); await assert.rejects(pending, /turn cancelled/);
  assert.equal(f.reading.poll(), undefined);
  f.reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, messages: [] });
  const g = fixture(); const removed = g.run(); g.revoke();
  assert.equal(g.reading.poll(), undefined); await assert.rejects(removed, /聊天不在配置中/);
  const stopped = f.reading.tool.execute({ chatId: identity.conversationId }, { signal: new AbortController().signal } as never);
  f.reading.stop(); await assert.rejects(stopped, /停止/); g.reading.stop();
});

test('an absent or old adapter times out instead of hanging the model turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { reading, run } = fixture(); t.after(reading.stop);
  const pending = run(); const failed = assert.rejects(pending, /超时/);
  t.mock.timers.tick(30_000); await failed;
  assert.equal(reading.poll(), undefined);
});

test('only consumed successful reads acknowledge clearing; duplicate deliveries keep the same result', async t => {
  const f = fixture(); t.after(f.reading.stop);
  const pending = f.run(); const job = f.reading.poll()!;
  const result = { id: job.id, accountId: 'bot', chatId: job.chatId, messages: [entry] };
  assert.equal(f.reading.accept(result), true); await pending;
  assert.equal(f.reading.accept(result), true, 'a lost HTTP acknowledgement may be retried');
  assert.equal(f.reading.accept({ ...result, messages: [] }), false);
  const g = fixture(); t.after(g.reading.stop);
  const cancelled = g.run(); const old = g.reading.poll()!;
  g.controller.abort(new Error('cancelled')); await assert.rejects(cancelled);
  assert.equal(g.reading.accept({ ...result, id: old.id }), false, 'a late ignored result must not clear unread');
});

test('wechat_image asks the adapter for one picture by the id history showed and hands it over as a context message', async t => {
  const seen: unknown[][] = [];
  const { reading, look, deferred } = fixture(async (_source, context) => { seen.push(context); return [{ type: 'text', text: '图片来源' }, { type: 'image', attachment: { attachmentId: 'x' } }]; }, 'Asia/Shanghai'); t.after(reading.stop);
  const result = look();
  const job = reading.poll()!;
  assert.equal(job.imageId, 'm.db:9'); assert.equal(job.limit, 1); assert.equal(job.chatId, identity.conversationId);
  reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, messages: [picture] });
  const text = await result as string;
  assert.match(text, /m.db:9/); assert.match(text, /下一条消息/);
  assert.match(text, /2026-10-27T18:00:00\+08:00/);
  assert.equal(seen.length, 1);
  assert.equal(deferred.length, 1);
  assert.equal(deferred[0].source.kind, 'dsh-world-channel-context');
  assert.equal(deferred[0].source.worldId, 'fish');
  assert.deepEqual(deferred[0].content.map(block => (block as { type: string }).type), ['text', 'image']);
});

test('wechat_image refuses what is not one picture of a configured group, and an answer that does not match', async t => {
  const { reading, look } = fixture(async () => []); t.after(reading.stop);
  for (const args of [{ messageId: '' }, { messageId: 'm.db' }, { messageId: 'm.db:x' }, { messageId: 'x'.repeat(100) + ':1' }, { chatId: 'private' }]) await assert.rejects(look(args));
  for (const answer of [[], [{ ...picture, image: undefined }], [{ ...picture, id: 'm.db:10' }], [picture, picture]]) {
    const result = look(); const job = reading.poll()!;
    assert.throws(() => reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, messages: answer }));
    reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, error: '放弃' });
    await assert.rejects(result, /放弃/);
  }
});

test('wechat_image reports a picture the adapter could not read instead of pretending it looked', async t => {
  const { reading, look, deferred } = fixture(async () => []); t.after(reading.stop);
  const result = look(); const job = reading.poll()!;
  reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, error: '图片未读取：图片尚未下载到这台电脑' });
  await assert.rejects(result, /尚未下载/);
  assert.equal(deferred.length, 0);
});

test('wechat_history normalizes limit: 0 and empty cursor through real DSH tool dispatch', async t => {
  const { reading } = fixture(); t.after(reading.stop);
  const polledArgs: Array<{ limit: number; cursor?: string }> = [];
  const timer = setInterval(() => {
    const job = reading.poll();
    if (job) {
      polledArgs.push({ limit: job.limit, ...(job.cursor === undefined ? {} : { cursor: job.cursor }) });
      reading.accept({ id: job.id, accountId: 'bot', chatId: job.chatId, messages: [entry] });
    }
  }, 5);
  t.after(() => clearInterval(timer));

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
    if (idx === 0) return call('wechat_history', { chatId: identity.conversationId, limit: 0, cursor: '' });
    if (idx === 1) return call('wechat_history', { chatId: identity.conversationId, limit: -1 });
    if (idx === 2) return call('wechat_history', { chatId: identity.conversationId, limit: null });
    return textResponse('好');
  });
  cleanup.push(ctx.tools.register(reading.tool));
  const agent = (await ctx.agents.create({ sessionId: SessionId('wechat-read-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '看看微信群' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  assert.deepEqual(polledArgs, [{ limit: 10 }]);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 3);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, false);
  assert.equal(JSON.parse(msgText(0)).messages.length, 1);
  assert.equal(results[1]!.data.message.isError, true);
  assert.match(msgText(1), /limit/);
  assert.equal(results[2]!.data.message.isError, true);
  assert.match(msgText(2), /must be an integer/);
});
