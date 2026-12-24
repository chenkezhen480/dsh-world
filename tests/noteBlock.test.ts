import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, mountCompaction, textResponse } from './hostFixture.ts';
import { createMemory } from 'dsh-world-core/internal/memory';
import { createNotes } from 'dsh-world-core/internal/notes';
import { createWorldRuntime } from 'dsh-world-core/internal/runtime';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { GROUP_PRIVACY } from 'dsh-world-core/internal/history';
import { record } from './fixtures.ts';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const kinds = (request: GenerateOptions) => request.messages.map(m => m.source?.kind as string | undefined);
const textOf = (message: GenerateOptions['messages'][number]) => message.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('');
const recall = (request: GenerateOptions) => request.messages.filter(m => m.source?.kind === 'dsh-world-history');
const block = (request: GenerateOptions) => recall(request).map(textOf).join('\n');
function hostTime(ctx: Context) {
  ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    return decision.kind === 'reject' ? decision : { ...decision, messages: [...decision.messages, createUserMessage({ source: { kind: 'time-context' } as never, content: [{ type: 'text', text: 'Time sampled by host' }] })] };
  }, { prepend: true });
}
async function* toolCall(name: string, args: unknown, id: string): AsyncIterable<StreamChunk> {
  const call = { type: 'tool-call' as const, id: ToolCallId(id), name, arguments: JSON.stringify(args) };
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id: call.id, name, argumentsDelta: call.arguments };
  yield { type: 'block-end', index: 0, block: call };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

