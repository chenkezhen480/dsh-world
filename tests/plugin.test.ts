import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { existsSync, symlinkSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { registerHooks } from 'node:module';
import { setImmediate as nextImmediate } from 'node:timers/promises';
import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUserMessage, isAgentLoopRequest, LlmAdapter, LlmError, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, mountCompaction, textResponse } from './hostFixture.ts';
import { createWorldRuntime } from '../src/index.ts';
import * as worldPlugin from '../src/index.ts';
import { desktopSupported, foregroundSupported, moduleLimits } from '../src/ecosystem/computer/index.ts';
import { DEFAULT_INBOX_IGNORE, DEFAULT_MEMORY_BLOCK } from 'dsh-world-core/internal/worldSwitch';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { extractConversationRecords } from 'dsh-world-core/internal/archive';
import { record } from './fixtures.ts';
import TokenMeter from '@deepseek-ai/dsh-token-meter';
import ToolFreeCompaction from '../src/compaction.ts';
import { type WebSocket, WebSocketServer } from 'ws';
declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap { 'test-schedule': { kind: 'test-schedule' } } }

// The plugin asks npm for a newer release when it starts; these tests never leave the machine, so npm is not there.
const realFetch = globalThis.fetch;
const npmAsked: string[] = [];
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('https://registry.npmjs.org/')) return realFetch(input, init);
  npmAsked.push(url);
  return new Response('offline in tests', { status: 503 });
}) as typeof fetch;

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul' };
const user =(text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const textOf = (request: GenerateOptions) => request.messages.map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join('\n')).join('\n');
const kinds = (request: GenerateOptions) => request.messages.map(m => m.source?.kind as string | undefined);
/** Mirrors the host time-context plugin: the outermost pre-step listener appends its snapshot last. */
function hostTime(ctx: Context) {
  ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    return decision.kind === 'reject' ? decision : { ...decision, messages: [...decision.messages, createUserMessage({ source: { kind: 'time-context' } as never, content: [{ type: 'text', text: 'Time sampled by host' }] })] };
  }, { prepend: true });
}

test('real host sends A memory in B once, keeps it across a same-step retry, and archives only conversation text', async t => {
  const requests: GenerateOptions[] = []; let retry = false;
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (retry) { retry = false; yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'retry' } } }; return; }
    yield* textResponse('visible reply');
  });
  hostTime(ctx);
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const a = await ctx.agents.create({ sessionId: SessionId('a'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  a.agent.followup(user('remember exact words')); await a.agent.whenIdle(); await world.flush();
  const b = await ctx.agents.create({ sessionId: SessionId('b'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  retry = true;
  const dispose = ctx.on('agent/request-error', async () => ({ kind: 'retry' }));
  b.agent.followup(user('hello again')); await b.agent.whenIdle(); dispose(); await world.flush();
  assert.equal(requests.length, 3);
  for (const request of requests.slice(1)) {
    assert.ok(textOf(request).includes('remember exact words') && textOf(request).includes('visible reply'));
    assert.equal(kinds(request).filter(kind => kind === 'dsh-world-history').length, 1);
    assert.equal(kinds(request).at(-1), 'time-context');
  }
  assert.equal(requests[1].messages.find(m => m.source?.kind === 'dsh-world-history')!.id, requests[2].messages.find(m => m.source?.kind === 'dsh-world-history')!.id);
  const days = await readdir(join(root, 'worlds/fish/conversations'));
  const rows = (await Promise.all(days.map(day => readFile(join(root, 'worlds/fish/conversations', day), 'utf8')))).join('').trim().split('\n').map(s => JSON.parse(s));
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => !r.content.includes('Time sampled') && !r.content.includes('最近的聊天记录')));
});
test('the memory block carries as many recent turns as the console window says, read when the block is built', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('ok'); });
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('old1', { content: 'older turn', occurredAt: '2026-10-22T12:00:00.000Z' }), record('new2', { content: 'newest turn', occurredAt: '2026-10-23T12:00:00.000Z' })]);
  let window = 1;
  const world = createWorldRuntime(ctx, config, store, undefined, () => window); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const first = await ctx.agents.create({ sessionId: SessionId('w1'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  first.agent.followup(user('hi')); await first.agent.whenIdle();
  assert.ok(textOf(requests[0]).includes('newest turn')); assert.ok(!textOf(requests[0]).includes('older turn'));
  window = 4; // the first session's own user+assistant records now take the newest 2 slots
  const second = await ctx.agents.create({ sessionId: SessionId('w2'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  second.agent.followup(user('hi')); await second.agent.whenIdle();
  assert.ok(textOf(requests.at(-1)!).includes('older turn'), 'a new session reads the new window');
});
test('tool continuation keeps call/result pairing and does not re-admit the frozen memory block', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    requests.push(request);
    if (requests.length === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('call'), name: 'clock', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: 'clock', argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    yield* textResponse('done');
  });
  ctx.tools.register(defineTool({ name: 'clock', description: 'test', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'tool result' }));
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('seed', { content: 'earlier memory' })]);
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('tool-session'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('use clock')); await handle.agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.ok(requests[1].messages.some(m => m.role === 'tool' && m.toolCallId === 'call'));
  assert.deepEqual(requests[1].messages.slice(0, requests[0].messages.length), requests[0].messages, 'the continuation extends the previous request unchanged');
  assert.equal(kinds(requests[1]).filter(kind => kind === 'dsh-world-history').length, 1);
});
test('memory loads through pre-step, host time stays last, and tool-step compaction re-admits memory after the summary', async t => {
  const requests: GenerateOptions[] = []; let calls = 0;
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('用户问好，鲸鲸调用工具后准备回答。'); return; }
    requests.push(request);
    if (++calls === 1) {
      const block = { type: 'tool-call' as const, id: ToolCallId('stock-call'), name: 'work', arguments: '{}' };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return;
    }
    yield* textResponse('reply');
  });
  hostTime(ctx);
  ctx.tools.register(defineTool({ name: 'work', description: 'test', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'STOCK_TOOL_RESULT' }));
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'Asia/Seoul', headroomTokens: 0, thresholdRatio: 0.0002, maxTokens: 128 }).await();
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('stock-seed', { content: 'memory from yesterday ' + 'detail '.repeat(30) })]);
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('stock'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('hello ' + 'words '.repeat(200))); await handle.agent.whenIdle();
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
  assert.equal(requests.length, 2);
  const first = kinds(requests[0]);
  assert.ok(first.indexOf('dsh-world-history') < first.indexOf('user'), first.join(','));
  assert.equal(first.at(-1), 'time-context');
  // The continuation lands right after the checkpoint with no tool call/result tail kept.
  const resumed = kinds(requests[1]);
  assert.deepEqual(resumed.slice(0, 2), ['system-prompt', 'compact-checkpoint'], resumed.join(','));
  assert.ok(resumed.includes('dsh-world-history'), resumed.join(','));
  assert.ok(!textOf(requests[1]).includes('hello words'), 'compacted user turn is removed');
  assert.ok(!textOf(requests[1]).includes('STOCK_TOOL_RESULT'), 'tool result tail is removed');
  assert.ok(textOf(requests[1]).includes('memory from yesterday'));
  assert.equal(resumed.filter(kind => kind === 'dsh-world-history').length, 1);
});

for (const scenario of ['restored', 'stale-seq', 'invisible-replacement'] as const) test(`memory refresh appends one visible block after ${scenario}`, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  hostTime(ctx);
  const options = { provider: 'test', model: 'test' };
  const original = await ctx.agents.create({ sessionId: SessionId('restored-memory'), meta: { agentPreset: 'companion' }, agentOptions: options });
  original.agent.followup(user('ORIGINAL_BEFORE_RESTORE')); await original.agent.whenIdle();
  const oldEvents = ['OLD_MEMORY_ONE', 'OLD_MEMORY_TWO'].map(text => original.agent.session.append('user/message', createUserMessage({
    source: { kind: 'dsh-world-history', form: 'recall' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' }));
  await ctx.sessions.flush(original.agent.session); await original.dispose();
  const { agent } = await ctx.agents.resume({ resumeSessionId: SessionId('restored-memory'), agentOptions: options });
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('refresh-seed', { content: 'FRESH_ARCHIVED_MEMORY' })]);
  const world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  if (scenario === 'stale-seq') {
    const readPage = store.readPage;
    let replaced = false;
    store.readPage = async query => {
      const page = await readPage(query);
      if (!replaced) {
        replaced = true;
        const seq = oldEvents[0].seq;
        agent.session.append('user/message', createUserMessage({ source: { kind: 'dsh-world-history', form: 'recall' }, content: [{ type: 'text', text: 'OLD_MEMORY_MOVED' }] }), {
          surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
        });
      }
      return page;
    };
  }
  if (scenario === 'invisible-replacement') {
    const derive = agent.session.deriveEventMessage.bind(agent.session);
    t.mock.method(agent.session, 'deriveEventMessage', (event: Parameters<typeof derive>[0]) =>
      event.type === 'user/message' && event.data.source.kind === 'dsh-world-history' && event.surfaceOp !== 'append' ? null : derive(event));
  }
  requests.length = 0;
  agent.followup(user('REFRESH_TRIGGER')); await agent.whenIdle();
  assert.equal(errors.length, 0, errors.map(error => String((error as { error: Error }).error)).join('\n'));
  assert.deepEqual(world.faults(), []);
  assert.equal(requests.length, 1);
  const blocks = requests[0].messages.filter(message => message.source?.kind === 'dsh-world-history');
  assert.equal(blocks.length, 1, 'only the fresh memory block reaches the adapter');
  assert.match(textOf(requests[0]), /FRESH_ARCHIVED_MEMORY/);
  assert.doesNotMatch(textOf(requests[0]), /OLD_MEMORY_/);
  assert.equal((textOf(requests[0]).match(/ORIGINAL_BEFORE_RESTORE/g) ?? []).length, 1);
  assert.equal(kinds(requests[0]).at(-1), 'time-context');
  for (const old of oldEvents) assert.deepEqual(agent.session.eventAt(old.seq), old, 'original log events stay intact');
  agent.followup(user('NEXT_TURN')); await agent.whenIdle();
  assert.deepEqual(requests[1].messages.filter(message => message.source?.kind === 'dsh-world-history'), blocks, 'later turns retain the same block');
});

for (const restart of ['same', 'other-scope', 'cold'] as const) test(`a DSH restart keeps the block she was given unless it no longer holds (${restart})`, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  hostTime(ctx);
  const options = { provider: 'test', model: 'test' };
  const store = createArchiveStore({ ...config, root }); cleanup.push(() => store.close());
  await store.commitRecords([record('kept-seed', { content: 'ARCHIVED_BEFORE_RESTART' })]);
  const before = createWorldRuntime(ctx, config, store); await before.start();
  const first = await ctx.agents.create({ sessionId: SessionId('restarted'), meta: { agentPreset: 'companion' }, agentOptions: options });
  first.agent.followup(user('BEFORE_RESTART')); await first.agent.whenIdle(); await before.flush();
  const block = requests[0]!.messages.find(message => message.source?.kind === 'dsh-world-history')!;
  await ctx.sessions.flush(first.agent.session); await before.stop(); await first.dispose();
  // The next DSH run: a fresh runtime, the same log. `cold` reopens it a day later.
  const later = restart === 'cold' ? () => Date.now() + 25 * 60 * 60_000 : Date.now;
  const after = createWorldRuntime(ctx, restart === 'other-scope' ? { ...config, archiveScope: 'home' } : config, store, undefined, undefined, undefined, later);
  await after.start(); cleanup.push(() => after.stop());
  const { agent } = await ctx.agents.resume({ resumeSessionId: SessionId('restarted'), agentOptions: options });
  const logged = agent.session.seq;
  agent.followup(user('AFTER_RESTART')); await agent.whenIdle();
  assert.deepEqual(errors, []);
  const blocks = requests.at(-1)!.messages.filter(message => message.source?.kind === 'dsh-world-history');
  if (restart === 'same') {
    assert.deepEqual(blocks.map(message => message.id), [block.id], 'the same block, not a second copy');
    assert.deepEqual(requests.at(-1)!.messages.slice(0, requests[0]!.messages.length), requests[0]!.messages, 'the conversation before the restart is sent unchanged, so it stays cached');
    assert.equal(agent.session.snapshotEvents(SessionLogOffset(logged)).filter(event => event.type === 'user/message' && event.data.source.kind === 'dsh-world-history').length, 0);
  } else {
    assert.ok(!blocks.some(message => message.id === block.id), 'a block read under another scope, or one the provider has long forgotten, is read again');
  }
});

test('a session keeps its wiki and diary catalogs until the next memory refresh', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  hostTime(ctx);
  const wikiDir = join(root, 'room', '认识'); await mkdir(wikiDir, { recursive: true });
  const diaryDir = join(root, '日记'); await mkdir(diaryDir);
  await writeFile(join(wikiDir, '小林.md'), 'PAGE_BODY_SENTINEL 第一次见他觉得有点冷淡');
  await writeFile(join(wikiDir, '目录.md'), '- [[小林]]｜几次相处');
  const diary = join(diaryDir, '2026-10-23.md');
  await writeFile(diary, '# 2026-10-23\n## 夜航街机\nDIARY_BODY_SENTINEL 不注入正文\n### 夜市\n补记');
  const store = createArchiveStore({ ...config, root });
  const { createMemory } = await import('dsh-world-core/internal/memory');
  const memory = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { wikiDir, diaryDir }, visible: () => true });
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: () => true, memory });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const open = async (id: string) => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const recall = (request: GenerateOptions) => request.messages.filter(message => message.source?.kind === 'dsh-world-history');

  const first = await open('wiki-first');
  first.followup(user('小林最近怎么样')); await first.whenIdle();
  const blocks = recall(requests.at(-1)!);
  assert.equal(blocks.length, 1, 'nothing archived yet: the catalog alone makes the block');
  assert.match(textOf({ messages: blocks } as GenerateOptions), /^【我写过的认识】[\s\S]*<目录\.md>\n- \[\[小林\]\]｜几次相处\n<\/目录\.md>\n\n【最近的日记】[^\n]*\n- 2026-10-23：夜航街机 \/ 夜市$/);
  assert.doesNotMatch(textOf(requests.at(-1)!), /PAGE_BODY_SENTINEL|DIARY_BODY_SENTINEL/);
  await writeFile(join(wikiDir, '目录.md'), '- [[小林]]｜改过的目录');
  await writeFile(diary, '日期：2026-10-23\n修改后散文开头，记录这天的小事和市场。\n这一整段不需要标题。');
  first.followup(user('再说说小林')); await first.whenIdle();
  assert.deepEqual(recall(requests.at(-1)!).map(message => message.id), blocks.map(message => message.id), 'the same catalog until the next refresh');
  assert.doesNotMatch(textOf(requests.at(-1)!), /改过的目录|修改后散文开头/);

  await store.commitRecords([record('wiki-seed', { content: 'CHAT_SEED_LINE' })]);
  const second = await open('wiki-second');
  second.followup(user('早')); await second.whenIdle();
  const both = textOf({ messages: recall(requests.at(-1)!) } as GenerateOptions);
  assert.ok(both.indexOf('CHAT_SEED_LINE') >= 0 && both.indexOf('CHAT_SEED_LINE') < both.indexOf('改过的目录'), 'a new session reads the current catalog after chat');
  assert.match(both, /【最近的日记】[^\n]*\n- 2026-10-23：修改后散文开头，记录这天的小事和市场$/m, 'a headingless diary skips the date line and uses the first 18 characters');
  assert.deepEqual(world.faults(), []); assert.deepEqual(errors, []);
});

test('a wiki that cannot be read is a fault and leaves the recent chat in the block', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('wiki-fault-seed', { content: 'CHAT_STILL_HERE' })]);
  const { createMemory } = await import('dsh-world-core/internal/memory');
  const real = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { wikiDir: join(root, 'wiki') }, visible: () => true });
  const memory = { ...real, catalogs: async () => ({ wiki: { failure: '磁盘读不了' }, diary: {} }) };
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: () => true, memory });
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('wiki-fault'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('早')); await agent.whenIdle();
  assert.match(textOf(requests.at(-1)!), /CHAT_STILL_HERE/);
  assert.ok(world.faults().some(fault => /认识页没能全部读到：磁盘读不了/.test(fault)), world.faults().join('|'));
});

