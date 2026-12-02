import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createMemory } from '../src/memory.ts';
import { createNotes, LOOK_BACK } from '../src/notes.ts';
import { createWorldRuntime } from '../src/runtime.ts';
import { createToolAdaptations } from '../src/rsi.ts';
import { createArchiveStore } from '../src/store.ts';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Shanghai' };
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const kinds = (request: GenerateOptions) => request.messages.map(m => m.source?.kind as string | undefined);
const textOf = (message: GenerateOptions['messages'][number]) => message.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('');
const block = (request: GenerateOptions) => request.messages.filter(m => m.source?.kind === 'dsh-world-history').map(textOf).join('\n');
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

async function world(t: test.TestContext, places: number | { notes: number; turns: number }, calls: { name: string; args: unknown }[] = [], enableAdaptations = false) {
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
  const memory = createMemory({ store: store.memory, timeZone: config.timeZone, sources: {}, visible: () => true });
  const toolAdaptations = enableAdaptations ? createToolAdaptations(join(fixture.root, 'tool-adaptations.json')) : undefined;
  const runtime = createWorldRuntime(fixture.ctx, config, store, { prompt: { names: { companion: '鱼', partner: '我' } }, isHome: id => id === 'home', memory, notes, toolAdaptations }, () => places);
  await runtime.start(); fixture.cleanup.push(() => runtime.stop().finally(() => store.close()));
  const open = async (id: string) => (await fixture.ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset: 'companion' }, agentOptions: { provider: 'test', model: 'test' } })).agent;
  const say = async (agent: Awaited<ReturnType<typeof open>>, message: UserMessage) => {
    agent.followup(message); await agent.whenIdle(); await fixture.ctx.sessions.flush(agent.session); await runtime.flush();
    return requests.filter(entry => entry.session === agent.session.id).at(-1)!.request;
  };
  return { ...fixture, store, file, open, say, requests, toolAdaptations };
}

test('her newest notes lead her block in the places its last 20 turns leave; with none, the block is the turns alone', async t => {
  const { file, open, say, errors } = await world(t, 22);
  const before = await say(await open('home'), user('在吗'));
  assert.doesNotMatch(block(before), /【我记着的事】/, 'no notes, no notes part');

  await writeFile(file, Array.from({ length: 5 }, (_, i) => `- 2026-11-0${i + 1} 21:00 第 ${i + 1} 条`).join('\n') + '\n');
  const first = await say(await open('other'), user('早'));
  const text = block(first);
  assert.match(text, /【我记着的事】这是我自己用 note_add 记下的笔记（.*note\.md）最近的 2 条，每条前面是记下的时间。笔记中没有的，就通过 memory_find 去更早的记忆里找找。\n- 2026-11-04 21:00 第 4 条\n- 2026-11-05 21:00 第 5 条/);
  assert.doesNotMatch(text, /第 3 条/, '22 places keep 20 turns, so two notes');
  assert.ok(text.indexOf('【我记着的事】') < text.indexOf('这是我最近的聊天记录'), 'notes come before the turns');
  assert.equal(errors.length, 0, errors.map(e => String((e as { error: Error }).error)).join('\n'));
});

test('a saved adaptation replaces the actual tool description in the next request of an open session', async t => {
  const { open, say, toolAdaptations } = await world(t, 100, [], true);
  const home = await open('home');
  const findTool = (request: GenerateOptions) => request.tools?.find(tool => tool.name === 'memory_find');
  const initial = findTool(await say(home, user('早上好')));
  assert.ok(initial);
  const adaptation = { tool: 'memory_find', description: '回忆事情时先按专名查，查询不到再按时间翻。', reason: '按时间找漏掉了跨天的聊天' } as const;
  toolAdaptations!.save(adaptation, '2026-12-02');
  const updated = await say(home, user('继续'));
  assert.equal(findTool(updated)?.description, adaptation.description);
  assert.deepEqual(findTool(updated)?.parameters, initial.parameters);
  assert.ok(!updated.messages.some(message => textOf(message).includes(adaptation.description)));
  assert.ok(!kinds(updated).includes('dsh-world-rsi'));
  toolAdaptations!.save({ ...adaptation, description: '' }, '2026-12-02');
  assert.equal(findTool(await say(home, user('再问')))!.description, initial.description);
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

test('the reminder comes before his words on every turn, not on her own turns, and is never archived', async t => {
  const { open, say, store, errors } = await world(t, 100);
  const home = await open('home');
  const first = await say(home, user('在吗'));
  assert.deepEqual(kinds(first).slice(-3), ['dsh-world-look-back', 'user', 'time-context']);
  assert.equal(textOf(first.messages.at(-3)!), LOOK_BACK);
  const second = await say(home, user('还在'));
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages, 'appended; earlier ones stay where they were');
  assert.deepEqual(kinds(second).slice(-3), ['dsh-world-look-back', 'user', 'time-context']);
  const own = await say(home, createUserMessage({ source: { kind: 'dsh-world-life' }, content: [{ type: 'text', text: '【我的时间】到点了' }] }));
  assert.equal(kinds(own).filter(kind => kind === 'dsh-world-look-back').length, 2, 'her own alarm turn goes without it');
  const archived = (await store.readPage({ limit: 50 })).records.map(record => record.content).join('\n');
  assert.match(archived, /在吗/);
  assert.doesNotMatch(archived, /笔记中没有的/);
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