async function world(t: test.TestContext, places: number | { notes: number; turns: number }, calls: { name: string; args: unknown }[] = [], alarmState?: () => string | undefined) {
  const requests: { session: string; request: GenerateOptions }[] = [];
  const fixture = await hostFixture(t, async function* (request) {
    const session = String((request as { sessionId?: string }).sessionId ?? '');
    requests.push({ session, request });
    const call = session === 'home' ? calls.shift() : undefined;
    if (call) { yield* toolCall(call.name, call.args, `call-${requests.length}`); return; }
    yield* textResponse('嗯');
  });
  hostTime(fixture.ctx);
  const store = createArchiveStore({ ...config, root: fixture.root });
  const file = join(fixture.root, 'note.md');
  const notes = createNotes({ file, timeZone: config.timeZone, retire: lines => store.retireNotes(lines) });
  const wikiDir = join(fixture.root, '认识'); await mkdir(wikiDir);
  const memory = createMemory({ store: store.memory, timeZone: config.timeZone, sources: { wikiDir }, visible: () => true });
  const runtime = createWorldRuntime(fixture.ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home', memory, notes, ...(alarmState ? { alarmState } : {}) }, () => places);
  await runtime.start(); fixture.cleanup.push(() => runtime.stop().finally(() => store.close()));
  const open = async (id: string) => (await fixture.ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const say = async (agent: Awaited<ReturnType<typeof open>>, message: UserMessage) => {
    agent.followup(message); await agent.whenIdle(); await fixture.ctx.sessions.flush(agent.session); await runtime.flush();
    return requests.filter(entry => entry.session === agent.session.id).at(-1)!.request;
  };
  return { ...fixture, store, file, wikiDir, open, say, requests };
}

test('her newest notes fill the places the last 20 turns leave; with none, the block is the turns alone', async t => {
  const { file, open, say, errors } = await world(t, 22);
  const before = await say(await open('home'), user('在吗'));
  assert.doesNotMatch(block(before), /【我记着的事】/, 'no notes, no notes part');

  await writeFile(file, Array.from({ length: 5 }, (_, i) => `- 2026-11-0${i + 1} 21:00 第 ${i + 1} 条`).join('\n') + '\n');
  const first = await say(await open('other'), user('早'));
  const text = block(first);
  assert.match(text, /【我记着的事】这是我自己用 note_add 记下的笔记（.*note\.md）最近的 2 条，每条前面是记下的时间。笔记中没有的，就通过 memory_find 去更早的记忆里找找。\n- 2026-11-04 21:00 第 4 条\n- 2026-11-05 21:00 第 5 条/);
  assert.doesNotMatch(text, /第 3 条/, '22 places keep 20 turns, so two notes');
  assert.ok(text.indexOf('这是我最近的聊天记录') < text.indexOf('【我记着的事】'), 'a bridge can drop the turns first');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('a rebuilt memory block uses the two limits independently, including zero', async t => {
  const limits = { notes: 1, turns: 1 };
  const { file, open, say } = await world(t, limits);
  await writeFile(file, '- 2026-11-04 旧笔记\n- 2026-11-05 新笔记\n');
  const home = await open('home');
  await say(home, user('归档旧原话'));
  await say(home, user('归档新原话'));
  const rendered = block(await say(await open('other'), user('新会话')));
  assert.match(rendered, /新笔记/);
  assert.match(rendered, /归档新原话/);
  assert.doesNotMatch(rendered, /旧笔记|归档旧原话/);

  limits.turns = 0;
  const notesOnly = block(await say(await open('notes-only'), user('只读笔记')));
  assert.match(notesOnly, /新笔记/);
  assert.doesNotMatch(notesOnly, /这是我最近的聊天记录/);
});

async function seedThree(t: test.TestContext) {
  const fixture = await world(t, { notes: 1, turns: 10 });
  const { store, file, wikiDir } = fixture;
  await store.commitRecords([record('past-seed', { sourceSessionId: 'past', content: 'RECALL_CHAT_SENTINEL' })]);
  await writeFile(join(wikiDir, '目录.md'), '- [[小林]]｜RECALL_CATALOG_SENTINEL');
  await writeFile(join(wikiDir, '小林.md'), '这段正文不注入');
  await writeFile(file, '- 2026-11-05 RECALL_NOTE_SENTINEL\n');
  return fixture;
}
const markers = (request: GenerateOptions) => recall(request).map(message => textOf(message).match(/RECALL_(CHAT|CATALOG|NOTE)_SENTINEL/g));

test('three independent recall messages stand before the new turn, with group privacy in every part', async t => {
  const { ctx, store, file, open, say, errors } = await seedThree(t);
  const id = SessionId('three-parts');
  store.bindChannelSession(JSON.stringify(['qq', 'synthetic', 'group']), id);
  const agent = await open(id);
  const first = await say(agent, user('合成新消息'));
  const parts = recall(first);
  assert.deepEqual(markers(first), [['RECALL_CHAT_SENTINEL'], ['RECALL_CATALOG_SENTINEL'], ['RECALL_NOTE_SENTINEL']]);
  assert.ok(parts.every(m => textOf(m).includes(GROUP_PRIVACY)), 'one part can survive without the other two');
  assert.ok(first.messages.indexOf(parts[2]!) < first.messages.findIndex(m => m.source?.kind === 'user'));
  assert.equal(kinds(first).at(-1), 'time-context');
  await writeFile(file, '- 2026-11-06 REBUILT_NOTE\n');
  const same = await say(agent, user('普通续聊'));
  assert.deepEqual(recall(same), parts, 'ordinary follow-up reuses the original batch');
  assert.deepEqual(same.messages.slice(0, first.messages.length), first.messages, 'ordinary follow-up keeps the original prefix');

  await mountCompaction(ctx);
  assert.ok(await ctx.compaction.compactNow(agent, new AbortController().signal));
  const compacted = await say(agent, user('压缩后'));
  assert.equal(recall(compacted).length, 3, 'one complete rebuilt batch');
  assert.match(textOf(recall(compacted)[2]!), /REBUILT_NOTE/);
  assert.doesNotMatch(block(compacted), /RECALL_NOTE_SENTINEL/);
  assert.ok(recall(compacted).every(m => !parts.some(old => old.id === m.id)));
  assert.deepEqual(errors, []);
});

for (const scenario of ['partial-live', 'partial-restart', 'complete-restart', 'legacy-restart'] as const) test(`recall batch recovery: ${scenario}`, async t => {
  const { ctx, say, errors } = await seedThree(t);
  const id = SessionId('resume-three-parts');
  let handle = await ctx.agents.create({ sessionId: id, meta: { agentPreset: config.agentPreset }, agentOptions: { provider: 'test', model: 'test' } });
  const partial = scenario.startsWith('partial');
  const dispose = ctx.on('agent/pre-step', async (_context, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    if (partial) return { ...decision, messages: decision.messages.filter(m => !(m.source.kind === 'dsh-world-history' && textOf(m).includes('RECALL_CATALOG_SENTINEL'))) };
    if (scenario === 'legacy-restart') return { ...decision, messages: [
      createUserMessage({ source: { kind: 'dsh-world-history', form: 'recall', worldId: config.worldId, scope: 'workspace' }, content: [{ type: 'text', text: 'LEGACY_BLOCK_SENTINEL' }] }),
      ...decision.messages.filter(m => m.source.kind !== 'dsh-world-history'),
    ] };
    return decision;
  }, { prepend: true });
  const first = await say(handle.agent, user('刷新前')); dispose();
  const old = recall(first);
  assert.equal(old.length, partial ? 2 : scenario === 'legacy-restart' ? 1 : 3);
  if (scenario.endsWith('restart')) {
    await handle.dispose();
    handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'test', model: 'test' } });
  }
  const next = await say(handle.agent, user('下一轮'));
  assert.deepEqual(markers(next), [['RECALL_CHAT_SENTINEL'], ['RECALL_CATALOG_SENTINEL'], ['RECALL_NOTE_SENTINEL']]);
  if (scenario === 'complete-restart') assert.deepEqual(recall(next), old, 'reuses all three after reload');
  else assert.ok(recall(next).every(m => !old.some(p => p.id === m.id)), 'partial or old batch is fully replaced, not mixed');
  assert.deepEqual(errors, []);
});

test('her alarm opens each turn as it actually is, appends updates without breaking prefix cache (#196), and is never archived', async t => {
  let snapshot: string | undefined = '【我的闹钟】\n下次提醒：2026-12-09 21:00\n留下的念头：回来看看有没有回信。';
  const { open, say, store, errors } = await world(t, 100, [], () => snapshot);
  const snapshots = (request: GenerateOptions) => request.messages.filter(message => message.source?.kind === 'dsh-world-alarm-state');
  const home = await open('home');
  const first = await say(home, user('在吗'));
  assert.deepEqual(kinds(first).slice(-3), ['dsh-world-alarm-state', 'user', 'time-context']);
  assert.equal(textOf(first.messages.at(-3)!), snapshot);

  const same = await say(home, user('还在'));
  assert.deepEqual(same.messages.slice(0, first.messages.length), first.messages, 'appended; earlier ones stay where they were');
  assert.equal(snapshots(same).length, 1, 'what has not moved is not written a second time');

  const systemPromptsBefore = home.session.snapshotEvents().filter(event => event.type === 'system/message' && event.data.message.content.length > 0).length;
  snapshot = '【我的闹钟】\n下次提醒：2026-12-09 22:30\n留下的念头：回来看看有没有回信。';
  const moved = await say(home, user('那我晚点再回来'));
  assert.deepEqual(moved.messages.slice(0, same.messages.length), same.messages, 'alarm update appends instead of replacing mid-history (#196)');
  assert.equal(snapshots(moved).length, 2, 'the old snapshot stays in place and the new one appends');
  assert.equal(textOf(snapshots(moved).at(-1)!), snapshot);
  const systemPromptsAfter = home.session.snapshotEvents().filter(event => event.type === 'system/message' && event.data.message.content.length > 0).length;
  assert.equal(systemPromptsAfter, systemPromptsBefore, 'updating an alarm notice must not trigger a DSH 0.3 system prompt rebuild (#168)');
  const retirements = home.session.snapshotEvents().filter(event => event.type === 'system/message' && event.data.message.content.length === 0);
  assert.equal(retirements.length, 0, 'updating an alarm snapshot does not write an empty retirement node (#196)');

  const elsewhere = await say(await open('qq'), user('在群里说了句'));
  assert.equal(textOf(snapshots(elsewhere).at(-1)!), snapshot, 'every world session reads the same state');

  snapshot = undefined;
  const gone = await say(home, user('生活线停了'));
  assert.deepEqual(gone.messages.slice(0, moved.messages.length), moved.messages, 'stopping life line appends withdrawal instead of replacing mid-history (#196)');
  assert.equal(snapshots(gone).length, 3, 'a withdrawal notice is appended once when life line stops');
  assert.match(textOf(snapshots(gone).at(-1)!), /生活线已停止/);
  const stillGone = await say(home, user('还在吗'));
  assert.equal(snapshots(stillGone).length, 3, 'withdrawal is not repeated while life line remains stopped');

  const archived = (await store.readPage({ limit: 50 })).records.map(record => record.content).join('\n');
  assert.match(archived, /在吗/);
  assert.ok(!archived.includes('下次提醒'), 'the snapshot is the plugin telling her the state, not something said');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('a note written mid-session waits for her next block, so the cached prefix stays; her other sessions read it in theirs', async t => {
  const calls = [{ name: 'note_add', args: { notes: '答应周末教他做番茄炖牛腩' } }];
  const { open, say, file, requests, errors } = await world(t, 100, calls);
  const home = await open('home');
  const asked = await say(home, user('周末教我做饭吧'));
  const turn = requests.filter(entry => entry.session === 'home').map(entry => entry.request);
  assert.equal(turn.length, 2, 'the call, then the answer');
  assert.deepEqual(turn[1]!.messages.slice(0, turn[0]!.messages.length), turn[0]!.messages, 'nothing earlier is replaced');
  assert.doesNotMatch(block(asked), /番茄炖牛腩/, 'the block is the one the session opened with');
  assert.match(JSON.stringify(asked.messages), /记下了 1 条/);
  assert.match(await readFile(file, 'utf8'), /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} 答应周末教他做番茄炖牛腩\n$/);
  const other = await say(await open('other'), user('在吗'));
  assert.match(block(other), /答应周末教他做番茄炖牛腩/);
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('the note file is still guarded in a world with no life line', async t => {
  const calls: { name: string; args: unknown }[] = [];
  const { ctx, file, open, say } = await world(t, 100, calls);
  let writes = 0;
  ctx.tools.register(defineTool({ name: 'edit', description: 'test', parameters: { file_path: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { writes++; return 'edited'; } }));
  calls.push({ name: 'edit', args: { file_path: file } });
  const replied = await say(await open('home'), user('记一条新的'));
  assert.equal(writes, 0);
  assert.match(JSON.stringify(replied.messages), /笔记只用 note_add 往后加/);
});