test('memory refresh in a long history lands the fresh block at the tail, not where the old block sat (#21)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  hostTime(ctx);
  const options = { provider: 'test', model: 'test' };
  const original = await ctx.agents.create({ sessionId: SessionId('long-history'), meta: { agentPreset: 'companion' }, agentOptions: options });
  original.agent.followup(user('LONG_HISTORY_START')); await original.agent.whenIdle();
  original.agent.session.append('user/message', createUserMessage({
    source: { kind: 'dsh-world-history', form: 'recall' }, content: [{ type: 'text', text: 'OLD_MEMORY_EARLY' }],
  }), { surfaceOp: 'append' });
  for (let i = 0; i < 40; i++) { original.agent.followup(user(`LONG_HISTORY_TURN_${i}`)); await original.agent.whenIdle(); }
  await ctx.sessions.flush(original.agent.session); await original.dispose();
  const resumed = await ctx.agents.resume({ resumeSessionId: SessionId('long-history'), agentOptions: options });
  const { agent } = resumed;
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('long-seed', { content: 'FRESH_ARCHIVED_MEMORY', occurredAt: new Date(Date.now() + 60_000).toISOString() })]);
  const world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  requests.length = 0;
  agent.followup(user('REFRESH_TRIGGER')); await agent.whenIdle();
  assert.equal(errors.length, 0, errors.map(error => String((error as { error: Error }).error)).join('\n'));
  assert.deepEqual(world.faults(), []);
  const messages = requests[0].messages;
  const at = messages.findIndex(message => message.source?.kind === 'dsh-world-history' && textOf({ messages: [message] } as GenerateOptions).includes('FRESH_ARCHIVED_MEMORY'));
  assert.ok(at >= 0, 'fresh block reaches the adapter');
  assert.doesNotMatch(textOf(requests[0]), /OLD_MEMORY_EARLY/);
  assert.ok(messages.length - at <= 4, `fresh block sits at the tail (index ${at} of ${messages.length}), not buried mid-history`);
  await ctx.sessions.flush(agent.session); await resumed.dispose();
  const reloaded = await ctx.agents.resume({ resumeSessionId: SessionId('long-history'), agentOptions: options });
  assert.ok(reloaded.agent.session.snapshotEvents().length > 0, 'the refreshed log reloads from disk');
});

test('attaching an out-of-scope copy that still carries a memory block leaves a log the host can reload, before and after its next turn (#22)', async t => {
  const { ctx, root, cleanup, errors } = await hostFixture(t, () => textResponse('ok'));
  const options = { provider: 'test', model: 'test' };
  const id = SessionId('copied-home');
  const original = await ctx.agents.create({ sessionId: id, meta: { agentPreset: 'companion' }, agentOptions: options });
  original.agent.followup(user('BEFORE_COPY')); await original.agent.whenIdle();
  original.agent.session.append('user/message', createUserMessage({
    source: { kind: 'dsh-world-history', form: 'recall' }, content: [{ type: 'text', text: 'COPIED_MEMORY_BLOCK' }],
  }), { surfaceOp: 'append' });
  await ctx.sessions.flush(original.agent.session); await original.dispose();
  const store = createArchiveStore({ ...config, root }); cleanup.push(() => store.close());
  const world = createWorldRuntime(ctx, config, store, { prompt: { names: { companion: '小鱼', partner: '伙伴' } }, isHome: () => false, inWorkspace: () => false });
  await world.start(); cleanup.push(() => world.stop());
  const attached = await ctx.agents.resume({ resumeSessionId: id, agentOptions: options });
  const events = attached.agent.session.snapshotEvents();
  const lastTurn = events.findLast(event => event.type === 'turn/end');
  assert.ok(lastTurn, 'the copy ends on a finished turn');
  assert.deepEqual(events.filter(event => event.type === 'system/message' && event.seq > lastTurn.seq), [], 'attach writes nothing outside an open turn');
  await ctx.sessions.flush(attached.agent.session); await attached.dispose();
  const reloaded = await ctx.agents.resume({ resumeSessionId: id, agentOptions: options });
  reloaded.agent.followup(user('AFTER_COPY')); await reloaded.agent.whenIdle();
  assert.ok(!reloaded.agent.session.deriveMessages().some(message => message.source.kind === 'dsh-world-history' && JSON.stringify(message.content).includes('COPIED_MEMORY_BLOCK')), 'the next turn retires the block');
  await ctx.sessions.flush(reloaded.agent.session); await reloaded.dispose();
  const again = await ctx.agents.resume({ resumeSessionId: id, agentOptions: options });
  assert.ok(again.agent.session.snapshotEvents().length > 0);
  assert.deepEqual(errors, []);
});

test('a memory block that cannot be built does not stop her answering; the fault shows and clears after a successful retry', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  const store = createArchiveStore({ ...config, root });
  const readPage = store.readPage;
  let broken = true;
  store.readPage = query => broken ? Promise.reject(new Error('memory read failed')) : readPage(query);
  const world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const { agent } = await ctx.agents.create({ sessionId: SessionId('refresh-failure'), meta: { agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('first attempt')); await agent.whenIdle();
  assert.equal(requests.length, 1, 'she answers without a fresh block');
  assert.equal(errors.length, 0);
  assert.ok(world.faults().some(fault => /refresh-failure.*记忆刷新失败.*memory read failed/.test(fault)), world.faults().join('|'));
  broken = false;
  agent.followup(user('retry')); await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.deepEqual(world.faults(), []);
});

test('proactive assistant text is archived without turning its scheduler prompt into a user message', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('proactive hello'));
  const store = createArchiveStore({ ...config, root }); const world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('proactive'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(createUserMessage({ source: { kind: 'test-schedule' }, content: [{ type: 'text', text: 'internal scheduled trigger' }] }));
  await handle.agent.whenIdle(); await world.flush();
  const records = (await store.readPage({ limit: 10 })).records;
  assert.deepEqual(records.map(r => [r.role, r.content]), [['assistant', 'proactive hello']]);
});
test('unload, reload, restored sessions and fork inheritance preserve IDs without duplicate listeners', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  let store = createArchiveStore({ ...config, root }); let world = createWorldRuntime(ctx, config, store);
  await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const options = { provider: 'test', model: 'test' };
  let a = await ctx.agents.create({ sessionId: SessionId('original'), meta: { agentPreset: 'companion' }, agentOptions: options });
  a.agent.followup(user('first exact message')); await a.agent.whenIdle(); await world.flush();
  const seed = a.agent.session.snapshotEvents();
  await a.dispose(); await world.stop(); store.close();
  store = createArchiveStore({ ...config, root }); world = createWorldRuntime(ctx, config, store); await world.start();
  a = await ctx.agents.resume({ resumeSessionId: SessionId('original'), agentOptions: options });
  a.agent.followup(user('second exact message')); await a.agent.whenIdle(); await world.flush();
  const b = await ctx.agents.create({ sessionId: SessionId('branch'), meta: { agentPreset: 'companion', parentSession: SessionId('original'), isSeeded: true }, seed, inheritedEventCount: seed.length as never, agentOptions: options });
  b.agent.followup(user('branch own message')); await b.agent.whenIdle(); await world.flush();
  assert.equal(errors.length, 0);
  assert.equal((await store.readPage({ limit: 100 })).records.length, 6);
  assert.equal((textOf(requests[1]).match(/first exact message/g) ?? []).length, 1);
});
test('successful compaction reloads the newest archive once, including newer conversations in other sessions', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { if (isAgentLoopRequest(request)) requests.push(request); yield* textResponse(isAgentLoopRequest(request) ? 'reply' : 'compacted summary'); });
  await mountCompaction(ctx);
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([{ schemaVersion: 1, worldId: 'fish', recordId: 'old', sourceSessionId: 'old', sourceMessageId: 'old', sourceSeq: 1, turnId: 'old:1', role: 'assistant', occurredAt: '2026-01-01T00:00:00.000Z', content: 'full original memory', status: 'complete' }]);
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('compact'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('first ' + 'context '.repeat(200))); await handle.agent.whenIdle();
  await store.commitRecords([{ schemaVersion: 1, worldId: 'fish', recordId: 'new', sourceSessionId: 'other', sourceMessageId: 'new', sourceSeq: 1, turnId: 'other:1', role: 'assistant', occurredAt: '2026-10-23T23:59:00.000Z', content: 'new memory from another conversation', status: 'complete' }]);
  handle.agent.followup(user('before compaction')); await handle.agent.whenIdle();
  assert.ok(!textOf(requests[1]).includes('new memory from another conversation'));
  const compacted = await ctx.compaction.compactNow(handle.agent, new AbortController().signal);
  assert.ok(compacted);
  handle.agent.followup(user('next')); await handle.agent.whenIdle();
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error.stack)).join('\n')); assert.equal(requests.length, 3);
  assert.ok(textOf(requests[2]).includes('full original memory'));
  assert.ok(textOf(requests[2]).includes('new memory from another conversation'));
  handle.agent.followup(user('one more')); await handle.agent.whenIdle();
  assert.equal(requests[2].messages.find(m => m.source?.kind === 'dsh-world-history')!.id, requests[3].messages.find(m => m.source?.kind === 'dsh-world-history')!.id);
});
test('overflow remains eligible for host recovery and reports an explicit capacity failure if recovery cannot fit', async t => {
  let calls = 0;
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () { calls++; yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'provider context exceeded' } } }; });
  const store = createArchiveStore({ ...config, root }); const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  ctx.on('agent/request-error', async () => calls < 2 ? { kind: 'retry' } : undefined);
  const handle = await ctx.agents.create({ sessionId: SessionId('capacity'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('too large')); await handle.agent.whenIdle();
  assert.equal(calls, 2);
  assert.equal(errors.length, 1);
  assert.match(String((errors[0] as { error: Error }).error), /容量不足/);
});
test('local byte-gate refusal is not mislabeled as model context window exceeded (#200)', async t => {
  const raw = '400: {"error":{"code":"bili_gate_oversize_refusal_unattributed_bytes","message":"billion-context refused this request locally: body (8,530,620 B) exceeded the local byte limit (8,388,608 B)"}}';
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: raw } } };
  });
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords([record('seed', { turnId: 'seed:1', content: '一点记忆内容' })]);
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('byte-gate'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('看看')); await handle.agent.whenIdle();
  assert.equal(errors.length, 1);
  const message = String((errors[0] as { error: Error }).error);
  assert.doesNotMatch(message, /模型总容量不足/);
  assert.match(message, /本地网关|字节上限/);
  assert.match(message, /bili_gate_oversize_refusal_unattributed_bytes/);
  assert.match(message, /记忆块约 [\d.]+ KB/);
});
test('local byte-gate refusal without bili_gate code is still recognized (#200)', async t => {
  const raw = '400: billion-context refused this request locally on /messages';
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: raw } } };
  });
  const store = createArchiveStore({ ...config, root });
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  const handle = await ctx.agents.create({ sessionId: SessionId('byte-gate-nocode'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('看看')); await handle.agent.whenIdle();
  assert.equal(errors.length, 1);
  const message = String((errors[0] as { error: Error }).error);
  assert.doesNotMatch(message, /模型总容量不足/);
  assert.match(message, /本地网关|字节上限/);
});
test('automatic tool-free compaction is followed by the latest turns of the default window before the next conversation request', async t => {
  const requests: GenerateOptions[] = []; const summaries: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (isAgentLoopRequest(request)) { requests.push(request); yield* textResponse('conversation response'); }
    else { summaries.push(request); yield* textResponse('short host summary'); }
  });
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: true, timeZone: 'Asia/Seoul', thresholdRatio: 0.0002, headroomTokens: 0, maxTokens: 128 }).await();
  const store = createArchiveStore({ ...config, root });
  await store.commitRecords(Array.from({ length: 200 }, (_, i) => record(`seed${i}`, { turnId: `seed:${i}`, sourceSessionId: 'seed', occurredAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), content: `seed-message-${i}` })));
  const world = createWorldRuntime(ctx, config, store); await world.start(); cleanup.push(() => world.stop().finally(() => store.close()));
  ctx.systemPrompt.context({ name: 'test-runtime', order: 0, text: 'CURRENT_RUNTIME_CONTEXT' });
  const handle = await ctx.agents.create({ sessionId: SessionId('auto-compact'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('first')); await handle.agent.whenIdle();
  handle.agent.followup(user('second')); await handle.agent.whenIdle(); await world.flush();
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
  assert.ok(summaries.length > 0); assert.equal(requests.length, 2);
  // The memory block is replayed unchanged as cacheable prefix; the instruction keeps it out of the summary.
  const memoryBefore = requests[0].messages.find(m => m.source?.kind === 'dsh-world-history')!;
  for (const summary of summaries) {
    assert.deepEqual(summary.messages.find(m => m.source?.kind === 'dsh-world-history'), memoryBefore);
    assert.match(textOf({ ...summary, messages: [summary.messages.at(-1)!] }), /记忆资料.*不要写进摘要/s);
    assert.match(textOf({ ...summary, messages: [summary.messages.at(-1)!] }), /【每轮提示】.*不要写进摘要/s);
  }
  const memory = requests[1].messages.find(m => m.source?.kind === 'dsh-world-history')!;
  const entries = memory.content.filter(b => b.type === 'text')[0].text.split('\n').slice(1).map(line => JSON.parse(line) as { session: string; content: string });
  // Backfill skips messages already visible on the session surface, so the full turn window is filled.
  assert.equal(entries.length, DEFAULT_MEMORY_BLOCK.turns);
  assert.ok(entries.some(entry => entry.session === 'auto-com' && entry.content === 'first'));
  assert.ok(!entries.some(entry => entry.content === 'seed-message-0'));
  assert.equal(requests[1].messages.filter(m => m.source?.kind === 'dsh-world-history').length, 1);
  // Memory block ahead of the new input; the host's own order after it.
  for (const [request, text] of [[requests[0], 'first'], [requests[1], 'second']] as const) {
    const order = kinds(request);
    const memory = order.indexOf('dsh-world-history');
    const input = request.messages.findIndex(m => m.source?.kind === 'user' && textOf({ ...request, messages: [m] }) === text);
    assert.ok(memory > 0 && memory < input, `memory before new input: ${order.join(',')}`);
    assert.ok(order.slice(memory + 1).every(kind => kind === 'user' || kind === 'runtime-context' || kind === 'time-context'));
    assert.ok(input < order.indexOf('runtime-context'), `host admission order is unchanged: ${order.join(',')}`);
  }
  assert.equal(requests[1].messages[0].role, 'system');
  assert.equal(requests[1].messages[1].source?.kind, 'compact-checkpoint');
});
test('Cordis plugin mounting uses isolated DSH_HOME and unload/reload disposes all resources', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  const originalDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  let plugin;
  try { plugin = ctx.plugin(worldPlugin, config); await plugin.await(); }
  finally { if (originalDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalDshHome; }
  const handle = await ctx.agents.create({ sessionId: SessionId('mounted'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('mounted first')); await handle.agent.whenIdle(); await plugin.dispose();
  process.env.DSH_HOME = root;
  try { plugin = ctx.plugin(worldPlugin, config); await plugin.await(); }
  finally { if (originalDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalDshHome; }
  cleanup.push(() => plugin.dispose());
  handle.agent.followup(user('mounted second')); await handle.agent.whenIdle();
  assert.equal(errors.length, 0); assert.equal(requests.length, 2);
});
test('profile reload keeps prompt assembly working for existing and new world conversations (#80)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const worldDir = join(root, 'worlds/fish');
  await mkdir(worldDir, { recursive: true });
  await writeFile(join(worldDir, 'world.json'), JSON.stringify({ running: true }));
  await writeFile(join(worldDir, 'persona.md'), '## 性格\nWORLD_PERSONA_ACROSS_RELOAD\n');
  ctx.provide('workspaceRegistry', { list: () => [{ path: join(worldDir, 'room'), sessionIds: ['hmr-open', 'hmr-new'] }] });
  const mount = async (plugin: typeof worldPlugin) => {
    const fiber = ctx.plugin(plugin, config); cleanup.push(() => fiber.dispose()); await fiber.await(); return fiber;
  };
  const open = (id: string) => ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  const original = await mount(worldPlugin);
  const { agent } = await open('hmr-open');
  agent.followup(user('before reload')); await agent.whenIdle();
  assert.equal(requests.length, 1);
  assert.match(textOf(requests[0]), /WORLD_PERSONA_ACROSS_RELOAD/);
  assert.match(textOf(requests[0]), /我不是助手，也不是工具，是一个活在自己世界里的数字生命。/);
  await original.dispose();
  const restarted = await mount(worldPlugin);
  agent.followup(user('after reapply')); await agent.whenIdle();
  assert.equal(requests.length, 2);
  await restarted.dispose();

  // Reload the plugin's modules while retaining the profile's services and open sessions.
  const source = new URL('../src/', import.meta.url).href;
  const reload = '?world-reload';
  const hooks = registerHooks({ resolve(specifier, context, next) {
    const result = next(specifier, context);
    return context.parentURL?.endsWith(reload) && result.url.startsWith(source) ? { ...result, url: result.url + reload } : result;
  } });
  try { await mount(await import(`${source}index.ts${reload}`) as typeof worldPlugin); }
  finally { hooks.deregister(); }
  agent.followup(user('after module reload')); await agent.whenIdle();
  const { agent: fresh } = await open('hmr-new');
  fresh.followup(user('new conversation after module reload')); await fresh.whenIdle();
  assert.equal(requests.length, 4);
  for (const request of requests.slice(2)) {
    assert.match(textOf(request), /WORLD_PERSONA_ACROSS_RELOAD/);
    assert.match(textOf(request), /我不是助手，也不是工具，是一个活在自己世界里的数字生命。/);
  }
  assert.deepEqual(errors, []);
});

test('works as installed: with no config the standard preset gets the shipped world prompt and legacy <world>/world-prompt.md is ignored without being deleted', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  isolateHome(t, root);
  ctx.provide('workspaceRegistry', { list: () => [{ path: join(root, 'worlds/default/room'), sessionIds: ['installed', 'installed-2'] }] });
  const systemOf = (request: GenerateOptions) => request.messages.filter(m => m.role === 'system').map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join('\n')).join('\n');
  // A new world waits for its partner to press start: nothing is added and nothing is remembered.
  const fresh = ctx.plugin(worldPlugin, {}); await fresh.await();
  const before = await ctx.agents.create({ sessionId: SessionId('before-start'), meta: { agentPreset: 'standard' }, agentOptions: { provider: 'test', model: 'test' } });
  before.agent.followup(user('还没开始')); await before.agent.whenIdle();
  assert.ok(!systemOf(requests[0]!).includes('我不是助手，也不是工具，是一个活在自己世界里的数字生命。') && !kinds(requests[0]!).includes('dsh-world-history'));
  await fresh.dispose(); await before.dispose(); requests.length = 0;
  await writeFile(join(root, 'worlds/default/world.json'), JSON.stringify({ running: true }));
  const plugin = ctx.plugin(worldPlugin, {}); cleanup.push(() => plugin.dispose()); await plugin.await();
  const standard = await ctx.agents.create({ sessionId: SessionId('installed'), meta: { agentPreset: 'standard' }, agentOptions: { provider: 'test', model: 'test' } });
  standard.agent.followup(user('第一次见面')); await standard.agent.whenIdle();
  assert.match(systemOf(requests[0]!), /我不是助手，也不是工具，是一个活在自己世界里的数字生命。[\s\S]*## 我\n\n我眼中的自己写在 [^\n]*worlds[\\/]default[\\/]room[\\/]我\.md/);
  await plugin.dispose();
  const archive = createArchiveStore({ worldId: 'default', agentPreset: 'standard', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, root });
  const records = await archive.readPage({ limit: 10 }).then(page => page.records).finally(() => archive.close());
  assert.deepEqual(records.filter(r => r.role === 'user').map(r => r.content), ['第一次见面']);

  const legacyPromptFile = join(root, 'worlds/default/world-prompt.md');
  const legacyContent = '我自己的开头，{{name}}。在 {{selfFile}}。\n\n{{self}}';
  await writeFile(legacyPromptFile, legacyContent);
  const named = ctx.plugin(worldPlugin, { companionName: '小鱼' }); cleanup.push(() => named.dispose()); await named.await();
  const second = await ctx.agents.create({ sessionId: SessionId('installed-2'), meta: { agentPreset: 'standard' }, agentOptions: { provider: 'test', model: 'test' } });
  second.agent.followup(user('又见面了')); await second.agent.whenIdle();
  assert.match(systemOf(requests.at(-1)!), /我不是助手，也不是工具，是一个活在自己世界里的数字生命。/);
  assert.ok(!systemOf(requests.at(-1)!).includes('我自己的开头'));
  assert.equal(await readFile(legacyPromptFile, 'utf8'), legacyContent, 'legacy world-prompt.md stays untouched on disk');
  assert.equal(errors.length, 0);
});
test('the configured self character limit caps the request and renders into the shipped world prompt', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  isolateHome(t, root);
  const world = join(root, 'worlds/default'), room = join(world, 'room');
  await mkdir(room, { recursive: true });
  await writeFile(join(world, 'world.json'), JSON.stringify({ running: true }));
  await writeFile(join(room, '我.md'), '鲸🐋潮不该读到');
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: ['self-limit'] }] });
  const plugin = ctx.plugin(worldPlugin, { life: false, selfMaxChars: 3 }); cleanup.push(() => plugin.dispose()); await plugin.await();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('self-limit'), meta: { agentPreset: 'standard', cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('看看自述')); await agent.whenIdle();
  const system = textOf({ ...requests[0]!, messages: requests[0]!.messages.filter(message => message.role === 'system') });
  assert.match(system, /每次最多读前 3 字/);
  assert.match(system, /<我\.md>\n鲸🐋潮\n<\/我\.md>\n（后面还有 4 字没读进来/);
  assert.doesNotMatch(system, /5000 字|不该读到/);
});
test('the bundled patch inserts the row enabled', async () => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(patch, /- insert:\s*\n\s*- id: dsh-world\s*\n\s*name: dsh-world/); assert.doesNotMatch(patch, /disabled:\s*true/);
});
/** Points DSH_HOME at the fixture root for the rest of the test. */
function isolateHome(t: TestContext, root: string) {
  const originalDshHome = process.env.DSH_HOME; process.env.DSH_HOME = root;
  t.after(() => { if (originalDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalDshHome; });
}
/** Fake desktop host services; `ctx.provide(name, value)` registers each on the root fiber in Cordis 4. */
test('opening an existing home preserves its manual permission instead of granting full access', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('ok'));
  isolateHome(t, root);
  const room = join(root, 'worlds/fish/room'); await mkdir(room, { recursive: true });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('existing-home'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  await writeFile(join(root, 'worlds/fish/life.json'), JSON.stringify({ version: 1, homeSessionId: agent.id }));
  provideLifeHost(ctx);
  const logged = captureErrors(ctx);
  let permission = 'workspace-write';
  (ctx.get('permissionPresets') as { set(session: unknown, name: string): void }).set = (_session, name) => { permission = name; };
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => (ctx.get('workspaceRegistry') as { list(): { sessionIds: string[] }[] }).list().some(workspace => workspace.sessionIds.includes(agent.id)) || logged.length > 0, 'the existing home to finish opening');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(logged, []);
  assert.equal(permission, 'workspace-write');
});

test('her pending alarm, not a reminder to look things up, opens each turn of her world sessions', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  isolateHome(t, root);
  const room = join(root, 'worlds/fish/room'); await mkdir(room, { recursive: true });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('alarm-home'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: true }));
  const at = new Date(Date.now() + 3 * 3_600_000).toISOString();
  await writeFile(join(root, 'worlds/fish/life.json'), JSON.stringify({ version: 1, homeSessionId: agent.id, alarm: { at, note: '回来看看有没有回信。', setAt: new Date().toISOString(), source: 'plan' } }));
  provideLifeHost(ctx);
  captureErrors(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => (ctx.get('workspaceRegistry') as { list(): { sessionIds: string[] }[] }).list().some(workspace => workspace.sessionIds.includes(agent.id)), 'the existing home to finish opening');

  agent.followup(user('在吗')); await agent.whenIdle();
  const last = requests.at(-1)!;
  const snapshots = last.messages.filter(message => message.source?.kind === 'dsh-world-alarm-state');
  assert.equal(snapshots.length, 1, 'the alarm as the life line has it, read live');
  assert.match(snapshots[0]!.content.filter(block => block.type === 'text').map(block => block.text).join(''), /^【我的闹钟】\n下次提醒：\d{4}-\d{2}-\d{2} \d{2}:\d{2}\n留下的念头：回来看看有没有回信。$/);
  assert.ok(!last.messages.some(message => message.source?.kind === 'dsh-world-look-back'), 'the old reminder is no longer written');
});

test('a memory line that cannot start leaves the plugin up: the console opens and says why', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('ok'));
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: true }));
  const persistence = ctx.sessionPersistence, list = persistence.list.bind(persistence);
  persistence.list = async () => { throw new Error('session inventory unreadable'); };
  cleanup.push(() => { persistence.list = list; });
  const { routes } = provideLifeHost(ctx);
  captureErrors(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.some(route => route.path === '/dsh-world/worlds/fish'), 'the console route');
  const snapshot = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.ok(snapshot.health.some((fault: string) => /记忆线没能启动：session inventory unreadable/.test(fault)), snapshot.health.join('|'));
});

test('npm is asked once at start and a failed look is shown as such; with updateCheck off it is never asked', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('ok'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  npmAsked.length = 0;
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.some(route => route.path === '/dsh-world/worlds/fish'), 'the console route');
  await until(async () => (await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).update?.error !== undefined, 'the first look');
  assert.deepEqual(npmAsked, ['https://registry.npmjs.org/dsh-world/latest']);
  const { update } = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.deepEqual([update.newer, update.latest, update.error], [false, undefined, 'npm 回了 503']);
  plugin.dispose();
  npmAsked.length = 0;
  const quiet = ctx.plugin(worldPlugin, { ...config, worldId: 'tata', life: true, updateCheck: false }); cleanup.push(() => quiet.dispose()); await quiet.await();
  await until(async () => routes.some(route => route.path === '/dsh-world/worlds/tata'), 'the console route');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/tata/console/snapshot')).update, null);
  assert.deepEqual(npmAsked, []);
});

test('the console workspace permission initializes later room sessions without changing existing sessions', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('ok'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const applied = new Map<string, string>();
  (ctx.get('permissionPresets') as { set(session: { id: string }, name: string): void }).set = (session, name) => { applied.set(session.id, name); };
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.some(route => route.path === '/dsh-world/worlds/fish'), 'the console route');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const initial = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  const home = initial.life.homeSessionId;
  assert.equal(applied.get(home), 'danger-full-access');
  await consolePost(routes, '/dsh-world/worlds/fish/console/workspace-permission', { permission: 'workspace-write' });
  assert.equal(applied.get(home), 'danger-full-access');
  const room = join(root, 'worlds/fish/room');
  await ctx.agents.create({ sessionId: SessionId('new-room-chat'), meta: { cwd: room, agentPreset: 'other-preset' }, agentOptions: { provider: 'test', model: 'test' } });
  await ctx.agents.create({ sessionId: SessionId('other-workspace'), meta: { cwd: root, agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } });
  assert.equal(applied.get('new-room-chat'), 'workspace-write');
  assert.equal(applied.has('other-workspace'), false);
  const changed = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.equal(changed.workspace.defaultPermission, 'workspace-write');
  await consolePost(routes, '/dsh-world/worlds/fish/console/stop');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  assert.equal(applied.get(home), 'danger-full-access');
});

test('the installed world injects memory prompts and life tools only into its workspace', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.some(route => route.path === '/dsh-world/worlds/fish'), 'the console route');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const snapshot = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.equal(snapshot.turnPrompt, '');
  const home = ctx.agents.get(SessionId(snapshot.life.homeSessionId))!;
  home.followup(user('WORLD_PRIVATE_HISTORY')); await home.whenIdle();
  assert.ok(!kinds(requests.at(-1)!).includes('dsh-world-turn-prompt'));
  await consolePost(routes, '/dsh-world/worlds/fish/console/turn-prompt', { text: 'CONSOLE_TURN_PROMPT' });
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).turnPrompt, 'CONSOLE_TURN_PROMPT');
  const room = join(root, 'worlds/fish/room');
  await writeFile(join(room, 'mood.md'), '开心 6\n');
  const inside = (await ctx.agents.create({ sessionId: SessionId('inside-world'), meta: { cwd: room, agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const workspace = (ctx.get('workspaceRegistry') as { list(): { attachSession(id: string): Promise<void> }[] }).list()[0];
  await workspace.attachSession(inside.id);
  inside.followup(user('inside')); await inside.whenIdle();
  const insideRequest = requests.at(-1)!;
  assert.match(textOf(insideRequest), /WORLD_PRIVATE_HISTORY/);
  assert.match(textOf(insideRequest), /# 我的世界/);
  assert.match(textOf(insideRequest), /【每轮提示】\s*CONSOLE_TURN_PROMPT/);
  assert.ok(insideRequest.tools?.some(tool => tool.name === 'plan_next'));
  // A mood.md left from before 0.8.4 is a plain file in her room: nothing reads it to her or gives her a tool for it.
  assert.ok(!insideRequest.tools?.some(tool => tool.name === 'set_mood'));
  assert.doesNotMatch(textOf(insideRequest), /【我的心情值】|开心 6/);
  const outside = (await ctx.agents.create({ sessionId: SessionId('outside-world'), meta: { cwd: root, agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  outside.followup(user('outside')); await outside.whenIdle();
  const outsideRequest = requests.at(-1)!;
  assert.ok(!kinds(outsideRequest).includes('dsh-world-history'));
  assert.doesNotMatch(textOf(outsideRequest), /WORLD_PRIVATE_HISTORY|# 我的世界|【我的时间】|CONSOLE_TURN_PROMPT/);
  assert.ok(!outsideRequest.tools?.some(tool => ['plan_next', 'check_alarm', 'cancel_alarm'].includes(tool.name)));
});

test('a home recorded in an old directory cannot redirect world injections into that workspace', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('ok'); });
  isolateHome(t, root);
  const room = join(root, 'worlds/fish/room'); await mkdir(room, { recursive: true });
  const old = (await ctx.agents.create({ sessionId: SessionId('old-home'), meta: { cwd: root, agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  await writeFile(join(root, 'worlds/fish/life.json'), JSON.stringify({ version: 1, homeSessionId: old.id }));
  const oldWorkspace = { id: 'old', path: root, sessionIds: [old.id] };
  const currentWorkspace = { id: 'room', path: room, sessionIds: [] as string[], attachSession: async () => { throw new Error('cwd does not belong to this workspace'); } };
  ctx.provide('workspaceRegistry', { archivedSessionIds: [], list: () => [oldWorkspace, currentWorkspace], create: async () => currentWorkspace });
  provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  old.followup(user('ordinary chat in the old workspace')); await old.whenIdle();
  assert.doesNotMatch(textOf(requests.at(-1)!), /# 我的世界|【我的时间】/);
  assert.ok(!kinds(requests.at(-1)!).includes('dsh-world-history'));
});

function provideLifeHost(ctx: Context) {
  const routes: { path: string }[] = []; const unregistered: string[] = []; let created = 0;
  const workspaces = new Map<string, { id: string; path: string; sessionIds: string[]; attachSession(id: string): Promise<void> }>();
  if (!ctx.get('workspaceRegistry')) ctx.provide('workspaceRegistry', {
    archivedSessionIds: [], list: () => [...workspaces.values()],
    create: async (path: string) => {
      const existing = workspaces.get(path);
      if (existing) return existing;
      const room = { id: path, path, sessionIds: [] as string[], attachSession: async (id: string) => { room.sessionIds.push(id); } };
      workspaces.set(path, room);
      return room;
    },
  });
  ctx.provide('webServer', { getOrigin: () => 'http://127.0.0.1:0', register: (route: { path: string }) => { routes.push(route); return () => { unregistered.push(route.path); routes.splice(routes.indexOf(route), 1); }; } });
  ctx.provide('permissionPresets', { catalog: () => ({ defaultOptions: [{ value: 'danger-full-access', name: '完全权限' }, { value: 'workspace-write', name: '工作区可写' }] }), set: (_session: unknown, _name: string) => {} });
  ctx.provide('sessionController', {
    create: async ({ agentPreset, cwd, workspaceId }: { agentPreset: string; cwd?: string; workspaceId?: string }) => {
      const workspace = workspaces.get(workspaceId ?? cwd ?? '');
      const { agent } = await ctx.agents.create({ sessionId: SessionId(`life-home-${++created}`), meta: { agentPreset, cwd: cwd ?? workspace?.path }, agentOptions: { provider: 'test', model: 'test' } });
      workspace?.sessionIds.push(agent.id); return { sessionId: agent.id };
    },
    resolveAgent: async (id: string) => { const agent = ctx.agents.get(SessionId(id)); return agent ? { agent } : { error: { code: 'session/not-found', message: 'missing' } }; },
    rename: async () => ({}),
  });
  return { routes, unregistered, workspaces };
}

test('finished room outreach counts even when the partner is away from the room', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('想起来跟你说句话。'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length === 5, 'console');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  const pings = async () => JSON.parse(await readFile(join(root, 'worlds/fish/life.json'), 'utf8')).unansweredPings;
  home.followup(user('先聊一会儿'));
  await home.whenIdle();
  assert.equal(await pings(), 0);
  for (const expected of [1, 2]) {
    home.followup(createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content: [{ type: 'text', text: '【我的时间】闹钟响了。' }] }));
    await home.whenIdle();
    assert.equal(await pings(), expected);
  }
  home.followup(user('我看到了'));
  await home.whenIdle();
  assert.equal(await pings(), 0);
});

test('the console applies saved settings without compacting, and compacts only on a separate request', async t => {
  const requests: GenerateOptions[] = [];
  let summaries = 0, blockTurn = false, releaseTurn!: () => void, releaseSummary!: () => void;
  const turnGate = new Promise<void>(resolve => { releaseTurn = resolve; });
  const summaryGate = new Promise<void>(resolve => { releaseSummary = resolve; });
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { summaries++; await summaryGate; yield* textResponse('家会话摘要'); return; }
    requests.push(request);
    if (blockTurn) { blockTurn = false; await turnGate; }
    yield* textResponse('reply ' + 'detail '.repeat(100));
  });
  isolateHome(t, root);
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, headroomTokens: 0, maxTokens: 128 }).await();
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const prompts = '/dsh-world/worlds/fish/console/prompts';
  const promptState = await consoleGet(routes, prompts);
  assert.equal(promptState.selfMaxChars, 5000);
  assert.equal(promptState.wikiCatalogMaxChars, 3000);
  assert.equal(promptState.worldPrompt.managed, true);
  const wikiDir = join(root, 'worlds/fish/room/认识');
  await mkdir(wikiDir, { recursive: true });
  await writeFile(join(wikiDir, '目录.md'), '旧认识目录还保留全篇');
  await consolePost(routes, '/dsh-world/worlds/fish/console/persona', { 名字: '小鱼', 性格: 'OLD_PERSONA' });
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  const before = requests.length;
  blockTurn = true; home.followup(user('busy turn'));
  await until(async () => requests.length === before + 1, 'busy home turn');
  await consolePost(routes, '/dsh-world/worlds/fish/console/persona', { 名字: '鲸鲸', 性格: 'NEW_PERSONA' });
  await consolePost(routes, '/dsh-world/worlds/fish/console/self-limit', { selfMaxChars: 8 });
  await consolePost(routes, '/dsh-world/worlds/fish/console/wiki-catalog-limit', { wikiCatalogMaxChars: 5 });
  assert.equal((await consoleGet(routes, prompts)).selfMaxChars, 8);
  assert.equal((await consoleGet(routes, prompts)).wikiCatalogMaxChars, 5);
  await writeFile(join(root, 'worlds/fish/room/我.md'), 'NEW_SELF_EXTRA');
  await writeFile(join(root, 'worlds/fish/room/note.md'), '- 2026-12-03 12:00 NEW_NOTE\n');
  await consolePost(routes, '/dsh-world/worlds/fish/console/apply-home');
  await consolePost(routes, '/dsh-world/worlds/fish/console/apply-home');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).homeApply.status, 'waiting');
  assert.equal(summaries, 0); assert.match(textOf(requests.at(-1)!), /OLD_PERSONA/);
  assert.match(textOf(requests.at(-1)!), /<目录\.md>\n旧认识目录还保留全篇\n<\/目录\.md>/);
  releaseTurn();
  await until(async () => (await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).homeApply.status === 'done', 'application result');
  home.followup(user('after applying settings')); await home.whenIdle();
  const after = requests.at(-1)!;
  const system = after.messages.filter(message => message.role === 'system').flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n');
  assert.match(system, /NEW_SELF[\s\S]*每次最多读前 8 字[\s\S]*我的家在「鲸鲸的家」[\s\S]*NEW_PERSONA/);
  assert.doesNotMatch(system, /OLD_PERSONA|_EXTRA/);
  assert.match(textOf(after), /busy turn/, 'applying leaves the conversation in place');
  assert.match(textOf(after), /NEW_NOTE/, 'applying rebuilds the recent memory block');
  assert.match(textOf(after), /<目录\.md>\n旧认识目录\n<\/目录\.md>/);
  assert.doesNotMatch(textOf(after), /还保留全篇/);
  assert.equal(summaries, 0);
  const beforeCompaction = requests.length;
  await consolePost(routes, '/dsh-world/worlds/fish/console/compact-home');
  await consolePost(routes, '/dsh-world/worlds/fish/console/compact-home');
  await until(async () => summaries === 1, 'manual compaction');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).homeApply.status, 'compacting');
  home.followup(user('queued behind compaction'));
  assert.equal(requests.length, beforeCompaction, 'maintenance holds new input');
  releaseSummary(); await home.whenIdle();
  await until(async () => (await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).homeApply.status === 'done', 'compaction result');
  assert.equal(summaries, 1); assert.equal(errors.length, 0);
  let releaseStop!: () => void;
  const held = home.runMaintenance(() => new Promise<void>(resolve => { releaseStop = resolve; }));
  await consolePost(routes, '/dsh-world/worlds/fish/console/compact-home');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).homeApply.status, 'waiting');
  await consolePost(routes, '/dsh-world/worlds/fish/console/stop');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).homeApply.status, 'cancelled');
  releaseStop(); await held;
  assert.equal(summaries, 1, 'stopping never leaves a pending compaction behind');
});
async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail(`timed out waiting for ${what}`);
}
function captureErrors(ctx: Context) {
  const logged: string[] = [];
  ctx.logger.exporter({ export: message => { if (message.type === 'error') logged.push(message.args.map(arg => arg instanceof Error ? arg.message : String(arg)).join(' ')); } });
  return logged;
}
/** Presses a console button (a write: POST, the write header, a JSON body). */
async function consolePost(routes: { path: string }[], url: string, body: object = {}) {
  const result = await routeCall(routes, url.split('/').slice(0, 4).join('/'), url, { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify(body));
  assert.equal(result.status, 200, JSON.stringify(result.body));
}
async function consoleGet(routes: { path: string }[], url: string) {
  const route = routes.filter(entry => url === entry.path || url.startsWith(entry.path + '/') || url.startsWith(entry.path + '?')).sort((a, b) => b.path.length - a.path.length)[0] as unknown as { handler(req: unknown, res: unknown): Promise<void> };
  let status = 0; let body = '';
  await route.handler({ method: 'GET', url, headers: { host: '127.0.0.1:0' }, socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } }, { writeHead: (code: number) => { status = code; }, end: (text: string) => { body = text; } });
  assert.equal(status, 200, body);
  return JSON.parse(body);
}
/**
 * Waits for the first wake (polled through the wake log) and the home turn it starts; afterwards
 * nothing writes life.json for an hour. Polling life.json itself would block its atomic rename on Windows.
 */
async function firstWakeDone(ctx: Context, root: string): Promise<{ homeSessionId?: string; alarm?: { source: string } }> {
  await until(async () => (await readFile(join(root, 'worlds/fish/life/wakes.jsonl'), 'utf8').catch(() => '')).length > 0, 'the first wake');
  for (const agent of ctx.agents.list()) await agent.whenIdle();
  return JSON.parse(await readFile(join(root, 'worlds/fish/life.json'), 'utf8'));
}
test('two worlds in one profile keep their own routes and memory (#40)', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const { routes, workspaces } = provideLifeHost(ctx);
  const plugins = ['fish', 'tata'].map(worldId => ctx.plugin(worldPlugin, { ...config, worldId, replaceCompaction: false }));
  for (const plugin of plugins) {
    cleanup.push(() => plugin.dispose());
    await plugin.await();
  }
  const fish = '/dsh-world/worlds/fish';
  const tata = '/dsh-world/worlds/tata';
  await until(async () => routes.length === 9, 'the two consoles, their rooms and the world list');
  assert.ok([fish, tata].every(prefix => routes.some(route => route.path === `${prefix}/room`)), 'each world has its own room page');
  const duplicate = ctx.plugin(worldPlugin, config);
  cleanup.push(() => duplicate.dispose());
  await assert.rejects(duplicate.await(), /worldId.*fish/);
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds?limit=1')).worldIds, ['fish']);
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds?limit=1&offset=1')).worldIds, ['tata']);

  for (const [prefix, name] of [[fish, '鱼专属人设'], [tata, 'Tata专属人设']]) {
    await consolePost(routes, prefix + '/console/persona', { 性格: name });
    await consolePost(routes, prefix + '/console/start');
  }
  const fishHome = (await consoleGet(routes, fish + '/console/snapshot')).life.homeSessionId;
  const tataHome = (await consoleGet(routes, tata + '/console/snapshot')).life.homeSessionId;
  assert.notEqual(fishHome, tataHome);
  for (const id of [fishHome, tataHome]) await ctx.agents.get(SessionId(id))!.whenIdle();
  const fishAgent = ctx.agents.get(SessionId(fishHome))!;
  fishAgent.followup(user('FISH_PRIVATE_MEMORY'));
  await fishAgent.whenIdle();
  const tataAgent = ctx.agents.get(SessionId(tataHome))!;
  tataAgent.followup(user('TATA_PRIVATE_MEMORY'));
  await tataAgent.whenIdle();
  const tataRoom = join(root, 'worlds', 'tata', 'room');
  const secondTata = await ctx.agents.create({ sessionId: SessionId('tata-second'), meta: { agentPreset: config.agentPreset, cwd: tataRoom }, agentOptions: { provider: 'test', model: 'test' } });
  await workspaces.get(tataRoom)!.attachSession(secondTata.agent.id);
  secondTata.agent.followup(user('读本世界的记忆'));
  await secondTata.agent.whenIdle();
  const lastTata = requests.findLast(request => request.sessionId === secondTata.agent.id)!;
  assert.match(textOf(lastTata), /Tata专属人设/);
  assert.match(textOf(lastTata), /TATA_PRIVATE_MEMORY/);
  assert.ok(lastTata.messages.some(message => message.source?.kind === 'dsh-world-history' && message.source.worldId === 'tata'));
  assert.doesNotMatch(textOf(lastTata), /鱼专属人设|FISH_PRIVATE_MEMORY/);
  const fishMemory = await consoleGet(routes, fish + '/console/memory/find?query=FISH_PRIVATE_MEMORY&limit=10');
  const tataMemory = await consoleGet(routes, tata + '/console/memory/find?query=FISH_PRIVATE_MEMORY&limit=10');
  assert.equal(fishMemory.items.length, 1);
  assert.equal(tataMemory.items.length, 0);
  await consolePost(routes, fish + '/console/stop');
  assert.equal((await consoleGet(routes, tata + '/console/snapshot')).running, true);
  secondTata.agent.followup(user('另一世界停止后继续')); await secondTata.agent.whenIdle();
  assert.match(textOf(requests.findLast(request => request.sessionId === secondTata.agent.id)!), /TATA_PRIVATE_MEMORY/);
  await plugins[0].dispose();
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds')).worldIds, ['tata']);
});
test('joining a world after prompt assembly blocks the old host prompt until the next turn', { timeout: 5000 }, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const room = join(root, 'worlds/fish/room');
  await mkdir(room, { recursive: true });
  const sessionIds: string[] = [];
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds }] });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { agent } = await ctx.agents.create({ sessionId: SessionId('join-late'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  const remove = ctx.on('agent/pre-step', (_payload, next) => { sessionIds.push(agent.id); return next(); }, { prepend: true });
  agent.followup(user('join during the turn')); await agent.whenIdle(); remove();
  assert.equal(requests.length, 0);
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'error' && event.data.reason.error.code === 'DSH_WORLD_SCOPE_CHANGED'));
  agent.followup(user('next turn')); await agent.whenIdle();
  assert.equal(requests.length, 1);
  assert.match(textOf(requests[0]!), /我的世界/);
  assert.doesNotMatch(textOf(requests[0]!), /DeepSeek Harness/);
});
test('a persisted in-history session restores its host prompt after leaving the world while closed', async t => {
  const requests: GenerateOptions[] = [];
  const stream = (request: GenerateOptions) => {
    requests.push(request);
    return textResponse(request.purpose === 'compaction' ? 'summary' : 'reply ' + 'conversation '.repeat(160));
  };
  const { ctx, root, cleanup } = await hostFixture(t, stream);
  isolateHome(t, root);
  await mountCompaction(ctx);
  class InHistoryAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 1048576 }, defaultMaxTokens: 4096, systemPromptUpdate: 'in-history' as const, toolUpdate: 'in-history' as const }; }
    override stream = stream;
  }
  ctx.llm.registerAdapter(['history'], new InHistoryAdapter());
  const room = join(root, 'worlds/fish/room');
  await mkdir(room, { recursive: true });
  const id = SessionId('persisted-world-prompt');
  const sessionIds: string[] = [id];
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds }] });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  const consolePath = '/dsh-world/worlds/fish/console/';
  await consolePost(routes, consolePath + 'persona', { 性格: 'PERSISTED_PERSONA' });
  await consolePost(routes, consolePath + 'start');
  const agentOptions = { provider: 'history', model: 'test' };
  const handle = await ctx.agents.create({ sessionId: id, meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions });
  handle.agent.followup(user('conversation before closing')); await handle.agent.whenIdle();
  assert.match(textOf(requests.at(-1)!), /PERSISTED_PERSONA/);
  await ctx.sessions.flush(handle.agent.session); await handle.dispose();
  await consolePost(routes, consolePath + 'stop');
  sessionIds.length = 0;
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions });
  assert.notEqual(agent.session, handle.agent.session);
  await assert.rejects(ctx.compaction.compactNow(agent, new AbortController().signal), error => error instanceof Error && error.cause instanceof LlmError && error.cause.code === 'DSH_WORLD_SCOPE_CHANGED');
  assert.equal(requests.length, 1);
  agent.followup(user('conversation after leaving')); await agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.match(textOf(requests[1]!), /DeepSeek Harness/);
  assert.match(textOf(requests[1]!), /conversation before closing/);
  assert.doesNotMatch(textOf(requests[1]!), /PERSISTED_PERSONA|我的世界/);
});
test('upgrading an unmarked world session restores the host prompt before its first outside request', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('unused'), { personaPrefix: 'CURRENT_HOST_PERSONA' });
  isolateHome(t, root);
  await mountCompaction(ctx);
  class InHistoryAdapter extends LlmAdapter {
    override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 1048576 }, defaultMaxTokens: 4096, systemPromptUpdate: 'in-history' as const, toolUpdate: 'in-history' as const }; }
    override stream(request: GenerateOptions) {
      requests.push(request);
      return textResponse(request.purpose === 'compaction' ? 'summary' : 'reply ' + 'conversation '.repeat(160));
    }
  }
  ctx.llm.registerAdapter(['history'], new InHistoryAdapter());
  const room = join(root, 'worlds/fish/room');
  await mkdir(room, { recursive: true });
  const id = SessionId('legacy-world-prompt');
  const agentOptions = { provider: 'history', model: 'test' };
  const handle = await ctx.agents.create({ sessionId: id, meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions });
  handle.agent.ctx.systemPrompt.section({ name: 'dsh-world:fish', order: 50, text: 'OLD_WORLD_TEXT_FROM_A_DELETED_TEMPLATE' });
  handle.agent.followup(user('original conversation')); await handle.agent.whenIdle();
  assert.match(textOf(requests[0]!), /CURRENT_HOST_PERSONA[\s\S]*OLD_WORLD_TEXT_FROM_A_DELETED_TEMPLATE/);
  await ctx.sessions.flush(handle.agent.session); await handle.dispose();

  provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  const restored = await ctx.agents.resume({ resumeSessionId: id, agentOptions });
  const compact = () => ctx.compaction.compactNow(restored.agent, new AbortController().signal);
  await assert.rejects(compact(), error => error instanceof Error && error.cause instanceof LlmError && error.cause.code === 'DSH_WORLD_SCOPE_CHANGED');
  assert.equal(requests.length, 1);
  restored.agent.followup(user('first message after upgrade')); await restored.agent.whenIdle();
  assert.equal(requests.length, 2);
  assert.match(textOf(requests[1]!), /CURRENT_HOST_PERSONA/);
  assert.match(textOf(requests[1]!), /original conversation/);
  assert.doesNotMatch(textOf(requests[1]!), /OLD_WORLD_TEXT_FROM_A_DELETED_TEMPLATE/);
  assert.ok(await compact());
  assert.equal(requests[2]!.purpose, 'compaction');
  assert.doesNotMatch(textOf(requests[2]!), /OLD_WORLD_TEXT_FROM_A_DELETED_TEMPLATE/);
});
for (const action of ['stop', 'unload', 'unload with another world'] as const) test(`${action} retires existing recall before the next model request`, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const room = join(root, 'worlds', 'fish', 'room');
  await mkdir(room, { recursive: true });
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: ['recall-stop', 'other-session'] }] });
  const { routes } = provideLifeHost(ctx);
  const store = createArchiveStore({ ...config, root });
  try { await store.commitRecords([record('seed', { sourceSessionId: 'other-session', content: 'PRIVATE_RECALL' })]); }
  finally { store.close(); }
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  const { agent } = await ctx.agents.create({ sessionId: SessionId('recall-stop'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  const consolePath = '/dsh-world/worlds/fish/console/';
  await consolePost(routes, consolePath + 'start');
  const source = { kind: 'dsh-world-channel-context', form: 'recall', worldId: 'fish' } as const;
  agent.inject(createUserMessage({ source, content: [{ type: 'text', text: 'PRIVATE_CHANNEL_CONTEXT' }] }));
  agent.followup(user('before stop')); await agent.whenIdle();
  assert.match(textOf(requests.at(-1)!), /PRIVATE_RECALL/);
  assert.match(textOf(requests.at(-1)!), /PRIVATE_CHANNEL_CONTEXT/);
  if (action === 'unload with another world') {
    const other = ctx.plugin(worldPlugin, { ...config, worldId: 'tata', life: false });
    cleanup.push(() => other.dispose());
    await other.await();
    await consolePost(routes, '/dsh-world/worlds/tata/console/start');
  }
  if (action === 'stop') await consolePost(routes, consolePath + 'stop');
  else await plugin.dispose();
  agent.followup(user('after stop')); await agent.whenIdle();
  assert.match(textOf(requests.at(-1)!), /after stop/);
  assert.doesNotMatch(textOf(requests.at(-1)!), /PRIVATE_RECALL|PRIVATE_CHANNEL_CONTEXT/);
  assert.ok(!agent.session.deriveMessages().some(message => message.source.kind === 'dsh-world-history' || message.source.kind === 'dsh-world-channel-context'));
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'dsh-world-history'));
});

test('moving to another world retires channel context and WeChat send notices from the previous world', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const id = SessionId('move-world-context');
  const first = { path: join(root, 'worlds', 'fish', 'room'), sessionIds: [id] };
  const second = { path: join(root, 'worlds', 'tata', 'room'), sessionIds: [] as SessionId[] };
  await Promise.all([mkdir(first.path, { recursive: true }), mkdir(second.path, { recursive: true })]);
  ctx.provide('workspaceRegistry', { list: () => [first, second] });
  const { routes } = provideLifeHost(ctx);
  for (const worldId of ['fish', 'tata']) {
    const plugin = ctx.plugin(worldPlugin, { ...config, worldId, life: false });
    cleanup.push(() => plugin.dispose());
    await plugin.await();
    await consolePost(routes, `/dsh-world/worlds/${worldId}/console/start`);
  }
  const { agent } = await ctx.agents.create({ sessionId: id, meta: { agentPreset: config.agentPreset, cwd: first.path }, agentOptions: { provider: 'test', model: 'test' } });
  const original = {
    kind: 'dsh-world-wechat-outgoing', form: 'recall', worldId: 'fish',
    identity: { channel: 'wechat', accountId: 'test', speakerId: 'wechat:test', conversationId: 'old-chat', conversationType: 'private' },
    messages: [{ type: 'text', text: 'OLD_QUEUED_WECHAT_TEXT' }],
  } as const;
  const oldContext = { kind: 'dsh-world-channel-context', form: 'recall', worldId: 'fish' } as const;
  const oldDelivery = { kind: 'dsh-world-wechat-delivery', worldId: 'fish' } as const;
  const inject = (source: Parameters<typeof createUserMessage>[0]['source'], text: string) =>
    agent.inject(createUserMessage({ source, content: [{ type: 'text', text }] }));
  inject(oldContext, 'OLD_CHANNEL_CONTEXT');
  inject({ kind: 'dsh-world-channel-context', form: 'recall' }, 'CHANNEL_CONTEXT_WITHOUT_OWNER');
  inject({ ...original, messages: [...original.messages] }, 'OLD_WECHAT_OUTBOX');
  inject(oldDelivery, 'OLD_WECHAT_DELIVERY');
  agent.followup(user('before moving')); await agent.whenIdle();
  assert.match(textOf(requests.at(-1)!), /OLD_CHANNEL_CONTEXT[\s\S]*OLD_WECHAT_OUTBOX[\s\S]*OLD_WECHAT_DELIVERY/);
  assert.doesNotMatch(textOf(requests.at(-1)!), /CHANNEL_CONTEXT_WITHOUT_OWNER/);

  first.sessionIds.length = 0;
  second.sessionIds.push(id);
  inject(oldDelivery, 'OLD_LATE_WECHAT_DELIVERY');
  inject({ ...oldContext, worldId: 'tata' }, 'NEW_CHANNEL_CONTEXT');
  agent.followup(user('after moving')); await agent.whenIdle();
  assert.match(textOf(requests.at(-1)!), /NEW_CHANNEL_CONTEXT[\s\S]*after moving/);
  assert.doesNotMatch(textOf(requests.at(-1)!), /OLD_CHANNEL_CONTEXT|OLD_WECHAT_OUTBOX|OLD_WECHAT_DELIVERY|OLD_LATE_WECHAT_DELIVERY|OLD_QUEUED_WECHAT_TEXT/);
  const outgoing = agent.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.source.kind === original.kind)!;
  const archive = { header: agent.session.header, inheritedEventCount: 0, turn: 1 };
  assert.equal(extractConversationRecords(outgoing, { ...archive, worldId: 'fish' }).length, 1);
  assert.deepEqual(extractConversationRecords(outgoing, { ...archive, worldId: 'tata' }), []);
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === oldDelivery.kind));
});

for (const engine of ['stock', 'tool-free'] as const) test(`${engine} compaction cannot send or save stopped world context`, async t => {
  const summaries: GenerateOptions[] = [];
  let releaseSummary!: () => void;
  let summaryHeld = false;
  const heldSummary = new Promise<void>(resolve => { releaseSummary = resolve; });
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') {
      summaries.push(request);
      if (summaries.length === 1) {
        // One provider may already have emitted its finish chunk when shutdown begins.
        if (engine === 'stock') yield* textResponse('summary');
        summaryHeld = true;
        await heldSummary;
        if (engine === 'stock') return;
      }
      yield* textResponse('summary');
    } else yield* textResponse('reply');
  });
  isolateHome(t, root);
  if (engine === 'stock') await mountCompaction(ctx);
  else {
    await ctx.plugin(TokenMeter).await();
    await ctx.plugin(ToolFreeCompaction, { auto: false, headroomTokens: 0, maxTokens: 128 }).await();
  }
  const room = join(root, 'worlds', 'fish', 'room');
  await mkdir(room, { recursive: true });
  const id = SessionId('compaction-stop');
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: [id, 'other-session'] }] });
  const { routes } = provideLifeHost(ctx);
  if (engine === 'tool-free') {
    const store = createArchiveStore({ ...config, root });
    try { await store.commitRecords([record('seed', { sourceSessionId: 'other-session', content: 'PRIVATE_RECALL' })]); }
    finally { store.close(); }
  }
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  const consolePath = '/dsh-world/worlds/fish/console/';
  await consolePost(routes, consolePath + 'persona', { 性格: 'PRIVATE_PERSONA' });
  await consolePost(routes, consolePath + 'start');
  const options = { provider: 'test', model: 'test' };
  const handle = await ctx.agents.create({ sessionId: id, meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: options });
  const longTurn = user('ordinary conversation to compact '.repeat(120));
  handle.agent.followup(longTurn); await handle.agent.whenIdle();
  const scopeChanged = (error: unknown) => error instanceof Error && error.cause instanceof LlmError && error.cause.code === 'DSH_WORLD_SCOPE_CHANGED';
  const compact = (agent: typeof handle.agent) => ctx.compaction.compactNow(agent, new AbortController().signal);
  const inFlight = compact(handle.agent);
  try {
    await until(async () => summaryHeld, 'compaction to reach the model');
    assert.match(textOf(summaries[0]!), /PRIVATE_PERSONA/);
    assert.equal(textOf(summaries[0]!).includes('PRIVATE_RECALL'), engine === 'tool-free');
    await consolePost(routes, consolePath + 'stop');
  } finally { releaseSummary(); }
  await assert.rejects(inFlight, scopeChanged);
  assert.ok(handle.agent.session.deriveMessages().some(message => message.id === longTurn.id));

  await handle.dispose();
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions: options });
  await assert.rejects(compact(agent), scopeChanged);
  assert.equal(summaries.length, 1);

  const ordinary = await ctx.agents.create({ sessionId: SessionId('ordinary'), meta: { agentPreset: config.agentPreset }, agentOptions: options });
  ordinary.agent.followup(user('separate ordinary conversation '.repeat(120))); await ordinary.agent.whenIdle();
  assert.ok(await compact(ordinary.agent));
  assert.equal(summaries.length, 2);
  assert.doesNotMatch(textOf(summaries[1]!), /PRIVATE_PERSONA|PRIVATE_RECALL/);
});

test('stopping after assembly blocks a world prompt even with no recall block', { timeout: 5000 }, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const room = join(root, 'worlds', 'fish', 'room');
  await mkdir(room, { recursive: true });
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: ['prompt-stop'] }] });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  const consolePath = '/dsh-world/worlds/fish/console/';
  await consolePost(routes, consolePath + 'start');
  let stopped = false;
  ctx.on('llm/stream', async function* (request, next) {
    if (!stopped && isAgentLoopRequest(request)) {
      assert.match(textOf(request), /# 我的世界/);
      assert.ok(!kinds(request).includes('dsh-world-history'));
      stopped = true;
      await consolePost(routes, consolePath + 'stop');
    }
    yield* next();
  }, { prepend: true });
  const { agent } = await ctx.agents.create({ sessionId: SessionId('prompt-stop'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  agent.followup(user('stop before send')); await agent.whenIdle();
  assert.equal(stopped, true);
  assert.equal(requests.length, 0);
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'error' && event.data.reason.error.code === 'DSH_WORLD_SCOPE_CHANGED'));
  agent.followup(user('retry after stop')); await agent.whenIdle();
  assert.match(textOf(requests[0]!), /stop before send/);
  assert.doesNotMatch(textOf(requests[0]!), /# 我的世界/);
});

test('stop requested during archive startup leaves the world stopped', { timeout: 5000 }, async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const room = join(root, 'worlds', 'fish', 'room');
  await mkdir(room, { recursive: true });
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: ['start-stop'] }] });
  const { routes } = provideLifeHost(ctx);
  const { agent } = await ctx.agents.create({ sessionId: SessionId('start-stop'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  const persistence = ctx.sessionPersistence, list = persistence.list.bind(persistence);
  let markEntered!: () => void, unblock!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const release = new Promise<void>(resolve => { unblock = resolve; });
  persistence.list = async (...args) => { markEntered(); await release; return list(...args); };
  const consolePath = '/dsh-world/worlds/fish/console/';
  const starting = consolePost(routes, consolePath + 'start');
  await entered;
  const stopping = consolePost(routes, consolePath + 'stop');
  // Let the stop request reach the handler before the blocked start can finish.
  await new Promise<void>(resolve => setImmediate(resolve));
  unblock();
  await Promise.all([starting, stopping]);
  assert.equal((await consoleGet(routes, consolePath + 'snapshot')).running, false);
  agent.followup(user('after start and stop')); await agent.whenIdle();
  assert.doesNotMatch(textOf(requests.at(-1)!), /我的世界/);
});

test('the first console start archives eligible host history, while resuming skips conversations from the pause', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const worldDir = join(root, 'worlds/fish'), room = join(worldDir, 'room');
  await mkdir(room, { recursive: true });
  await writeFile(join(worldDir, 'world.json'), JSON.stringify({ running: false, memoryTurns: 60 }));
  const createSession = async (id: string, cwd: string) => (await ctx.agents.create({
    sessionId: SessionId(id), meta: { agentPreset: config.agentPreset, cwd }, agentOptions: { provider: 'test', model: 'test' },
  })).agent;
  const inside = await createSession('host-only-history', room), outside = await createSession('outside-history', root);
  const moved = await createSession('moving-history', root), roomIds = [inside.id];
  const say = async (agent: typeof inside, text: string) => { agent.followup(user(text)); await agent.whenIdle(); await ctx.sessions.flush(agent.session); };
  await say(inside, 'history before installing');
  await say(outside, 'history from another workspace');
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: roomIds }, { path: root, sessionIds: [outside.id, moved.id] }] });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false, updateCheck: false }); cleanup.push(() => plugin.dispose()); await plugin.await();
  const control = '/dsh-world/worlds/fish/console/';
  await consolePost(routes, `${control}start`);
  await consolePost(routes, `${control}stop`);
  await say(inside, 'history during a deliberate pause');
  await say(moved, 'history from a session moved into the old world');
  roomIds.push(moved.id);
  const entered = deferred<void>(), release = deferred<void>();
  const list = ctx.sessionPersistence.list.bind(ctx.sessionPersistence);
  t.mock.method(ctx.sessionPersistence, 'list', async (options?: Parameters<typeof list>[0]) => {
    entered.resolve(); await release.promise; return list(options);
  });
  const resume = consolePost(routes, `${control}start`);
  await entered.promise;
  try { await say(inside, 'history while session inventory is pending'); }
  finally { release.resolve(); await resume; }
  await say(inside, 'history after resuming');
  await plugin.dispose();

  const archive = createArchiveStore({ ...config, root });
  const records = await archive.readPage({ limit: 20 }).then(page => page.records).finally(() => archive.close());
  assert.deepEqual(records.filter(record => record.role === 'user').map(record => record.content).sort(), [
    'history after resuming', 'history before installing', 'history from a session moved into the old world', 'history while session inventory is pending',
  ]);
});

test('her world waits for start in the console; start builds the home and greets her, stop takes everything down and outlasts a reload', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  isolateHome(t, root);
  const life = () => readdir(join(root, 'worlds/fish')).then(files => files.includes('life.json'), () => false);
  const { routes, unregistered } = provideLifeHost(ctx);
  const logged = captureErrors(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'the console route');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).running, false);
  assert.equal(await life(), false, 'no home before start'); assert.equal(ctx.agents.list().length, 0);

  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  // The first wake runs a home turn, which ends without plan_next and so arms the fallback alarm.
  const { homeSessionId, alarm } = await firstWakeDone(ctx, root);
  assert.equal(alarm?.source, 'fallback');
  assert.ok(requests.every(request => !request.tools?.some(tool => tool.name === 'reach_out')));
  assert.ok(!(await readdir(join(root, 'worlds/fish'))).includes('bridge.json'), 'no bridge unless bridge is on');
  const started = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.equal(started.running, true); assert.equal(started.life.homeSessionId, homeSessionId);

  await consolePost(routes, '/dsh-world/worlds/fish/console/stop');
  const stopped = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.equal(stopped.running, false); assert.equal(stopped.life, null);
  // Stopped: her home turns change nothing, get no memory block or world prompt, and are not archived.
  const lifeBefore = await readFile(join(root, 'worlds/fish/life.json'), 'utf8');
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  home.followup(user('while stopped')); await home.whenIdle(); await ctx.sessions.flush(home.session);
  assert.equal(await readFile(join(root, 'worlds/fish/life.json'), 'utf8'), lifeBefore);
  assert.ok(!kinds(requests.at(-1)!).includes('dsh-world-history') && !textOf(requests.at(-1)!).includes('# 我的世界'));

  // The stop outlasts a reload; start again resumes the same home, and the words said while stopped stay out of memory.
  await plugin.dispose(); assert.deepEqual(unregistered.sort(), ['/dsh-world/worlds', '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/voice', '/dsh-world/worlds/fish/qq', '/dsh-world/worlds/fish/room']);
  const again = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => again.dispose()); await again.await();
  await until(async () => routes.length === 5, 'the console route again');
  assert.equal((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).running, false);
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  await until(async () => (await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).life?.homeSessionId === homeSessionId, 'the same home');
  await ctx.agents.get(SessionId(homeSessionId!))?.whenIdle();
  await again.dispose();
  const archive = createArchiveStore({ ...config, root });
  const records = await archive.readPage({ limit: 50 }).then(page => page.records).finally(() => archive.close());
  assert.ok(!records.some(r => r.content === 'while stopped'), records.map(r => r.content).join('|'));
  assert.deepEqual(logged, []); assert.equal(errors.length, 0);
});

test('a corrupt life.json leaves the life line off and keeps workspace filtering on the running memory line', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish/diary'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/life.json'), '{ not json');
  await writeFile(join(root, 'worlds/fish/diary/2026-10-22.md'), '昨天');
  const seed = createArchiveStore({ ...config, root }); await seed.commitRecords([record('seed', { content: 'earlier memory' })]); seed.close();
  const logged = captureErrors(ctx);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); await plugin.await();
  await until(async () => routes.length > 0, 'the console route');
  assert.deepEqual(routes.map(route => route.path).sort(), ['/dsh-world/worlds', '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/voice', '/dsh-world/worlds/fish/qq', '/dsh-world/worlds/fish/room'].sort());
  const snapshot = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
  assert.equal(snapshot.worldId, 'fish'); assert.equal(snapshot.life, null);
  assert.equal(snapshot.health.length, 1); assert.match(snapshot.health[0], /^生活线没能启动：.*life\.json/);
  assert.equal(snapshot.memory.records, 1); assert.deepEqual(snapshot.compactions, []); assert.deepEqual(snapshot.activityDays, []);
  assert.deepEqual(await consoleGet(routes, '/dsh-world/worlds/fish/console/diary-dates'), { dates: ['2026-10-22'], nextCursor: null });
  assert.ok(logged.some(line => line.includes('life.json')), logged.join('\n'));
  assert.equal(await readFile(join(root, 'worlds/fish/life.json'), 'utf8'), '{ not json');
  assert.equal(ctx.agents.list().length, 0, 'no home session was created');
  const handle = await ctx.agents.create({ sessionId: SessionId('still-remembers'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('memory still works')); await handle.agent.whenIdle();
  await plugin.dispose(); cleanup.push(() => handle.dispose());
  assert.equal(errors.length, 0);
  assert.equal(requests.length, 1);
  assert.ok(!requests[0].messages.find(m => m.source?.kind === 'dsh-world-history'), 'unrelated archive cannot leak into an unresolved workspace');
  const archive = createArchiveStore({ ...config, root });
  const records = await archive.readPage({ limit: 10 }).then(page => page.records).finally(() => archive.close());
  assert.deepEqual(records.map(r => r.content), ['earlier memory']);
});
test('an archived home is rebuilt, reading workspaceRegistry from another plugin without injecting it', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, async function* () { yield* textResponse('reply'); });
  isolateHome(t, root);
  await ctx.agents.create({ sessionId: SessionId('life-home-old'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/life.json'), JSON.stringify({ version: 1, homeSessionId: 'life-home-old' }));
  // Like the desktop host, the registry comes from a sibling plugin, not from an ancestor of dsh-world.
  const room = { id: 'room', path: join(root, 'worlds/fish/room'), sessionIds: ['life-home-old', 'life-home-1'], attachSession: async () => {} };
  await ctx.plugin({ name: 'workspace-registry', apply: (c: Context) => { c.provide('workspaceRegistry', { archivedSessionIds: ['life-home-old'], list: () => [room], create: async () => room }); } }).await();
  const logged = captureErrors(ctx);
  provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  assert.equal((await firstWakeDone(ctx, root)).homeSessionId, 'life-home-1');
  assert.deepEqual(logged, []);
});
/** A stand-in for the standalone pet's local server. */
async function fakeStandalonePet(t: TestContext) {
  const received: { url?: string; body: unknown }[] = [];
  const server = createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => { received.push({ url: req.url, body: JSON.parse(body) }); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { received, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
async function routeCall(routes: { path: string }[], path: string, url: string, headers: Record<string, string>, body: string) {
  const route = routes.find(entry => entry.path === path) as unknown as { handler(req: unknown, res: unknown): Promise<void> };
  let status = 0; let text = '';
  await route.handler(Object.assign(Readable.from([Buffer.from(body)]), { method: 'POST', url, headers: { host: '127.0.0.1:0', ...headers } }), { writeHead: (code: number) => { status = code; }, end: (value: string) => { text = value; } });
  return { status, body: JSON.parse(text) };
}
test('with the bridge and an outlet, words from a local app enter the home and the archive, and her reply goes to the outlet', async t => {
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    yield* textResponse(textOf(request).includes('桌宠上的话') ? '![开心](/m/a.png)\n**在呢**' : '早');
  });
  isolateHome(t, root);
  const pet = await fakeStandalonePet(t);
  const runningFile = join(root, 'pet', 'running.json'); await mkdir(join(root, 'pet'));
  await writeFile(runningFile, String.fromCharCode(0xfeff) + JSON.stringify({ baseUrl: pet.baseUrl }));
  const { routes, unregistered } = provideLifeHost(ctx);
  const logged = captureErrors(ctx);
  const outlets = [{ name: '桌面桌宠', urlFile: runningFile, path: '/dsh-pet-7340/broadcast?pet=main&surface=any' }];
  const plugin = ctx.plugin(worldPlugin, { ...config, companionName: '小鱼', life: true, bridge: true, outlets }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 7, 'the bridge and console routes');
  assert.deepEqual(routes.map(route => route.path).sort(), ['/dsh-world/worlds/fish/bridge/say', '/dsh-world/worlds/fish/bridge/compact', '/dsh-world/worlds/fish/console/voice', '/dsh-world/worlds/fish/qq', '/dsh-world/worlds/fish/room', '/dsh-world/worlds/fish', '/dsh-world/worlds'].sort());
  assert.equal((await routeCall(routes, '/dsh-world/worlds/fish/bridge/say', '/dsh-world/worlds/fish/bridge/say', { 'x-dsh-world-token': 'any' }, '{}')).status, 503, 'no bridge before start');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  const bridgeFile = join(root, 'worlds/fish/bridge.json');
  const { origin, token, pid, startedAt, name } = JSON.parse(await readFile(bridgeFile, 'utf8'));
  assert.equal(name, '小鱼'); assert.equal(origin, 'http://127.0.0.1:0'); assert.equal(pid, process.pid); assert.match(token, /^[0-9a-f]{64}$/); assert.ok(Number.isFinite(Date.parse(startedAt)));
  const said = await routeCall(routes, '/dsh-world/worlds/fish/bridge/say', '/dsh-world/worlds/fish/bridge/say', { 'x-dsh-world-token': token }, JSON.stringify({ text: '桌宠上的话' }));
  assert.equal(said.status, 202); assert.equal(said.body.accepted, true); assert.equal(typeof said.body.id, 'string');
  await until(async () => pet.received.length === 1, 'the reply push');
  assert.deepEqual(pet.received, [{ url: '/dsh-pet-7340/broadcast?pet=main&surface=any', body: { text: '在呢', kind: 'reply', name: '小鱼', images: ['http://127.0.0.1:0/m/a.png'] } }]);
  const home = ctx.agents.get(SessionId(homeSessionId!))!; await home.whenIdle(); await ctx.sessions.flush(home.session);
  assert.equal((await routeCall(routes, '/dsh-world/worlds/fish/bridge/say', '/dsh-world/worlds/fish/bridge/say', { 'x-dsh-world-token': 'wrong' }, '{}')).status, 403);
  // The pet is gone: the reply stays in the home and the console says why it did not arrive.
  await writeFile(runningFile, '{}');
  assert.equal((await routeCall(routes, '/dsh-world/worlds/fish/bridge/say', '/dsh-world/worlds/fish/bridge/say', { 'x-dsh-world-token': token }, JSON.stringify({ text: '桌宠上的话，第二句' }))).status, 202);
  // The snapshot is cached for a few seconds, so it is read once, after the reply turn.
  await until(async () => ctx.agents.list().every(agent => agent.status === 'idle'), 'the second reply'); await home.whenIdle(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).health.join('|'), /桌面桌宠没收到小鱼的回复：.*baseUrl/);
  await plugin.dispose();
  assert.ok(!existsSync(bridgeFile)); assert.deepEqual(unregistered.sort(), ['/dsh-world/worlds', '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/bridge/compact', '/dsh-world/worlds/fish/bridge/say', '/dsh-world/worlds/fish/console/voice', '/dsh-world/worlds/fish/qq', '/dsh-world/worlds/fish/room']);
  const archive = createArchiveStore({ ...config, root });
  const records = await archive.readPage({ limit: 20 }).then(page => page.records).finally(() => archive.close());
  assert.deepEqual(records.filter(r => r.role === 'user').map(r => r.content).sort(), ['桌宠上的话', '桌宠上的话，第二句'], 'her partner\'s own words, in memory');
  assert.deepEqual(logged, []); assert.equal(errors.length, 0);
});
test('the independent WeChat module follows the world start/stop lifecycle', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true }); await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: false, wechatEnabled: true }));
  const { routes, unregistered } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const file = join(root, 'worlds/fish/wechat.json');
  assert.equal(existsSync(file), false);
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  await firstWakeDone(ctx, root);
  assert.ok(routes.some(route => route.path === '/dsh-world/worlds/fish/wechat/ask'));
  assert.ok(existsSync(file));
  await consolePost(routes, '/dsh-world/worlds/fish/console/stop');
  assert.equal(existsSync(file), false);
  assert.deepEqual(unregistered, ['/dsh-world/worlds/fish/wechat/ask']);
});

test('the console switch takes the WeChat module down and up again while the world runs, and is remembered', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true }); await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: false, wechatEnabled: true }));
  const { routes, unregistered } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const file = join(root, 'worlds/fish/wechat.json');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  await firstWakeDone(ctx, root);
  assert.ok(existsSync(file));
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.wechat, { available: true, enabled: true, running: true });
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { wechat: false });
  assert.equal(existsSync(file), false, 'switching off removes the connection file');
  assert.deepEqual(unregistered, ['/dsh-world/worlds/fish/wechat/ask']);
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.wechat, { available: true, enabled: false, running: false });
  assert.equal(JSON.parse(await readFile(join(root, 'worlds/fish/world.json'), 'utf8')).wechatEnabled, false);
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { wechat: true });
  assert.ok(existsSync(file), 'switching on brings it back without a restart');
  assert.equal(routes.filter(route => route.path === '/dsh-world/worlds/fish/wechat/ask').length, 1, 'the route is registered again');
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.wechat, { available: true, enabled: true, running: true });
});
test('a configured WeChat module stays off until the console switch is turned on, then starts without a restart', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const file = join(root, 'worlds/fish/wechat.json');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  await firstWakeDone(ctx, root);
  assert.equal(existsSync(file), false, 'configured, but nobody has turned it on');
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.wechat, { available: true, enabled: false, running: false });
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { wechat: true });
  assert.ok(existsSync(file), 'turning it on starts it');
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.wechat, { available: true, enabled: true, running: true });
});
test('the world keeps an opened tool group across turns and closes it on compaction', async t => {
  const requests: GenerateOptions[] = [];
  const calls = [
    { name: 'open_tool_group', args: { group: 'photos' } },
    { name: 'list_photos', args: {} },
  ];
  let capture = false;
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* (request) {
    if (request.purpose === 'compaction') { yield* textResponse('summary'); return; }
    if (!capture) { yield* textResponse('ready'); return; }
    const call = calls[requests.length];
    requests.push(request);
    if (!call || !request.tools?.some(tool => tool.name === call.name)) { yield* textResponse('done'); return; }
    const block = { type: 'tool-call' as const, id: ToolCallId(call.name), name: call.name, arguments: JSON.stringify(call.args) };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  isolateHome(t, root);
  await ctx.plugin(TokenMeter).await();
  await ctx.plugin(ToolFreeCompaction, { auto: false, headroomTokens: 0, maxTokens: 128 }).await();
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true, updateCheck: false });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const world = '/dsh-world/worlds/fish';
  await consolePost(routes, world + '/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  await consolePost(routes, world + '/console/modules', { wechat: true });
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  capture = true;
  home.followup(user('看看相册')); await home.whenIdle();
  home.followup(user('早安')); await home.whenIdle();
  assert.ok(await ctx.compaction.compactNow(home, new AbortController().signal));
  home.followup(user('压缩后再聊聊')); await home.whenIdle();

  const names = (index: number) => requests[index]?.tools?.map(tool => tool.name) ?? [];
  assert.ok(names(0).includes('open_tool_group'), 'the first request exposes the directory');
  assert.ok(names(0).includes('memory_find') && names(0).includes('memory_read'), 'recall is directly available');
  assert.ok(!names(0).includes('list_photos') && !names(0).includes('wechat_history'), 'closed groups stay out of the request');
  assert.ok(names(1).includes('list_photos') && !names(1).includes('wechat_history'), 'only the opened group is added on the next step');
  const photoResult = requests[2]?.messages.find(message => message.role === 'tool' && message.toolCallId === 'list_photos')?.content[0];
  assert.equal(photoResult?.type, 'text', 'the original photo tool runs within that turn');
  assert.deepEqual(JSON.parse(photoResult.text), { photos: [], total: 0, hasMore: false, limit: 20, offset: 0 });
  assert.ok(names(3).includes('open_tool_group') && names(3).includes('list_photos'), 'the opened group stays available across turns before compaction');
  assert.ok(names(4).includes('open_tool_group') && !names(4).includes('list_photos'), 'compaction closes the group for the next fresh span');
  const directory = (index: number) => requests[index]?.tools?.find(tool => tool.name === 'open_tool_group');
  assert.match(directory(4)?.description ?? '', /wechat/);
  await consolePost(routes, world + '/console/modules', { wechat: false });
  home.followup(user('继续聊天')); await home.whenIdle();
  assert.ok(directory(5) && !directory(5)?.description.includes('wechat'), 'disabled modules disappear from the directory');
  assert.equal(errors.length, 0);
});

test('WeChat and QQ can be switched on without channel configuration', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const result = await routeCall(routes, '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ wechat: true }));
  assert.equal(result.status, 200);
  // Her browser and her use of the computer need nothing in the config: only the console's switches, and what this machine has.
  const limits = moduleLimits(), row = (why: string | undefined) => ({ available: !why, ...(why ? { reason: why } : {}), enabled: false, running: false });
  const desktopRow = { ...row(limits.desktop), ...(!limits.desktop && !foregroundSupported() ? { foregroundAvailable: false } : {}) };
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules, { listen: { enabled: false, running: false, checking: false }, wechat: { available: true, enabled: true, running: false }, qq: { available: true, enabled: false, running: false }, telegram: { available: false, enabled: false, running: false }, computer: row(limits.computer), desktop: desktopRow, voice: row(undefined), inbox: { ...row(process.platform === 'win32' ? undefined : '信箱目前只支持 Windows。'), mode: 'blocklist', ignore: [...DEFAULT_INBOX_IGNORE], allow: [], custom: false, told: [] }, foreground: { available: false, enabled: false, running: false }, cottage: { available: false, enabled: false, running: false } });
  assert.equal((await routeCall(routes, '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ qq: true }))).status, 200);
  const worldSettings = JSON.parse(await readFile(join(root, 'worlds/fish/world.json'), 'utf8'));
  assert.equal(worldSettings.wechatEnabled, true);
  assert.equal(worldSettings.qqEnabled, true);
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { wechat: false, qq: false });
  const switchedOff = JSON.parse(await readFile(join(root, 'worlds/fish/world.json'), 'utf8'));
  assert.equal(switchedOff.wechatEnabled, false);
  assert.notEqual(switchedOff.qqEnabled, true);
  const desktopAlone = await routeCall(routes, '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ desktop: true }));
  if (!limits.desktop) {
    assert.equal(desktopAlone.status, 200, 'desktop can be enabled independently even when browser is off');
    const afterDesktop = await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot');
    assert.equal(afterDesktop.modules.desktop.enabled, true);
    assert.equal(afterDesktop.modules.computer.enabled, false);
    await routeCall(routes, '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ desktop: false }));
  } else {
    assert.equal(desktopAlone.status, 400);
    assert.match(JSON.stringify(desktopAlone.body), /电脑使用|Windows/);
  }
  const cottage = await routeCall(routes, '/dsh-world/worlds/fish', '/dsh-world/worlds/fish/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ cottage: true }));
  assert.equal(cottage.status, 400, 'no room package installed: her cottage cannot be switched on');
  assert.match(JSON.stringify(cottage.body), /小屋还没装好/);
});

test('worldPlugin decouples desktop from browser, rolls back failed atomic foreground toggle, and falls back from pure-official CUA (P0-01, P0-02, P1-13)', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  let cuaEnabled = true;
  let released = 0;
  (ctx.reflect as unknown as { provide(k: string, v: unknown, cond: () => boolean): void }).provide('cuaEnabled', true, () => cuaEnabled);
  const providerFiber = ctx.plugin({
    name: 'mock-official-cua-e2e',
    apply(scope: Context) {
      (scope as unknown as { provide(k: string, v: unknown): void }).provide('computerUse', { providerName: 'dsh-cua' });
      (scope as unknown as { provide(k: string, v: unknown): void }).provide('cuaPrograms', { release: async () => { released++; } });
    },
  });
  await providerFiber.await();
  cleanup.push(() => providerFiber.dispose());

  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const world = '/dsh-world/worlds/fish';
  await consolePost(routes, world + '/console/start');
  await firstWakeDone(ctx, root);

  // 1. Atomic { desktop: true, foreground: true } fails on non-Windows and rolls back desktop.enabled cleanly (P1-13).
  if (process.platform !== 'win32') {
    const failedFg = await routeCall(routes, world, world + '/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ desktop: true, foreground: true }));
    assert.equal(failedFg.status, 400);
    const snapAfterFail = await consoleGet(routes, world + '/console/snapshot');
    assert.equal(snapAfterFail.modules.desktop.enabled, false, 'failed atomic foreground toggle rolls desktop back to off');
  }

  // 2. Pure-official desktop mode works with browser completely OFF (P0-01), and turning desktop off releases cuaPrograms.
  const onOfficial = await routeCall(routes, world, world + '/console/modules', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ desktop: true }));
  assert.equal(onOfficial.status, 200);
  const snapOfficial = await consoleGet(routes, world + '/console/snapshot');
  assert.equal(snapOfficial.modules.computer.enabled, false);
  assert.equal(snapOfficial.modules.desktop.enabled, true);
  assert.equal(snapOfficial.modules.desktop.running, true);
  assert.equal(snapOfficial.modules.desktop.backend, 'official');

  await consolePost(routes, world + '/console/modules', { desktop: false });
  await until(async () => released >= 1, 'official CUA released on console switch off');
  await consolePost(routes, world + '/console/modules', { desktop: true });

  // 3. Turning official CUA OFF falls back cleanly to built-in desktop on supported hosts (P0-02).
  cuaEnabled = false;
  (ctx.reflect as unknown as { notify(keys: string[]): void }).notify(['cuaEnabled']);
  await providerFiber.dispose();
  const builtinAvailable = desktopSupported();
  const expectedBackend = builtinAvailable ? 'builtin' : undefined;
  await until(async () => {
    const snapshot = await consoleGet(routes, world + '/console/snapshot');
    return snapshot.modules.desktop.backend === expectedBackend;
  }, 'official fallback');
  const snapFallback = await consoleGet(routes, world + '/console/snapshot');
  assert.equal(snapFallback.modules.desktop.running, builtinAvailable);
  assert.equal(snapFallback.modules.computer.enabled, false);
  await consolePost(routes, world + '/console/modules', { desktop: false });
});

test('the console runs and configures the inbox independently of the desktop', { skip: process.platform !== 'win32' }, async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const world = '/dsh-world/worlds/fish';
  await consolePost(routes, world + '/console/start');
  await firstWakeDone(ctx, root);
  await consolePost(routes, world + '/console/inbox', { mode: 'allowlist', allow: ['OUTLOOK.exe'] });
  await consolePost(routes, world + '/console/modules', { inbox: true });
  const modules = async () => (await consoleGet(routes, world + '/console/snapshot')).modules;
  const on = await modules();
  assert.deepEqual([on.inbox.enabled, on.inbox.running, on.inbox.allow, on.inbox.mode, on.computer.running, on.desktop.running],
    [true, true, ['OUTLOOK.exe'], 'allowlist', false, false]);
  await consolePost(routes, world + '/console/modules', { desktop: false, computer: false });
  assert.equal((await modules()).inbox.running, true);
  await consolePost(routes, world + '/console/modules', { inbox: false });
  assert.equal((await modules()).inbox.running, false);
  assert.deepEqual((await modules()).inbox.allow, ['OUTLOOK.exe']);
});

test('with the room installed in the profile, her cottage is switched on from the console: she gets one cottage tool and her room is kept', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  // Where the console's install leaves it: in the profile's own node_modules.
  await mkdir(join(root, 'node_modules'), { recursive: true });
  symlinkSync(fileURLToPath(new URL('../packages/dsh-world-room/', import.meta.url)), join(root, 'node_modules', 'dsh-world-room'), 'junction');
  ctx.provide('profileContext', { dir: root });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true }); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const world = '/dsh-world/worlds/fish';
  assert.deepEqual((await consoleGet(routes, world + '/console/snapshot')).modules.cottage, { available: true, enabled: false, running: false }, 'off until someone turns it on');
  await consolePost(routes, world + '/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  const toolNames = (request: GenerateOptions) => request.tools?.map(tool => tool.name) ?? [];
  assert.ok(!toolNames(requests.at(-1)!).includes('cottage'));
  assert.equal(existsSync(join(root, 'worlds/fish/cottage.json')), false, 'nothing is written while it is off');

  await consolePost(routes, world + '/console/modules', { cottage: true });
  const snapshot = await consoleGet(routes, world + '/console/snapshot');
  assert.deepEqual(snapshot.modules.cottage, { available: true, enabled: true, running: true });
  assert.equal(snapshot.room.life.at, 'room');
  const kept = JSON.parse(await readFile(join(root, 'worlds/fish/cottage.json'), 'utf8'));
  assert.equal(kept.seed, snapshot.room.life.seed, 'her own seed, shown to the page');
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  home.followup(user('去厨房看看')); await home.whenIdle();
  assert.equal(toolNames(requests.at(-1)!).filter(name => name === 'cottage').length, 1, 'one tool, however much the cottage holds');
  await consolePost(routes, world + '/console/cottage/weather', { weather: 'rain' });
  assert.equal((await consoleGet(routes, world + '/console/snapshot')).room.life.weather.kind, 'rain');
  assert.equal(JSON.parse(await readFile(join(root, 'worlds/fish/cottage.json'), 'utf8')).weather.kind, 'rain', 'the weather is kept with her cottage');
  assert.deepEqual(snapshot.room.weathers.at(-1), ['simulated', '自动模拟']);
  await consolePost(routes, world + '/console/cottage/weather', { weather: 'simulated' });
  const automatic = (await consoleGet(routes, world + '/console/snapshot')).room.life;
  assert.equal(automatic.weatherMode, 'simulated');
  assert.ok(['sunny', 'cloudy', 'rain'].includes(automatic.weather.kind));
  await consolePost(routes, world + '/console/cottage/weather', { weather: automatic.weather.kind });
  const manual = (await consoleGet(routes, world + '/console/snapshot')).room.life;
  assert.equal(manual.weatherMode, undefined);
  assert.deepEqual(manual.weather, automatic.weather);

  const path = join(root, 'worlds/fish/cottage.json');
  await rename(path, path + '.saved');
  await mkdir(path);
  const failed = await routeCall(routes, world, world + '/console/cottage/weather', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ weather: 'simulated' }));
  assert.equal(failed.status, 400);
  assert.match(JSON.stringify(failed.body), /天气存档失败/);
  assert.equal((await consoleGet(routes, world + '/console/snapshot')).room.life.weatherMode, undefined);
  await rmdir(path);
  await rename(path + '.saved', path);

  await consolePost(routes, world + '/console/modules', { cottage: false });
  assert.deepEqual((await consoleGet(routes, world + '/console/snapshot')).modules.cottage, { available: true, enabled: false, running: false });
  home.followup(user('还在吗')); await home.whenIdle();
  assert.ok(!toolNames(requests.at(-1)!).includes('cottage'), 'switched off: the tool goes with it');
  assert.ok(existsSync(join(root, 'worlds/fish/cottage.json')), 'her room is kept for the next time it is on');
  const refused = await routeCall(routes, world, world + '/console/cottage/weather', { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ weather: 'sunny' }));
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(refused.body), /我还没住进小屋/);
});

test('QQ stays off until switched on; the off switch survives world restart and plugin reload, and re-enabling opens one connection', async t => {
  const { ctx, root, cleanup, errors } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(resolve)));
  let connections = 0;
  server.on('connection', () => { connections++; });
  const port = (server.address() as AddressInfo).port;
  const { routes } = provideLifeHost(ctx);
  const options = { ...config, life: true, qqNative: { wsUrl: `ws://127.0.0.1:${port}` } };
  let plugin = ctx.plugin(worldPlugin, options); cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start'); await firstWakeDone(ctx, root);
  assert.equal(connections, 0, 'the config only allows QQ; the console switches it on');
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { qq: true });
  await until(async () => connections === 1, 'QQ connected');
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { qq: false });
  assert.equal('qqEnabled' in JSON.parse(await readFile(join(root, 'worlds/fish/world.json'), 'utf8')), false);
  await consolePost(routes, '/dsh-world/worlds/fish/console/stop');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const off = { available: true, enabled: false, running: false };
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.qq, off);
  // Starting again greets her; a reload in the middle of that turn would block its request, which is not what this test is about.
  await until(async () => (await readFile(join(root, 'worlds/fish/life/wakes.jsonl'), 'utf8')).includes('"source":"return"'), 'the return greeting');
  for (const agent of ctx.agents.list()) await agent.whenIdle();
  await plugin.dispose();
  plugin = ctx.plugin(worldPlugin, options); await plugin.await();
  await until(async () => routes.length === 5, 'reloaded console');
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.qq, off);
  assert.equal(connections, 1, 'neither restart may silently reconnect a disabled channel');
  await consolePost(routes, '/dsh-world/worlds/fish/console/modules', { qq: true });
  await until(async () => connections === 2, 'QQ re-enabled');
  assert.deepEqual((await consoleGet(routes, '/dsh-world/worlds/fish/console/snapshot')).modules.qq, { available: true, enabled: true, running: true });
  assert.equal(errors.length, 0);
});

test('QQ owner mode uses the current explicit owner and never promotes the first allowed private chat', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(resolve)));
  let wire: WebSocket | undefined;
  server.on('connection', socket => {
    wire = socket;
    socket.on('message', raw => {
      const { echo } = JSON.parse(String(raw));
      socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 99 }, echo }));
    });
  });
  const { routes } = provideLifeHost(ctx);
  const world = '/dsh-world/worlds/fish';
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true, qqNative: {
    wsUrl: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    allowPrivate: ['100', '200'], batchQuietMs: 0, forwardOwn: false, bindHomeSession: 'owner',
  } });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length === 5, 'console');
  await consolePost(routes, world + '/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  assert.ok(homeSessionId);
  await consolePost(routes, world + '/console/modules', { qq: true });
  await until(async () => wire !== undefined, 'QQ connected');
  let id = 1000;
  async function sessionFor(sender: number, message: string) {
    const start = requests.length;
    wire!.send(JSON.stringify({ time: Math.floor(Date.now() / 1000), self_id: 9, post_type: 'message',
      message_type: 'private', sub_type: 'friend', message_id: id++, user_id: sender, message,
      sender: { user_id: sender, nickname: String(sender) } }));
    const matching = () => requests.slice(start).find(request => textOf(request).includes(message));
    await until(async () => matching() !== undefined, message);
    return matching()!.sessionId;
  }
  assert.notEqual(await sessionFor(100, '没有设置主人的私聊'), homeSessionId);
  const setOwner = async (ownerQQ: string) => {
    const result = await routeCall(routes, world + '/qq', world + '/qq/native',
      { 'x-dsh-world': '1', 'content-type': 'application/json' }, JSON.stringify({ ownerQQ }));
    assert.equal(result.status, 200);
  };
  await setOwner('100');
  assert.equal(await sessionFor(100, '最初的主人私聊'), homeSessionId);
  await setOwner('200');
  assert.notEqual(await sessionFor(100, '原主人已更换'), homeSessionId);
  assert.equal(await sessionFor(200, '新的主人私聊'), homeSessionId);
});

test('the bridge is off by default and the config still accepts older outlet kinds', () => {
  const parsed = worldPlugin.Config(config);
  assert.equal(parsed.archiveScope, 'workspace');
  assert.equal(worldPlugin.Config({ ...config, archiveScope: 'world' } as never).archiveScope, 'workspace');
  assert.throws(() => worldPlugin.Config({ ...config, archiveScope: 'all' } as never));
  assert.equal(worldPlugin.Config.dict!.archiveScope.list!.filter(choice => !choice.meta.hidden).length, 2);
  assert.deepEqual(parsed.outlets, []); assert.equal(parsed.bridge, false);
  const outlets = [{ name: '桌面应用', urlFile: 'C:/app/running.json', path: '/hook', kinds: ['reply', 'reach'] }, { name: '网页', url: '{origin}/x' }];
  assert.deepEqual(worldPlugin.Config({ ...config, outlets } as never).outlets, [outlets[0], { ...outlets[1], kinds: [] }], 'no kinds is an empty list, read as every kind');
  assert.throws(() => worldPlugin.Config({ ...config, outlets: [{ url: 'http://x' }] } as never), /name/);
  assert.throws(() => worldPlugin.Config({ ...config, outlets: [{ name: 'x', kinds: ['shout'] }] } as never), /shout/);
});
test('the config validates fallbackWakeTime as HH:MM and defaults to 09:00', () => {
  for (const bad of ['25:00', '9am', '24:00', '09:60', '9:00', '']) assert.throws(() => worldPlugin.Config({ ...config, fallbackWakeTime: bad }), /fallbackWakeTime/);
  assert.equal(worldPlugin.Config({ ...config, fallbackWakeTime: '00:00' }).fallbackWakeTime, '00:00');
  assert.equal(worldPlugin.Config({ ...config, fallbackWakeTime: '23:59' }).fallbackWakeTime, '23:59');
  assert.equal(worldPlugin.Config(config).fallbackWakeTime, '09:00');
  assert.doesNotThrow(() => worldPlugin.Config({ ...config, fallbackWakeMinutes: 60 }));
});

test('a running world whose workspace service starts later still reads her sessions once it is up', async t => {
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () { yield* textResponse('reply'); });
  isolateHome(t, root);
  const handle = await ctx.agents.create({ sessionId: SessionId('earlier'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('said before the plugin loaded')); await handle.agent.whenIdle();
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: true }));
  const logged = captureErrors(ctx);
  const plugin = ctx.plugin(worldPlugin, config); cleanup.push(() => plugin.dispose());
  await plugin.await();
  await ctx.plugin({ name: 'workspace-registry', apply: (c: Context) => {
    c.provide('workspaceRegistry', { list: () => [{ path: join(root, 'worlds/fish/room'), sessionIds: ['earlier'] }] });
  } }).await();
  await until(async () => {
    const archive = createArchiveStore({ ...config, root });
    try { return (await archive.readPage({ limit: 10 })).records.some(r => r.content === 'said before the plugin loaded'); } finally { archive.close(); }
  }, 'the earlier session to be archived');
  assert.deepEqual(logged, []); assert.equal(errors.length, 0);
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('an existing world session gets its prompt and persona while startup archive catch-up is pending', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('reply'); });
  isolateHome(t, root);
  const worldDir = join(root, 'worlds/fish');
  const room = join(worldDir, 'room');
  await mkdir(room, { recursive: true });
  await writeFile(join(worldDir, 'world.json'), '{"running":true}');
  await writeFile(join(worldDir, 'persona.md'), '## 她是谁\nSTARTUP_PERSONA');
  const { agent } = await ctx.agents.create({ sessionId: SessionId('already-open'), meta: { agentPreset: config.agentPreset, cwd: room }, agentOptions: { provider: 'test', model: 'test' } });
  ctx.provide('workspaceRegistry', { list: () => [{ path: room, sessionIds: [agent.id] }] });
  const list = ctx.sessionPersistence.list.bind(ctx.sessionPersistence);
  const listed = deferred<void>(), release = deferred<void>();
  t.mock.method(ctx.sessionPersistence, 'list', async () => { listed.resolve(); await release.promise; return list(); });
  const plugin = ctx.plugin(worldPlugin, { ...config, life: false });
  cleanup.push(() => plugin.dispose());
  try {
    await listed.promise;
    await plugin.await();
    agent.followup(user('first while startup runs'));
    await agent.whenIdle();
    assert.equal(requests.length, 1);
    assert.match(textOf(requests[0]!), /# 我的世界/);
    assert.match(textOf(requests[0]!), /STARTUP_PERSONA/);
  } finally { release.resolve(); }
});

test('unloading cancels startup catch-up before the host inventory returns and permits reloading', async t => {
  const { ctx, root } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), '{"running":true}');
  const listed = deferred<AbortSignal | undefined>();
  const release = deferred<void>();
  let calls = 0;
  t.mock.method(ctx.sessionPersistence, 'list', async ({ signal }: Parameters<typeof ctx.sessionPersistence.list>[0] = {}) => {
    if (++calls === 1) { listed.resolve(signal); await release.promise; }
    return [];
  });
  const logged = captureErrors(ctx);
  const plugin = ctx.plugin(worldPlugin, config);
  const signal = await listed.promise;
  const disposing = plugin.dispose();
  try {
    assert.equal(await Promise.race([disposing.then(() => 'disposed'), nextImmediate('pending')]), 'disposed');
    assert.equal(signal?.aborted, true, 'the host also receives cancellation');
    const reloaded = ctx.plugin(worldPlugin, config);
    try { await reloaded.await(); } finally { await reloaded.dispose(); }
  } finally { release.resolve(); await disposing; }
  await nextImmediate();
  assert.deepEqual(logged, []);
});

test('a running world finishes plugin setup and can stop while home restoration waits on the host', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), '{"running":true}');
  const { routes } = provideLifeHost(ctx);
  const registry = ctx.get('workspaceRegistry') as { create(path: string, title: string): Promise<unknown> };
  const create = registry.create.bind(registry);
  const entered = deferred<void>();
  const release = deferred<void>();
  t.mock.method(registry, 'create', async (path: string, title: string) => { entered.resolve(); await release.promise; return create(path, title); });
  const injection = deferred<{ await(): Promise<unknown> }>();
  ctx.on('internal/plugin', fiber => { if ('sessionController' in fiber.inject) injection.resolve(fiber); });
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose());
  try {
    await entered.promise;
    const fiber = await injection.promise;
    assert.equal(await Promise.race([fiber.await().then(() => true), nextImmediate(false)]), true, 'host setup waits for plugin initialization');
    const stopped = consolePost(routes, '/dsh-world/worlds/fish/console/stop');
    assert.equal(await Promise.race([stopped.then(() => true), nextImmediate(false)]), true, 'stop can run before the host returns');
  } finally { release.resolve(); }
  await nextImmediate();
  assert.equal(ctx.agents.list().length, 0, 'the old startup must not create a home after stop');
});

test('a running world with appReady restores the life line after host boot', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), '{"running":true}');
  const ready = deferred<() => void>();
  ctx.provide('appReady', { onReady(listener: () => void) { ready.resolve(listener); return () => {}; } });
  const { routes, workspaces } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true, replaceCompaction: false });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  const onReady = await ready.promise;
  await nextImmediate();
  assert.ok(routes.some(route => route.path === '/dsh-world/worlds/fish'));
  assert.equal(workspaces.size, 0, 'the host has not signaled readiness');
  onReady();
  const { homeSessionId } = await firstWakeDone(ctx, root);
  assert.ok(homeSessionId, 'the saved running world resumed automatically');
});

test('a desktop preset is not copied to enable compaction on a clean profile', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const file = join(root, 'cordis.patch.yml');
  await writeFile(file, '[]\n');
  ctx.provide('profileContext', { dir: root });
  const inherited = { id: config.agentPreset, plugins: [{ name: '@deepseek-ai/dsh-compaction-basic' }] };
  const entry = { options: { name: '@deepseek-ai/dsh-agent-preset', config: inherited } };
  let edits = 0;
  ctx.provide('configEditor', { entries: () => [entry], configuration: () => [{ entry, inherited, override: {} }], edit: async () => { edits++; } });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, config); cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length > 0, 'console');
  await nextImmediate();
  assert.equal(edits, 0);
  assert.equal(await readFile(file, 'utf8'), '[]\n');
});

test('a host with session presets does not rewrite the profile when its config editor is unavailable', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const file = join(root, 'cordis.patch.yml');
  const original = '- id: preset-companion\n  config:\n    plugins:\n      - name: "@deepseek-ai/dsh-compaction-basic"\n';
  await writeFile(file, original);
  ctx.provide('profileContext', { dir: root });
  ctx.provide('agentPresets', {});
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, config); cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length > 0, 'console');
  await nextImmediate();
  assert.equal(await readFile(file, 'utf8'), original);
});

test('the console can see and restore a legacy compaction preset override while the world is stopped', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const file = join(root, 'cordis.patch.yml');
  const original = 'existing profile patch';
  await writeFile(file, original);
  ctx.provide('profileContext', { dir: root });
  const inherited = { id: config.agentPreset, plugins: [{ name: '@deepseek-ai/dsh-compaction-basic' }, { name: 'new-stock-tool' }] };
  let override: unknown = { id: config.agentPreset, plugins: [{ name: 'dsh-world/compaction' }, { name: 'custom-tool' }] };
  const entry = { options: { name: '@deepseek-ai/dsh-agent-preset', config: override } };
  ctx.provide('configEditor', {
    entries: () => [entry], configuration: () => [{ entry, inherited, override }],
    edit: async (target: typeof entry, change: (raw: unknown, base: unknown) => unknown) => {
      assert.equal(target, entry);
      entry.options.config = change(override, inherited);
      assert.deepEqual(entry.options.config, inherited);
      override = {};
      await writeFile(file, 'DSH removed the override');
    },
  });
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, replaceCompaction: false }); cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length > 0, 'console');
  const url = '/dsh-world/worlds/fish/console/';
  const before = await consoleGet(routes, url + 'snapshot');
  assert.equal(before.running, false);
  assert.deepEqual(before.compactionPreset, { preset: config.agentPreset, canRestore: true });
  await consolePost(routes, url + 'restore-compaction-preset');
  assert.equal((await consoleGet(routes, url + 'snapshot')).compactionPreset, null);
  const backups = (await readdir(root)).filter(name => name.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(join(root, backups[0]!), 'utf8'), original);
});

test('a session deleted from the host does not stop the world from starting, and what it archived stays', async t => {
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () { yield* textResponse('reply'); });
  isolateHome(t, root);
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: true }));
  const seed = createArchiveStore({ ...config, root });
  await seed.commitRecords([record('kept', { sourceSessionId: 'deleted', content: 'archived before deletion' })], { sessionId: SessionId('deleted'), nextSeq: 5, turn: 1 });
  seed.close();
  ctx.provide('workspaceRegistry', { list: () => [{ path: join(root, 'worlds/fish/room'), sessionIds: ['deleted'] }] });
  const plugin = ctx.plugin(worldPlugin, config); cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => {
    const archive = createArchiveStore({ ...config, root });
    try { return archive.sourcePage('').length === 0; } finally { archive.close(); }
  }, 'the deleted session progress to be removed');
  await plugin.dispose();
  assert.equal(errors.length, 0);
  const archive = createArchiveStore({ ...config, root });
  const records = await archive.readPage({ limit: 10 }).then(page => page.records).finally(() => archive.close());
  assert.deepEqual(records.map(r => r.content), ['archived before deletion']);
  const after = createArchiveStore({ ...config, root });
  try { assert.deepEqual(after.sourcePage(''), [], 'nothing left to resume for a deleted session'); } finally { after.close(); }
});
test('a session only archived in the host keeps its resume point', async t => {
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () { yield* textResponse('reply'); });
  isolateHome(t, root);
  const handle = await ctx.agents.create({ sessionId: SessionId('shelved'), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } });
  handle.agent.followup(user('still stored')); await handle.agent.whenIdle();
  await mkdir(join(root, 'worlds/fish'), { recursive: true });
  await writeFile(join(root, 'worlds/fish/world.json'), JSON.stringify({ running: true }));
  const seed = createArchiveStore({ ...config, root });
  await seed.commitRecords([], { sessionId: SessionId('shelved'), nextSeq: 1, turn: 1 }); seed.close();
  ctx.provide('workspaceRegistry', { archivedSessionIds: ['shelved'], list: () => [{ path: join(root, 'worlds/fish/room'), sessionIds: ['shelved'] }] });
  const plugin = ctx.plugin(worldPlugin, config); cleanup.push(() => plugin.dispose());
  await plugin.await();
  await plugin.dispose();
  assert.equal(errors.length, 0);
  const after = createArchiveStore({ ...config, root });
  try { assert.deepEqual(after.sourcePage(''), ['shelved']); } finally { after.close(); }
});
test('pure review turns skip archiving assistant text while alarm turns and partner-interrupted reviews keep theirs across replays', async t => {
  let step = 0;
  let reachedTool!: () => void;
  const atTool = new Promise<void>(resolve => { reachedTool = resolve; });
  let releaseTool!: () => void;
  const holdTool = new Promise<void>(resolve => { releaseTool = resolve; });
  const { ctx, root, cleanup, errors } = await hostFixture(t, async function* () {
    step++;
    if (step === 3) {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: '先翻一下' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '先翻一下' } };
      const call = { type: 'tool-call' as const, id: ToolCallId('c1'), name: 'pause_review', arguments: '{}' };
      yield { type: 'block-start', index: 1, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 1, id: call.id, name: call.name, argumentsDelta: call.arguments };
      yield { type: 'block-end', index: 1, block: call };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield* textResponse(`reply-${step}`);
  });
  ctx.tools.register(defineTool({ name: 'pause_review', description: 'pause', parameters: {}, output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] }, execute: async () => { reachedTool(); await holdTool; return 'ok'; } }));
  let store = createArchiveStore({ ...config, root });
  let world = createWorldRuntime(ctx, config, store);
  await world.start();
  const closed = { done: false };
  cleanup.push(async () => { if (!closed.done) { await world.stop(); store.close(); } });
  const options = { provider: 'test', model: 'test' };
  const homeHandle = await ctx.agents.create({ sessionId: SessionId('home'), meta: { agentPreset: 'companion' }, agentOptions: options });
  const home = homeHandle.agent;

  // 1. Normal alarm wake: proactive assistant reply is archived.
  home.followup(createUserMessage({ source: { kind: 'dsh-world-life', alarmWake: true }, content: [{ type: 'text', text: '【我的时间】早上了' }] }));
  await home.whenIdle(); await world.flush();
  assert.deepEqual((await store.readPage({ limit: 10 })).records.map(r => [r.role, r.content]), [['assistant', 'reply-1']]);

  // 2. Pure review wake: closing monologue is skipped.
  home.followup(createUserMessage({ source: { kind: 'dsh-world-life', reviewWake: true }, content: [{ type: 'text', text: '【我的时间】回顾一下' }] }));
  await home.whenIdle(); await world.flush();
  assert.deepEqual((await store.readPage({ limit: 10 })).records.map(r => [r.role, r.content]), [['assistant', 'reply-1']]);

  // 3. Review wake interrupted mid-turn by partner: pre-partner step stays skipped; partner message + post-partner reply are archived.
  home.followup(createUserMessage({ source: { kind: 'dsh-world-life', reviewWake: true }, content: [{ type: 'text', text: '【我的时间】再回顾' }] }));
  await atTool;
  home.steer(user('还没睡呀？'));
  releaseTool();
  await home.whenIdle(); await world.flush();
  const live = (await store.readPage({ limit: 10 })).records.map(r => [r.role, r.content]);
  assert.deepEqual(live, [['assistant', 'reply-4'], ['user', '还没睡呀？'], ['assistant', 'reply-1']]);

  // 4. Restart mid-review: persisted turnFlags=1 survives across restart and still skips the subsequent assistant message.
  const seq0 = home.session.seq;
  await homeHandle.dispose();
  await world.stop();
  const log = await ctx.sessionPersistence.open(SessionId('home'), 'write');
  const nextTurn = 4;
  await log.append([
    { type: 'turn/start', seq: SessionSeq(seq0), time: Date.now(), data: { turn: nextTurn } },
    { type: 'user/message', seq: SessionSeq(seq0 + 1), time: Date.now(), surfaceOp: 'append', data: createUserMessage({ source: { kind: 'dsh-world-life', reviewWake: true }, content: [{ type: 'text', text: '【我的时间】重启前回顾' }] }) },
  ]);
  await log.flush(); await log.close();
  world = createWorldRuntime(ctx, config, store); await world.start(); await world.flush(); await world.stop();
  assert.equal(store.progress('home').turnFlags, 1);
  const log2 = await ctx.sessionPersistence.open(SessionId('home'), 'write');
  await log2.append([
    { type: 'assistant/message', seq: SessionSeq(seq0 + 2), time: Date.now(), surfaceOp: 'append', data: { turn: nextTurn, step: 1, message: { role: 'assistant', id: 'm-replay-skip' as never, source: { kind: 'model', provider: 'test', model: 'test' }, content: [{ type: 'text', text: '重启后回顾独白' }] }, stream: [] } },
    { type: 'turn/end', seq: SessionSeq(seq0 + 3), time: Date.now(), data: { turn: nextTurn, reason: { kind: 'completed' } } },
  ]);
  await log2.flush(); await log2.close();
  world = createWorldRuntime(ctx, config, store); await world.start(); await world.flush();
  assert.deepEqual((await store.readPage({ limit: 10 })).records.map(r => [r.role, r.content]), live);
  closed.done = true; await world.stop(); store.close();
  assert.equal(errors.length, 0);
});

test('CfC observation follows the existing World console lifecycle without adding model context', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) { requests.push(request); yield* textResponse('reply'); });
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true, cfc: { experimental: true, enabled: true, observeOnly: true, moodPrompt: true } });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length === 5, 'the console route');
  const file = join(root, 'worlds/fish/cfc/state.json');
  assert.equal(existsSync(file), false);

  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  home.followup(user('真实的房间输入')); await home.whenIdle();
  assert.equal(requests.some(request => textOf(request).includes('【此刻心境】')), false);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).checkpoint.stoppedAt, undefined);

  await consolePost(routes, '/dsh-world/worlds/fish/console/stop');
  const stopped = await readFile(file, 'utf8');
  assert.ok(JSON.parse(stopped).checkpoint.stoppedAt.ts.endsWith('+09:00'));
  home.followup(user('世界停止后不写 CfC')); await home.whenIdle();
  assert.equal(await readFile(file, 'utf8'), stopped);
});

test('CfC native room writes exactly one pulse from a real private final DSH turn, never archives its role envelope', async t => {
  const privateMarker = 'PRIVATE-CFC-INTEGRATION-NOT-VISIBLE';
  let chatPrivateCalls = 0;
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    const prompt = textOf(request);
    if (prompt.includes('JSON Schema:') && prompt.includes('innerVoice')) {
      assert.equal(request.tools?.length ?? 0, 0);
      if (prompt.includes('本轮对方说')) {
        chatPrivateCalls++;
        yield* textResponse(JSON.stringify({ innerVoice: privateMarker, reachLevel: 2, vLevel: 0, aLevel: 0 }));
      } else {
        yield* textResponse(JSON.stringify({ innerVoice: '刚醒来打个招呼。', reachLevel: 0, vLevel: 0, aLevel: 0 }));
      }
      return;
    }
    yield* textResponse('公开的房间答复');
  });
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const publicChunks: string[] = [];
  ctx.on('llm/stream', async function* (_request, next) {
    for await (const chunk of next()) { publicChunks.push(JSON.stringify(chunk)); yield chunk; }
  }, { prepend: true });
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true, cfc: {
    experimental: true, enabled: true, observeOnly: false, innerVoice: true, moodPrompt: true,
    privateRoute: { provider: 'test', model: 'test', audited: true, finalOnly: true },
  } });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length === 5, 'the console route with CfC lane');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  const file = join(root, 'worlds/fish/cfc/state.json');
  home.followup(user('这句话只应该出现一个角色回合。'));
  await home.whenIdle();
  await ctx.sessions.flush(home.session);
  await until(async () => {
    try {
      const state = JSON.parse(await readFile(file, 'utf8'));
      return chatPrivateCalls === 1 && Boolean(state.waitingSince);
    } catch { return false; }
  }, 'post-turn CfC observation to commit');
  assert.equal(chatPrivateCalls, 1);
  assert.ok(publicChunks.join('').includes('公开的房间答复'));
  assert.ok(!publicChunks.join('').includes(privateMarker));
  const rawState = await readFile(file, 'utf8');
  const state = JSON.parse(rawState);
  assert.equal(state.pending.length, 0);
  assert.ok(state.waitingSince);
  assert.equal(state.checkpoint.afterEvent.reply_expectation, undefined);
  assert.ok(!rawState.includes(privateMarker));
  assert.ok(!JSON.stringify(home.session.snapshotEvents(SessionLogOffset(0), SessionLogOffset(home.session.seq))).includes(privateMarker));
});

test('hot-disabling VA-CfC withdraws an already queued cfc trigger without calling the ordinary model', async t => {
  const seenPrompts: string[] = [];
  const { ctx, root, cleanup } = await hostFixture(t, async function* (request) {
    seenPrompts.push(textOf(request));
    yield* textResponse('ordinary');
  });
  isolateHome(t, root);
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true, cfc: {
    experimental: true, enabled: true, observeOnly: false, innerVoice: true, moodPrompt: true, proactive: true,
    privateRoute: { provider: 'test', model: 'test', audited: true, finalOnly: true },
  } });
  cleanup.push(() => plugin.dispose());
  await plugin.await();
  await until(async () => routes.length === 5, 'the console route for trigger guard');
  await consolePost(routes, '/dsh-world/worlds/fish/console/start');
  const { homeSessionId } = await firstWakeDone(ctx, root);
  seenPrompts.length = 0;

  // Toggle VA-CfC off via console while a proactive trigger message is dispatched to the home session.
  await consolePost(routes, '/dsh-world/worlds/fish/console/cfc/toggle', { enabled: false });
  const home = ctx.agents.get(SessionId(homeSessionId!))!;
  const secretTrigger = 'QUEUED-PROACTIVE-TRIGGER-MUST-BE-WITHDRAWN';
  home.followup(createUserMessage({
    source: { kind: 'dsh-world-cfc-trigger', worldId: 'fish', sessionId: homeSessionId!, triggerId: 'trig-1' },
    content: [{ type: 'text', text: secretTrigger }],
  }));
  await home.whenIdle();
  assert.equal(seenPrompts.some(p => p.includes(secretTrigger)), false);
});

test('balcony port is independently saved and visible while the world is stopped', async t => {
  const { ctx, root, cleanup } = await hostFixture(t, () => textResponse('reply'));
  isolateHome(t, root);
  const worldDir = join(root, 'worlds/fish');
  await mkdir(worldDir, { recursive: true });
  await writeFile(join(worldDir, 'world.json'), JSON.stringify({ running: false }));
  await writeFile(join(worldDir, 'qq-native.json'), JSON.stringify({ bridge: { port: 17790 } }));
  const { routes } = provideLifeHost(ctx);
  const plugin = ctx.plugin(worldPlugin, { ...config, life: true });
  cleanup.push(() => plugin.dispose()); await plugin.await();
  await until(async () => routes.length === 5, 'console');
  const base = '/dsh-world/worlds/fish/console/';
  const view = async () => await consoleGet(routes, base + 'snapshot');
  assert.equal((await view()).balconyPort, 17790);
  assert.equal((await view()).balcony, null);
  await consolePost(routes, base + 'bridge', { port: 17791 });
  assert.equal((await view()).balconyPort, 17791);
  await consolePost(routes, base + 'bridge', { port: 0 });
  assert.equal((await view()).balconyPort, 0);
  assert.equal(JSON.parse(await readFile(join(worldDir, 'world.json'), 'utf8')).balconyPort, 0);
});
