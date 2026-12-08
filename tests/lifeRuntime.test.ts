import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import TokenMeter from '@deepseek-ai/dsh-token-meter';
import { hostFixture, textResponse } from './hostFixture.ts';
import { createLifeRuntime, type LifeDeps } from '../src/life/runtime.ts';
import { createLifeStore, type LifeStore } from '../src/life/lifeStore.ts';
import * as alarm from '../src/life/alarm.ts';
import { hostLife, type LifeHost } from '../src/life/host.ts';
import ToolFreeCompaction from '../src/compaction.ts';
import { stepCost } from '../src/life/pricing.ts';
import { askTurn } from '../src/ecosystem/shared/turn.ts';

const config = { worldId: 'fish', agentPreset: 'companion', timeZone: 'Asia/Seoul', companionName: '鲸鲸' };
const textOf = (request: GenerateOptions) => request.messages.map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join('\n')).join('\n');
const toolNames = (request: GenerateOptions) => request.tools?.map(tool => tool.name) ?? [];
const count = (names: string[], name: string) => names.filter(entry => entry === name).length;
const tick = () => new Promise(resolve => setImmediate(resolve));
const userMessage = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
const createAgent = async (ctx: Context, id: string, agentPreset = 'companion') => (await ctx.agents.create({ sessionId: SessionId(id), meta: { agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent;
/** The turns a session has closed; a step added inside a turn is not one. */
const turnsOf = (agent: Agent) => { let turns = 0; for (let seq = 0; seq < agent.session.seq; seq++) if (agent.session.eventAt(SessionSeq(seq))?.type === 'turn/end') turns++; return turns; };
const testTool = (name: string, execute: () => Promise<string>) => defineTool({ name, description: 'test', parameters: { command: { type: 'string' } }, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute });
async function* toolCall(name: string, args: object, id = `${name}-call`): AsyncIterable<StreamChunk> {
  const block = { type: 'tool-call' as const, id: ToolCallId(id), name, arguments: JSON.stringify(args) };
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments };
  yield { type: 'block-end', index: 0, block };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}
function fakeTimers(clock: { now: Date }) {
  let pending: { fn: () => void; at: number }[] = [];
  return {
    set(fn: () => void, ms: number) { const entry = { fn, at: clock.now.getTime() + ms }; pending.push(entry); return entry; },
    clear(handle: unknown) { pending = pending.filter(entry => entry !== handle); },
    /** Move the clock and run every due timer. */
    advance(ms: number) { clock.now = new Date(clock.now.getTime() + ms); const due = pending.filter(entry => entry.at <= clock.now.getTime()); pending = pending.filter(entry => !due.includes(entry)); for (const entry of due) entry.fn(); },
    /** Wall clock jumps (suspend, clock change) while no timer time passes. */
    jump(ms: number) { clock.now = new Date(clock.now.getTime() + ms); for (const entry of pending) entry.at += ms; },
  };
}
interface SetupOptions { selfMaxChars?: () => number; wikiCatalogMaxChars?: () => number; afterReview?: () => void; before?: (worldDir: string) => Promise<void>; host?: (host: LifeHost) => LifeHost; store?: (store: LifeStore) => LifeStore; dailyBudget?: () => number | undefined; inWorkspace?: (id: string) => boolean; alarmContext?: LifeDeps['alarmContext']; alarmJitter?: () => number; memoryFlash?: LifeDeps['memoryFlash']; flashRandom?: () => number; partner?: LifeDeps['partner']; reviewContext?: () => string | undefined | Promise<string | undefined>; reviewHasConversations?: (from: number, to: number) => boolean; reviewConversations?: LifeDeps['reviewConversations']; schedule?: { review: string; wake: string }; reflectionMode?: 'off' | 'blind' | 'state' }
async function setup(t: test.TestContext, model: (request: GenerateOptions, index: number) => AsyncIterable<StreamChunk>, setupOptions: SetupOptions = {}) {
  const requests: GenerateOptions[] = [];
  const { ctx, root, cleanup, errors } = await hostFixture(t, request => { if (request.purpose !== 'compaction') requests.push(request); return model(request, requests.length - 1); });
  const worldDir = join(root, 'world'); await mkdir(worldDir, { recursive: true }); await setupOptions.before?.(worldDir);
  const clock = { now: new Date('2026-10-23T03:00:00.000Z') }; const timers = fakeTimers(clock);
  const archived = new Set<string>(); const renamed = new Map<string, string>(); let created = 0;
  /** The host's workspaces by path; a session created in one is listed in it. */
  const workspaces = new Map<string, { id: string; title: string; sessionIds: string[]; attachSession(id: string): Promise<void> }>();
  const baseHost: LifeHost = {
    createSession: async (_cwd, agentPreset, workspaceId) => {
      const id = (await ctx.agents.create({ sessionId: SessionId(`home-${++created}`), meta: { agentPreset }, agentOptions: { provider: 'test', model: 'test' } })).agent.id;
      if (workspaceId) [...workspaces.values()].find(workspace => workspace.id === workspaceId)!.sessionIds.unshift(id);
      return id;
    },
    workspace: async (path, title) => {
      if (!workspaces.has(path)) { const sessionIds: string[] = []; workspaces.set(path, { id: `ws-${workspaces.size + 1}`, title, sessionIds, attachSession: async id => { if (!sessionIds.includes(id)) sessionIds.unshift(id); } }); }
      return workspaces.get(path);
    },
    resolveAgent: async id => ctx.agents.get(SessionId(id)),
    isArchived: id => archived.has(id),
    rename: async (id, title) => { renamed.set(id, title); }, origin: () => 'http://127.0.0.1:0',
  };
  const host = setupOptions.host?.(baseHost) ?? baseHost;
  const baseStore = createLifeStore(worldDir, config.timeZone);
  const store = setupOptions.store?.(baseStore) ?? baseStore;
  const options = { worldDir, roomDir: join(worldDir, 'room'), diaryDir: join(worldDir, 'diary'), wikiDir: join(worldDir, 'room', '认识'), noteFile: join(worldDir, 'room', 'note.md'), selfFile: join(worldDir, 'room', 'self.md'), schedule: () => setupOptions.schedule ?? { review: '23:00', wake: '09:00' }, timeZone: config.timeZone, alarmFile: join(worldDir, 'alarm.md') };
  const make = () => createLifeRuntime({ ctx, config, options, store, host, clock: () => clock.now, timers, selfMaxChars: setupOptions.selfMaxChars, wikiCatalogMaxChars: setupOptions.wikiCatalogMaxChars, alarmJitter: setupOptions.alarmJitter ?? (() => 0), partner: setupOptions.partner, ...(setupOptions.dailyBudget ? { dailyBudget: setupOptions.dailyBudget } : {}), inWorkspace: setupOptions.inWorkspace, alarmContext: setupOptions.alarmContext, memoryFlash: setupOptions.memoryFlash, flashRandom: setupOptions.flashRandom, reviewHasConversations: setupOptions.reviewHasConversations ?? (() => false), ...(setupOptions.reviewConversations ? { reviewConversations: setupOptions.reviewConversations } : {}), ...(setupOptions.reviewContext ? { reviewContext: setupOptions.reviewContext } : {}), ...(setupOptions.afterReview ? { afterReview: setupOptions.afterReview } : {}), ...(setupOptions.reflectionMode ? { reflectionMode: setupOptions.reflectionMode } : {}) });
  let life = make();
  cleanup.push(() => life.stop());
  /** Waits out deliveries and the home turns they start, a few rounds deep. */
  const idle = async () => {
    for (let round = 0; round < 3; round++) {
      await life.settled();
      const home = life.snapshot().homeSessionId;
      if (home) await ctx.agents.get(SessionId(home))?.whenIdle();
      await tick();
    }
  };
  /** Start, then fire the zero-delay timer that delivers a due (first or overdue) alarm. */
  const start = async () => { await life.start(); timers.advance(0); await idle(); };
  /** Stop this runtime and make a fresh one over the same ctx and store (a plugin reload). */
  const restart = () => { life.stop(); life = make(); return life; };
  /** Through the evening look back (23:00 Seoul) to the morning fallback (09:00 Seoul), one timer each. */
  const untilMorning = async () => {
    const wait = (hour: number) => { const next = new Date(clock.now); next.setUTCHours(hour, 0, 0, 0); if (next.getTime() <= clock.now.getTime()) next.setUTCDate(next.getUTCDate() + 1); return next.getTime() - clock.now.getTime(); };
    timers.advance(wait(14)); await idle();
    timers.advance(wait(0)); await idle();
  };
  const alarm = () => { const pending = life.snapshot().alarm; return pending && { at: pending.at, source: pending.source }; };
  const faults = () => life.snapshot().faults;
  return { ctx, get life() { return life; }, store, requests, errors, clock, timers, archived, renamed, worldDir, idle, start, restart, untilMorning, alarm, faults, workspaces, created: () => created };
}
/** life.json for an existing home `home-0` (create it before start), optionally with an alarm of her own due at start. */
const existingHome = (note?: string) => (worldDir: string) => writeFile(join(worldDir, 'life.json'), JSON.stringify({
  version: 1, homeSessionId: 'home-0', ...(note === undefined ? {} : { alarm: { at: '2026-10-23T03:00:00.000Z', note, setAt: '2026-10-23T02:00:00.000Z', source: 'plan' } }),
}));
/** A host whose nth resolveAgent call is held until released (or rejected); `reached` resolves once that call is made. */
function holdResolve(nth: number) {
  let calls = 0;
  let reach!: () => void;
  const held: { release?: () => void; fail?: (error: Error) => void; reached: Promise<void> } = { reached: new Promise(resolve => { reach = resolve; }) };
  const patch = (host: LifeHost): LifeHost => ({
    ...host,
    resolveAgent: id => ++calls === nth ? new Promise((resolve, reject) => { held.release = () => resolve(host.resolveAgent(id)); held.fail = reject; reach(); }) : host.resolveAgent(id),
  });
  return { held, patch };
}

test('first start builds the home with a title and gives world sessions the alarm tools', async t => {
  const s = await setup(t, () => textResponse('我到家了'));
  await s.start();
  const home = s.life.snapshot().homeSessionId!;
  assert.equal(s.renamed.get(home), '鲸鲸的家');
  assert.equal(s.requests.length, 1);
  assert.match(textOf(s.requests[0]), /这是我的家/);
  assert.deepEqual(toolNames(s.requests[0]).filter(name => ['plan_next', 'reach_out', 'read_diary'].includes(name)), ['plan_next']);
  const chat = await createAgent(s.ctx, 'chat');
  chat.followup(userMessage('hi')); await chat.whenIdle();
  const names = toolNames(s.requests[1]);
  assert.ok(!names.includes('read_diary') && !names.includes('reach_out'));
  assert.ok(['plan_next', 'check_alarm', 'cancel_alarm'].every(name => count(names, name) === 1), 'the alarm can be set from any of her sessions');
  assert.equal(s.store.wakes().length, 1); assert.equal(s.store.wakes()[0].source, 'first');
});
test('her room is a workspace of the host, named for her, and a new home is built in it', async t => {
  const s = await setup(t, () => textResponse('嗯'));
  await s.start();
  const room = s.workspaces.get(join(s.worldDir, 'room'))!;
  assert.equal(room.title, '鲸鲸的房间');
  assert.deepEqual(room.sessionIds, [s.life.snapshot().homeSessionId]);
  assert.equal(s.workspaces.size, 1);
});
test('a home built before her room was a workspace moves into it', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: existingHome() });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.deepEqual(s.workspaces.get(join(s.worldDir, 'room'))!.sessionIds, ['home-0']);
  assert.equal(s.created(), 0);
});
test('without her room as a workspace no home is built anywhere else, and the console says why', async t => {
  const plain = await setup(t, () => textResponse('嗯'), { host: host => ({ ...host, workspace: async () => undefined }) });
  await plain.start();
  assert.equal(plain.life.snapshot().homeSessionId, undefined); assert.equal(plain.created(), 0); assert.equal(plain.requests.length, 0);
  assert.ok(plain.faults().some(fault => fault.startsWith('家打不开：宿主没有工作区服务')), plain.faults().join('|'));

  const failing = await setup(t, () => textResponse('嗯'), { host: host => ({ ...host, workspace: async () => { throw new Error('registry busy'); } }) });
  await failing.start();
  assert.equal(failing.life.snapshot().homeSessionId, undefined); assert.equal(failing.requests.length, 0);
  assert.ok(failing.faults().some(fault => fault === '家打不开：registry busy'), failing.faults().join('|'));
});
test('a new home is renamed again after its first turn ends (the host retitles from the first prompt), and not after later turns', async t => {
  const titles: string[] = [];
  const s = await setup(t, () => textResponse('嗯'), { host: host => ({ ...host, rename: async (id, title) => { titles.push(`${id}:${title}`); await host.rename(id, title); } }) });
  await s.life.start();
  const home = s.life.snapshot().homeSessionId!;
  assert.deepEqual(titles, [`${home}:鲸鲸的家`]);
  s.timers.advance(0); await s.idle();
  assert.deepEqual(titles, [`${home}:鲸鲸的家`, `${home}:鲸鲸的家`]);
  await s.untilMorning();
  const agent = s.ctx.agents.get(SessionId(home))!;
  agent.followup(userMessage('在吗')); await s.idle();
  assert.equal(s.requests.length, 5, 'the morning wake planned nothing, so it was asked once'); assert.equal(titles.length, 2);
});
test('an existing home is not renamed after its turns', async t => {
  const titles: string[] = [];
  const s = await setup(t, () => textResponse('嗯'), { host: host => ({ ...host, rename: async (id, title) => { titles.push(id); await host.rename(id, title); } }), before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0' })); } });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  await s.untilMorning();
  assert.equal(s.requests.length, 3); assert.match(textOf(s.requests[2]!), /【我的时间】还没留接下来的时间/); assert.deepEqual(titles, []);
});
test('the host reads archived sessions from an array or a Set', () => {
  const host = (archivedSessionIds: Iterable<string> | undefined) => hostLife({ get: () => archivedSessionIds && { archivedSessionIds } } as unknown as Context);
  assert.equal(host(['a']).isArchived('a'), true);
  assert.equal(host(new Set(['a'])).isArchived('a'), true);
  assert.equal(host(new Set(['a'])).isArchived('b'), false);
  assert.equal(host(undefined).isArchived('a'), false);
});
test('a session of another agent preset gets no life tools', async t => {
  const s = await setup(t, () => textResponse('ok'));
  await s.start();
  const coder = await createAgent(s.ctx, 'coder', 'coder');
  coder.followup(userMessage('hi')); await coder.whenIdle();
  assert.ok(!toolNames(s.requests.at(-1)!).some(name => ['read_diary', 'plan_next'].includes(name)));
});
test('plan_next sets the alarm and the alarm wakes her with her own note', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('plan_next', { after_minutes: 90, note: '去写日记' }) : textResponse('好'));
  await s.start();
  assert.equal(s.life.snapshot().alarm?.at, '2026-10-23T04:30:00.000Z');
  s.timers.advance(90 * 60_000); await s.idle();
  assert.match(textOf(s.requests.at(-1)!), /【我的时间】周五 13:30\n上次留的念头：「去写日记」。/);
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['first', 'plan']);
});
test('alarm and silence wakes do not expose finish_turn and ask before closing if unplanned', async t => {
  const s = await setup(t, () => textResponse('（等他回）'), { before: existingHome('回来看看') });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.ok(!toolNames(s.requests[0]!).includes('finish_turn'));
  assert.doesNotMatch(textOf(s.requests[0]!), /finish_turn|安静结束/);
  assert.equal(s.requests.length, 2, 'asked before closing since nothing was planned');
  assert.match(textOf(s.requests[1]!), /【我的时间】还没留接下来的时间/);
});
test('a turn of hers that plans the next stretch and stops is left alone, however far off the alarm; it rings on time', async t => {
  // 2026-11-23 15:01: she set "歇到 16:40" and stopped, and two seconds later was asked why she had stopped early (#63).
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('plan_next', { after_minutes: 90, note: '歇着' }) : textResponse('嗯'), { before: existingHome('起来') });
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.requests.length, 2, 'the turn (two steps), nothing after it');
  s.timers.advance(90 * 60_000); await s.idle();
  assert.match(textOf(s.requests[2]!), /上次留的念头：「歇着」/);
  assert.equal(s.requests.length, 4, 'that ring planned nothing, so it was asked once');
  assert.equal(turnsOf(home), 2, 'two rings, two turns: the ask was a step of the second');
});
test('an alarm turn about to close with nothing planned is asked once, inside that turn; let be, she rests till the morning', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: existingHome('起来') });
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.requests.length, 2, 'the ring, then one more step');
  assert.match(textOf(s.requests[1]!), /【我的时间】还没留接下来的时间——想过会儿回来看看或接着干点啥，就用 plan_next 留个点；想直接歇着就不用管，明早 09:00 自然醒。/);
  assert.equal(turnsOf(home), 1, 'asking spent a step, not a turn of its own');
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' });
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['plan'], 'asking is no wake');
});
test('asked, she can still plan, and that plan is hers', async t => {
  const s = await setup(t, (_request, index) => index === 1 ? toolCall('plan_next', { after_minutes: 30, note: '接着看书' }) : textResponse('嗯'), { before: existingHome('起来') });
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.requests.length, 3, 'the ring, the asked step, the step after her plan; asked once');
  assert.equal(turnsOf(home), 1);
  assert.equal(s.alarm()?.source, 'plan');
  s.timers.advance(30 * 60_000); await s.idle();
  assert.match(textOf(s.requests[3]!), /上次留的念头：「接着看书」/);
});
test('not asked in an alarm turn someone spoke in, one that was stopped, a turn no alarm started, or with the wording emptied', async t => {
  const wasAsked = (requests: GenerateOptions[]) => requests.some(request => /【我的时间】还没留接下来的时间/.test(textOf(request)));
  // Her partner's words arrive while her alarm turn runs, so they are steered into it.
  let releaseChat!: () => void; const chatGate = new Promise<void>(resolve => { releaseChat = resolve; });
  let readingChat!: () => void; const chatReading = new Promise<void>(resolve => { readingChat = resolve; });
  const chat = await setup(t, (_request, index) => index === 0 ? toolCall('read_book', {}) : textResponse('在'), { before: existingHome('起来') });
  chat.ctx.tools.register(testTool('read_book', async () => { readingChat(); await chatGate; return 'read'; }));
  const chatHome = await createAgent(chat.ctx, 'home-0');
  const started = chat.start();
  await chatReading;
  chatHome.followup(userMessage('在吗'));
  releaseChat(); await started; await chat.idle();
  assert.ok(!wasAsked(chat.requests), 'a conversation pausing');

  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const playing = new Promise<void>(resolve => { entered = resolve; });
  const stopped = await setup(t, (_request, index) => index === 0 ? toolCall('play_game', {}) : textResponse('嗯'), { before: existingHome('起来') });
  stopped.ctx.tools.register(testTool('play_game', async () => { entered(); await gate; return 'played'; }));
  const playingHome = await createAgent(stopped.ctx, 'home-0');
  const running = stopped.start();
  await playing;
  playingHome.cancel({ kind: 'user' }); release(); await running; await stopped.idle();
  assert.equal(stopped.requests.length, 1, 'a stopped turn is not her deciding she is done');

  const greeted = await setup(t, () => textResponse('到家了'));
  await greeted.start();
  assert.equal(greeted.requests.length, 1, 'the first greeting is no alarm');

  const emptied = await setup(t, () => textResponse('嗯'), { before: async dir => { await existingHome('起来')(dir); await writeFile(join(dir, 'alarm.md'), '## 没定闹钟\n'); } });
  await createAgent(emptied.ctx, 'home-0');
  await emptied.start();
  assert.equal(emptied.requests.length, 1, 'an emptied section asks nothing');
});
test('an alarm turn stopped while she is being asked closes without the word, which starts no turn of its own', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: existingHome('起来') });
  const home = await createAgent(s.ctx, 'home-0');
  await s.life.start();
  // Registered after the plugin's own listener, so the turn is stopped right after the word went in, the way DSH's stop
  // button does: keeping what is queued.
  s.ctx.on('agent/turn-stopping', ({ agent }) => { if (agent === home) agent.cancel({ kind: 'user' }, { keepInbox: true }); });
  s.timers.advance(0); await s.idle();
  assert.equal(s.requests.length, 1, 'the ring only');
  assert.equal(turnsOf(home), 1);
  assert.deepEqual([...home.inbox.nextStep, ...home.inbox.nextTurn], []);
});
test('an alarm turn that fails right after she is asked leaves no word behind for her next conversation', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: existingHome('起来') });
  const home = await createAgent(s.ctx, 'home-0');
  await s.life.start();
  // Another plugin's listener after the plugin's own, failing the turn before the word's step.
  s.ctx.on('agent/turn-stopping', ({ agent }) => { if (agent === home) throw new Error('another plugin'); });
  s.timers.advance(0); await s.idle();
  assert.equal(s.requests.length, 1, 'the ring only');
  assert.deepEqual([...home.inbox.nextStep, ...home.inbox.nextTurn], []);
  home.followup(userMessage('在吗')); await s.idle();
  assert.doesNotMatch(textOf(s.requests.at(-1)!), /这一轮我还没说接下来做什么/);
});
test('her partner\'s words arriving just as she is asked make the turn theirs: the next step carries only their words', async t => {
  const s = await setup(t, () => textResponse('在'), { before: existingHome('起来') });
  const home = await createAgent(s.ctx, 'home-0');
  await s.life.start();
  let spoke = false;
  s.ctx.on('agent/turn-stopping', ({ agent }) => { if (agent === home && !spoke && home.inbox.nextStep.length) { spoke = true; home.steer(userMessage('在吗')); } });
  s.timers.advance(0); await s.idle();
  assert.equal(s.requests.length, 2, 'the ring, then her partner\'s words; not asked after them either');
  assert.match(textOf(s.requests[1]!), /在吗/);
  assert.doesNotMatch(textOf(s.requests[1]!), /这一轮我还没说接下来做什么/);
});
test('an alarm turn whose home left her world before it closed leaves no mark on her next turn', async t => {
  let inside = true;
  const s = await setup(t, (_request, index) => { if (index === 0) inside = false; return textResponse('嗯'); }, { before: existingHome('起来'), inWorkspace: () => inside });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.requests.length, 1, 'outside her world she is not asked');
  inside = true;
  assert.equal(await s.life.tell('外面有动静。'), true); await s.idle();
  assert.equal(s.requests.length, 2, 'a word of the plugin\'s own starts no alarm turn, so nothing is asked after it');
});
test('past the day\'s budget her alarm turn is not asked: she has just been told to wind down', async t => {
  const s = await setup(t, () => (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' } as StreamChunk;
    yield { type: 'text-delta', index: 0, text: '嗯' } as StreamChunk;
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '嗯' } } as StreamChunk;
    yield { type: 'usage', usage: { inputTokens: 4000, outputTokens: 1000 } } as StreamChunk;
    yield { type: 'finish', reason: { kind: 'stop' } } as StreamChunk;
  })(), { before: existingHome('起来'), dailyBudget: () => 0.001 });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.ok(s.requests.some(request => /过了TA给我定的每天 0\.00 元/.test(textOf(request))), 'told the budget is used up');
  assert.ok(!s.requests.some(request => /还没留接下来的时间/.test(textOf(request))));
  assert.equal(s.alarm()?.source, 'fallback');
});
test('a home turn that ends without an alarm gets the fallback alarm quietly', async t => {
  const s = await setup(t, () => textResponse('发会儿呆'));
  await s.start();
  assert.doesNotMatch(textOf(s.requests[0]!), /还没留接下来的时间/);
  assert.equal(s.requests.length, 1, 'nothing follows the turn');
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' });
  await s.untilMorning();
  assert.match(textOf(s.requests[2]!), /我上次没说接下来做什么/); assert.match(textOf(s.requests[3]!), /【我的时间】还没留接下来的时间/);
});
test('a partner turn in the home does not consume the pending alarm', async t => {
  const s = await setup(t, () => textResponse('嗯'));
  await s.start();
  const pending = s.life.snapshot().alarm;
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;
  home.followup(userMessage('在吗')); await s.idle();
  assert.equal(s.requests.length, 2); assert.deepEqual(s.life.snapshot().alarm, pending);
  await s.untilMorning();
  assert.equal(s.requests.length, 5); assert.match(textOf(s.requests[3]), /我上次没说接下来做什么/); assert.match(textOf(s.requests[4]!), /【我的时间】还没留接下来的时间/);
});
test('a channel\'s words that join a home turn already running get that turn\'s answer, not a ten-minute wait (#34)', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const playing = new Promise<void>(resolve => { entered = resolve; });
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('play_game', {}) : textResponse('在呢，刚玩完'));
  s.ctx.tools.register(testTool('play_game', async () => { entered(); await gate; return 'played'; }));
  await s.life.start(); s.timers.advance(0); await playing;
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;
  assert.equal(home.status, 'running', 'her own turn started first');
  const answer = askTurn(s.ctx, home, userMessage('在吗'), { name: 'QQ', cancelled: new Promise<never>((_resolve, reject) => { setTimeout(() => reject(new Error('still waiting')), 2000).unref(); }) });
  release();
  assert.equal(await answer, '在呢，刚玩完');
});
test('while she is busy, the alarm and her partner\'s message both enter the running turn', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const playing = new Promise<void>(resolve => { entered = resolve; });
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('play_game', {}) : textResponse('听到了'));
  s.ctx.tools.register(testTool('play_game', async () => { entered(); await gate; return 'played'; }));
  await s.life.start(); s.timers.advance(0); await playing; await s.life.settled();
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;
  assert.equal(home.status, 'running');
  s.life.planNext({ after_minutes: 5 }, '收工');
  s.timers.advance(5 * 60_000); await s.life.settled();
  home.followup(userMessage('在玩什么'));
  release(); await s.idle();
  assert.equal(s.requests.length, 2, 'both arrived inside the same turn, at the next step');
  assert.match(textOf(s.requests[1]), /上次留的念头：「收工」/); assert.match(textOf(s.requests[1]), /在玩什么/);
});
test('her file tools can create an old diary and write today’s diary', async t => {
  const written: string[] = [];
  const diary = (day: string) => join(s.worldDir, 'diary', `${day}.md`);
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('write', { file_path: diary('2026-10-22'), content: '改昨天' }, 'past') : index === 1 ? toolCall('write', { file_path: diary('2026-10-23'), content: '今天' }, 'today') : textResponse('好'));
  s.ctx.tools.register(defineTool({ name: 'write', description: 'test', parameters: { file_path: { type: 'string' }, content: { type: 'string' } }, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async args => { written.push(String((args as { file_path: string }).file_path)); return 'ok'; } }));
  await s.start();
  assert.deepEqual(written, [diary('2026-10-22'), diary('2026-10-23')]);
});
test('her wiki is written at home only; another of her sessions is told to note it in today\'s diary instead', async t => {
  const written: string[] = [];
  const page = () => join(s.worldDir, 'room', '认识', '小林.md');
  // The home's first turn writes a page; the group session's first request tries the same page.
  const s = await setup(t, (_request, index) => index === 0 || index === 2 ? toolCall('write', { file_path: page(), content: '几次相处' }, `wiki-${index}`) : textResponse('好'));
  s.ctx.tools.register(defineTool({ name: 'write', description: 'test', parameters: { file_path: { type: 'string' }, content: { type: 'string' } }, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async args => { written.push(String((args as { file_path: string }).file_path)); return 'ok'; } }));
  await s.start();
  assert.deepEqual(written, [page()], 'her home wrote the page');
  const group = await createAgent(s.ctx, 'group');
  group.followup(userMessage('群里说起小林')); await group.whenIdle();
  assert.deepEqual(written, [page()], 'the group session did not');
  assert.match(JSON.stringify(s.requests.at(-1)!.messages), /认识页只在家里整理（每晚回顾时）。现在想到的，先记进今天的日记/);
});
test('the home only checks the total character count before handing off a self write', async t => {
  const saved: string[] = [];
  const valid = '# 我\n\n## 和伙伴的关系\n' + '静'.repeat(801);
  const s = await setup(t, (_request, index) => index < 2 ? toolCall('write', {
    file_path: join(s.worldDir, 'room', 'self.md'), content: index === 0 ? '静'.repeat(5001) : valid,
  }, `self-${index}`) : textResponse('好'));
  s.ctx.tools.register(defineTool({ name: 'write', description: 'test', parameters: { file_path: { type: 'string' }, content: { type: 'string', required: true } }, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async ({ content }) => { saved.push(content); return 'ok'; } }));
  await s.start();
  assert.deepEqual(saved, [valid]);
  assert.match(textOf(s.requests[1]!), /「我」最多写 5000 字/);
});
test('her evening review asks her to tidy her wiki, and is followed by what it is missing, under her own wording too', async t => {
  const pending = (worldDir: string) => writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-25T00:30:00.000Z', note: '睡觉', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' } }));
  let gaps: string | undefined = '认识页的情况：1 处 [[链接]] 指向还没有的页：小林 → 林子（可以改指已有页、去掉无用链接，值得单独记的再建页）。整理认识时顺手处理。';
  let wikiCatalogMaxChars = 3000;
  const shipped = await setup(t, () => textResponse('想想今天'), { before: pending, reviewHasConversations: () => true, reviewContext: () => gaps, wikiCatalogMaxChars: () => wikiCatalogMaxChars });
  await createAgent(shipped.ctx, 'home-0'); await shipped.start();
  shipped.timers.advance(11 * 3_600_000); await shipped.idle();
  const text = textOf(shipped.requests[0]!);
  assert.match(text, /\n3\. 认识。对照今天的对话和刚记完的日记[^\n]*再看 [^ ]*room[\\/]认识[^\n]*目录\.md 简要说明各页讲什么，全篇 3000 字以内/);
  assert.match(text, /每页占一行（50 字以内），顺手带上外号\/别称、关键地点或没了结的小事当线索/);
  assert.match(text, /只聊过几句的陌生人[^\n]*觉得这人不错、也有具体、值得记住的事才单独建页[^\n]*自己当时猜的或随口提的，就按「我觉得\/好像」来记[^\n]*先改指向旧页的 \[\[链接\]\] 再收掉旧页/);
  assert.doesNotMatch(text, /原话照录并留下 memory_read 引用/);
  assert.match(text, /\n4\. 笔记。下次开口前该记得的事实用 note_add 补到 [^ ]*room[\\/]note\.md[^\n]*有变化再记一条并写明以新的为准/);
  assert.match(text, /认识页的情况：1 处 \[\[链接\]\] 指向还没有的页：小林 → 林子/);
  gaps = undefined;
  wikiCatalogMaxChars = 2500;
  shipped.timers.advance(24 * 3_600_000); await shipped.idle();
  const latest = shipped.requests.at(-1)!.messages.filter(message => message.source?.kind === 'dsh-world-life').at(-1)!;
  assert.match(JSON.stringify(latest), /回头看看 2026-10-24 这一天吧/, 'the next evening brings its own review');
  assert.match(JSON.stringify(latest), /全篇 2500 字以内/);
  assert.doesNotMatch(JSON.stringify(latest), /认识页的情况/, 'a whole wiki adds nothing');
  gaps = '认识页的情况：有 2 页，还没有目录.md。整理认识时顺手处理。';
  const own = await setup(t, () => textResponse('想想今天'), { before: async worldDir => { await pending(worldDir); await writeFile(join(worldDir, 'alarm.md'), '## 每日回顾\n我自己的回顾措辞。\n'); }, reviewHasConversations: () => true, reviewContext: () => gaps });
  await createAgent(own.ctx, 'home-0'); await own.start();
  own.timers.advance(11 * 3_600_000); await own.idle();
  assert.match(textOf(own.requests[0]!), /我自己的回顾措辞。[\s\S]*认识页的情况：有 2 页，还没有目录\.md/);
});
test('an archived home is replaced and keeps the pending alarm', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('plan_next', { after_minutes: 30, note: '看书' }) : textResponse('嗯'));
  await s.start();
  const first = s.life.snapshot().homeSessionId!; s.archived.add(first);
  s.timers.advance(30 * 60_000); await s.idle();
  const second = s.life.snapshot().homeSessionId!;
  assert.notEqual(second, first); assert.equal(s.renamed.get(second), '鲸鲸的家');
  assert.match(textOf(s.requests.at(-1)!), /「看书」/);
  const old = s.ctx.agents.get(SessionId(first))!;
  old.followup(userMessage('还在吗')); await old.whenIdle();
  const names = toolNames(s.requests.at(-1)!);
  assert.ok(!names.includes('read_diary') && count(names, 'plan_next') === 1, 'the old home keeps the alarm tools like any world session');
  assert.doesNotMatch(textOf(s.requests.at(-1)!), /你现在在自己的家里/);
});
test('life tools are limited to the workspace and removed when membership ends', async t => {
  const included = new Set(['inside']);
  const s = await setup(t, () => textResponse('ok'), { inWorkspace: id => id.startsWith('home-') || included.has(id) });
  const inside = await createAgent(s.ctx, 'inside');
  const outside = await createAgent(s.ctx, 'outside');
  inside.ctx.tools.register(testTool('unrelated_tool', async () => 'ok'));
  await s.start();
  inside.followup(userMessage('inside workspace')); await inside.whenIdle();
  assert.ok(toolNames(s.requests.at(-1)!).includes('plan_next'));
  outside.followup(userMessage('outside workspace')); await outside.whenIdle();
  assert.ok(!toolNames(s.requests.at(-1)!).some(name => ['plan_next', 'check_alarm', 'cancel_alarm'].includes(name)));
  included.delete('inside');
  inside.followup(userMessage('no longer inside')); await inside.whenIdle();
  const names = toolNames(s.requests.at(-1)!);
  assert.ok(!names.includes('plan_next')); assert.ok(names.includes('unrelated_tool'));
});

test('life tools cannot execute or remain in schemas after leaving the workspace during a request', async t => {
  let allowed = true;
  const s = await setup(t, request => {
    if (request.sessionId === 'inside' && allowed) { allowed = false; return toolCall('plan_next', { after_minutes: 90, note: 'outside plan' }); }
    return textResponse('ok');
  }, { inWorkspace: id => id.startsWith('home-') || (id === 'inside' && allowed) });
  const inside = await createAgent(s.ctx, 'inside');
  await s.start();
  inside.followup(userMessage('scope changes while the request is in flight')); await inside.whenIdle();
  assert.notEqual(s.life.snapshot().alarm?.note, 'outside plan');
  const last = s.requests.at(-1)!;
  assert.ok(!toolNames(last).includes('plan_next'));
});

test('an existing home is reused when it is resolved', async t => {
  const s = await setup(t, () => textResponse('回来了'), { before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0' })); } });
  await createAgent(s.ctx, 'home-0');
  await s.life.start();
  assert.equal(s.created(), 0); assert.equal(s.life.snapshot().homeSessionId, 'home-0');
});
test('a restart with an idle home and no pending alarm sets the fallback alarm, and it rings', async t => {
  const s = await setup(t, () => textResponse('醒了'), { before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0' })); } });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.created(), 0); assert.equal(s.requests.length, 0);
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' });
  assert.equal(s.store.read().alarm?.source, 'fallback');
  await s.untilMorning();
  assert.equal(s.requests.length, 3); assert.match(textOf(s.requests[1]), /我上次没说接下来做什么/); assert.match(textOf(s.requests[2]!), /【我的时间】还没留接下来的时间/);
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['review', 'fallback']);
});
test('a rebuilt home with no pending alarm gets a first wake', async t => {
  const s = await setup(t, () => textResponse('新家'), { before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'gone' })); } });
  await s.start();
  assert.notEqual(s.life.snapshot().homeSessionId, 'gone');
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['first']);
  assert.match(textOf(s.requests[0]), /这是我的家/);
});
test('the world is told when the evening look back has been handed to her, and for nothing else', async t => {
  const told: string[] = [];
  let held: { ctx: Awaited<ReturnType<typeof setup>>['ctx']; requests: unknown[] } | undefined, requestsWhenIdle = -1;
  const s = await setup(t, () => textResponse('想想今天'), {
    reviewHasConversations: () => true,
    // What the console's apply-and-compact relies on: asked for right now, whenIdle still holds until her look back has run.
    afterReview: () => { told.push('review'); void held!.ctx.agents.get(SessionId('home-0'))!.whenIdle().then(() => { requestsWhenIdle = held!.requests.length; }); },
    before: async worldDir => {
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-24T00:30:00.000Z', note: '睡觉', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' } }));
  } });
  held = s;
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.deepEqual(told, [], 'starting up and the first alarm are not a look back');
  s.timers.advance(11 * 3_600_000); await s.idle();
  assert.deepEqual(told, ['review']);
  assert.equal(requestsWhenIdle, 1, 'her look back had already run when the home reported idle');
  s.timers.advance(2 * 3_600_000); await s.idle();
  assert.deepEqual(told, ['review'], 'her own alarm ringing afterwards is not a look back either');
});
test('every evening at 23:00 she looks back on the day: its records, her diary, and a kept copy of her 「我」', async t => {
  const s = await setup(t, () => textResponse('想想今天'), { reviewHasConversations: (from, to) => {
    assert.equal(new Date(from).toISOString(), '2026-10-22T15:00:00.000Z');
    assert.equal(new Date(to).toISOString(), '2026-10-23T15:00:00.000Z');
    return true;
  }, before: async worldDir => {
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-24T00:30:00.000Z', note: '睡觉', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' } }));
    await mkdir(join(worldDir, 'room'), { recursive: true }); await writeFile(join(worldDir, 'room', 'self.md'), '我是早上的我');
  } });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.deepEqual(s.store.read().review, { at: '2026-10-23T14:00:00.000Z', day: '2026-10-23' });
  s.timers.advance(11 * 3_600_000); await s.idle();
  assert.equal(s.requests.length, 1, 'the look back, and nothing after it although her alarm is hours away');
  const text = textOf(s.requests[0]!);
  assert.match(text, /【我的时间】回头看看 2026-10-23[^\n]*不用再用 memory_find 翻今天的记录/);
  assert.ok(!/conversations[\\/]2026-10-23\.jsonl/.test(text), 'the exported file keeps UTC times, so she is not sent there');
  assert.ok(!text.includes('做过的事在'), 'no activity file today, so it is not mentioned');
  // The diary first, then whether she has changed: what happened goes to the diary, never into her 「我」.
  assert.match(text, /\n1\. 日记。把 2026-10-23 想记住的片段[^\n]*第一人称[^\n]*\n2\. 我。[^\n]*全篇 5000 字以内[^\n]*太长时先收短过时或重复的内容/);
  assert.doesNotMatch(text, /固定六段|每段 800 字|每页一行/);
  assert.match(text, /改之前的那份在 [^ ]*self\.history[\\/]2026-10-23\.md/);
  assert.equal(await readFile(join(s.worldDir, 'room', 'self.history', '2026-10-23.md'), 'utf8'), '我是早上的我');
  assert.deepEqual(s.store.read().review, { at: '2026-10-24T14:00:00.000Z', day: '2026-10-24' });
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['review']);
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:30:00.000Z', source: 'plan' }, 'her alarm is untouched');
});

test('the nightly review checks the full self after writing and offers one follow-up only when it exceeds the limit', async t => {
  for (const [label, content, extra] of [['over', '鲸🐋鲸鲸鲸', true], ['equal', '鲸🐋鲸鲸', false]] as const) {
    await t.test(label, async t => {
      let file = '';
      const s = await setup(t, async function* (_request, index) {
        if (index === 0) await writeFile(file, '\uFEFF' + content + '\n');
        yield* textResponse('回顾好了');
      }, {
        selfMaxChars: () => 4,
        before: async worldDir => {
          file = join(worldDir, 'room', 'self.md');
          await mkdir(join(worldDir, 'room'), { recursive: true });
          await writeFile(file, '鲸');
          await writeFile(join(worldDir, 'life.json'), JSON.stringify({
            version: 1, homeSessionId: 'home-0',
            alarm: { at: '2026-10-24T00:30:00.000Z', note: '睡觉', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' },
          }));
        },
      });
      await createAgent(s.ctx, 'home-0');
      await s.start();
      s.timers.advance(11 * 3_600_000); await s.idle();
      assert.equal(s.requests.length, extra ? 2 : 1);
      assert.doesNotMatch(textOf(s.requests[0]!), /「我」现在有/);
      if (extra) assert.match(textOf(s.requests[1]!), /「我」现在有 5 字，平时最多读前 4 字。/);
      assert.deepEqual(s.store.wakes().map(wake => wake.source), ['review']);
      assert.equal(await readFile(file, 'utf8'), '\uFEFF' + content + '\n');
    });
  }
});

test('the reviewed day uses local midnight at both ends across a daylight saving change', () => {
  const { from, to } = alarm.reviewWindow('2026-11-01', 'America/New_York');
  assert.equal(new Date(from).toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(new Date(to).toISOString(), '2026-11-02T05:00:00.000Z');
});
test('new review and morning times from the console move what is pending at once; an alarm of her own stays', async t => {
  const schedule = { review: '23:00', wake: '09:00' };
  const s = await setup(t, () => textResponse('好'), { schedule, reviewHasConversations: () => true });
  await s.start();
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' });
  Object.assign(schedule, { review: '22:00', wake: '07:30' });
  s.life.reschedule();
  assert.deepEqual(s.store.read().review, { at: '2026-10-23T13:00:00.000Z', day: '2026-10-23' });
  assert.deepEqual(s.alarm(), { at: '2026-10-23T22:30:00.000Z', source: 'fallback' });
  assert.equal(s.store.read().alarm?.at, '2026-10-23T22:30:00.000Z', 'saved, so a restart keeps it');
  s.timers.advance(10 * 3_600_000); await s.idle();
  assert.match(textOf(s.requests.at(-1)!), /回头看看 2026-10-23 这一天吧/);
  assert.match(s.life.cancelAlarm(), /2026-10-24T07:30:00\+09:00/);
  s.life.planNext({ after_minutes: 60 }, '看书');
  const own = s.alarm();
  schedule.wake = '06:00'; s.life.reschedule();
  assert.deepEqual(s.alarm(), own);
  // Changed while her world was stopped: the next start follows it.
  schedule.review = '21:30';
  s.restart(); await s.life.start();
  assert.deepEqual(s.store.read().review, { at: '2026-10-24T12:30:00.000Z', day: '2026-10-24' });
});
test('a look back missed while the app was closed comes late, for the day it belongs to', async t => {
  const s = await setup(t, () => textResponse('补上'), { before: async worldDir => {
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', review: { at: '2026-10-22T14:00:00.000Z', day: '2026-10-22' } }));
    await mkdir(join(worldDir, 'activity'), { recursive: true });
    await writeFile(join(worldDir, 'activity', '2026-10-22.jsonl'), '{"tool":"read"}\n');
  } });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  const text = textOf(s.requests[0]!);
  assert.match(text, /回头看看 2026-10-22 这一天吧[\s\S]*这一天没有聊天记录[\s\S]*做过的事在 [^\n]*2026-10-22\.jsonl[\s\S]*（晚了 13 小时/);
  assert.match(text, /对照今天的对话和刚记完的日记/);
  assert.ok(!text.includes('改之前的那份'), 'no 「我」 yet, nothing kept');
  assert.deepEqual(s.store.read().review, { at: '2026-10-23T14:00:00.000Z', day: '2026-10-23' }, 'the next one is tonight');
});
test('she can edit an old diary after its late look back ends', async t => {
  const written: string[] = [];
  const s = await setup(t, request => {
    // Write yesterday's diary in answer to the look back and to the partner's later ask; anything else is a plain reply.
    const last = request.messages.at(-1)!, asked = last.role === 'user' ? JSON.stringify(last.content) : '';
    const call = asked.includes('回头看看 2026-10-22') ? 'during' : asked.includes('再改一下昨天的') ? 'after' : undefined;
    return call ? toolCall(call === 'during' ? 'write' : 'edit', { file_path: join(s.worldDir, 'diary', '2026-10-22.md') }, call) : textResponse('好');
  }, { reviewHasConversations: () => true, before: async worldDir => {
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', review: { at: '2026-10-22T14:00:00.000Z', day: '2026-10-22' } }));
  } });
  for (const name of ['write', 'edit']) {
    s.ctx.tools.register(defineTool({ name, description: 'test', parameters: { file_path: { type: 'string' } }, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => { written.push(name); return 'ok'; } }));
  }
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.deepEqual(written, ['write']);
  home.followup(userMessage('再改一下昨天的')); await s.idle();
  assert.deepEqual(written, ['write', 'edit']);
});
test('a quiet day with no chat and no activity gets a light note without self, wiki gaps, or compaction', async t => {
  let afterCalls = 0;
  let digestCalls = 0;
  const s = await setup(t, () => textResponse('嗯，晚安'), {
    afterReview: () => { afterCalls++; },
    reviewContext: () => '认识页的情况：有 2 页，还没有目录.md。',
    reviewConversations: () => { digestCalls++; return '【今日对话摘录】\n不应该出现'; },
    before: async worldDir => {
      await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-24T00:30:00.000Z', note: '睡觉', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' } }));
      await mkdir(join(worldDir, 'room'), { recursive: true });
      await writeFile(join(worldDir, 'room', 'self.md'), '我是早上的我');
      await writeFile(join(worldDir, 'alarm.md'), '## 每日回顾\n自定义完整回顾。\n');
    },
  });
  await createAgent(s.ctx, 'home-0'); await s.start();
  s.timers.advance(11 * 3_600_000); await s.idle();
  const text = textOf(s.requests[0]!);
  assert.match(text, /【我的时间】2026-10-23 今天挺清静，有想记的就往 [^\n]*diary 随手写两句，没有就睡。/);
  assert.doesNotMatch(text, /自定义完整回顾|1\. 日记|2\. 我|3\. 认识|4\. 笔记|认识页的情况|今日对话摘录/);
  assert.equal(afterCalls, 0);
  assert.equal(digestCalls, 0);
  assert.equal(existsSync(join(s.worldDir, 'room', 'self.history', '2026-10-23.md')), false);
  assert.deepEqual(s.store.read().review, { at: '2026-10-24T14:00:00.000Z', day: '2026-10-24' });
  const reviewMessage = s.requests[0]!.messages.find(message => message.source?.kind === 'dsh-world-life');
  assert.equal((reviewMessage?.source as { reviewWake?: true } | undefined)?.reviewWake, true);
});
test('started again from the console, a home without an alarm of her own is told she is back; one with her alarm waits for it', async t => {
  const back = await setup(t, () => textResponse('回来了'), { before: existingHome() });
  await createAgent(back.ctx, 'home-0');
  await back.life.start({ resumed: true }); back.timers.advance(0); await back.idle();
  assert.equal(back.requests.length, 1);
  assert.match(textOf(back.requests[0]!), /【我的时间】我回来了。TA把这个世界停了一阵/);
  assert.deepEqual(back.store.wakes().map(wake => wake.source), ['return']);

  // Only the morning fallback pending (say, the first wake failed): she is woken all the same.
  const fallback = await setup(t, () => textResponse('醒了'), { before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-24T00:00:00.000Z', note: '', setAt: '2026-10-23T02:00:00.000Z', source: 'fallback' } })); } });
  await createAgent(fallback.ctx, 'home-0');
  await fallback.life.start({ resumed: true }); fallback.timers.advance(0); await fallback.idle();
  assert.match(textOf(fallback.requests[0]!), /【我的时间】我回来了/);
  assert.deepEqual(fallback.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' }, 'the morning fallback stays');

  const waiting = await setup(t, () => textResponse('嗯'), { before: existingHome('看书') });
  await createAgent(waiting.ctx, 'home-0');
  await waiting.life.start({ resumed: true }); waiting.timers.advance(0); await waiting.idle();
  assert.ok(!waiting.requests.some(request => /我回来了/.test(textOf(request))), 'her own alarm speaks instead');
  assert.match(textOf(waiting.requests[0]!), /「看书」/);
});
test('a word of the plugin\'s own reaches a free home as a turn of its own, and never a stopped life', async t => {
  const s = await setup(t, () => textResponse('知道了'), { before: existingHome('看书') });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  const before = s.requests.length;
  assert.equal(await s.life.tell('外面有动静。'), true);
  await s.idle();
  assert.equal(s.requests.length, before + 1, 'one turn, nothing after it');
  assert.match(textOf(s.requests.at(-1)!), /外面有动静。/);
  s.life.stop();
  assert.equal(await s.life.tell('外面有动静。'), false);
});
test('her home\'s spending is counted per local day, and past the daily budget she is told once', async t => {
  let budget: number | undefined = 0.01;
  const usage = { inputTokens: 4000, outputTokens: 1000 };
  const s = await setup(t, request => (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' } as StreamChunk;
    yield { type: 'text-delta', index: 0, text: '嗯' } as StreamChunk;
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '嗯' } } as StreamChunk;
    yield { type: 'usage', usage } as StreamChunk;
    yield { type: 'finish', reason: { kind: 'stop' } } as StreamChunk;
    void request;
  })(), { before: existingHome('看书'), dailyBudget: () => budget });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  const step = stepCost(usage, 'test', new Date('2026-10-23T03:00:00Z'));
  const spend = () => s.store.read().spend;
  assert.equal(spend()?.day, '2026-10-23');
  assert.ok(Math.abs(spend()!.yuan - step * s.requests.length) < 1e-9, String(spend()?.yuan));
  const home = s.ctx.agents.get(SessionId('home-0'))!;
  home.followup(userMessage('再聊一句')); await s.idle();
  const told = s.requests.filter(request => /过了TA给我定的每天 0\.01 元/.test(textOf(request)));
  assert.equal(told.length > 0, true, 'told once spending passed 0.01');
  assert.equal(spend()?.reminded, true);
  home.followup(userMessage('又一句')); await s.idle();
  assert.equal(textOf(s.requests.at(-1)!).split('过了TA给我定的每天').length - 1, 1, 'not told again that day');
  // The console lists each turn, not each step: what started it, how many steps, what they cost in all.
  const asked = spend()!.turns!.find(each => each.trigger === 'DSH：再聊一句')!;
  assert.ok(asked && asked.ended && asked.steps >= 1, JSON.stringify(spend()!.turns));
  assert.equal(Math.round(asked.yuan * 1e9), Math.round(step * asked.steps * 1e9));
  assert.deepEqual([asked.hit, asked.miss, asked.out, asked.tools], [0, 4000 * asked.steps, 1000 * asked.steps, {}]);
  for (let more = 0; more < 8; more++) { home.followup(userMessage(`第 ${more} 句`)); await s.idle(); }
  assert.equal(spend()!.turns!.length, 8, 'never more than eight');
  assert.equal(spend()!.turns!.at(-1)!.trigger, 'DSH：第 7 句');
  budget = undefined;
});
test('a word of the plugin\'s own for her now that cannot reach her home is a fault in the console, cleared once one gets through', async t => {
  let failing = false;
  const s = await setup(t, () => textResponse('嗯'), {
    before: existingHome('看书'),
    host: host => ({ ...host, resolveAgent: id => failing ? Promise.reject(new Error('家打不开')) : host.resolveAgent(id) }),
  });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  failing = true;
  s.life.notice('（伙伴刚才按了停下。）'); await s.idle();
  assert.ok(s.faults().includes('插件给她的一句话没送到：家打不开'), s.faults().join('|'));
  assert.ok(!s.requests.some(request => /伙伴刚才按了停下/.test(textOf(request))));
  failing = false;
  s.life.notice('（伙伴刚才按了停下。）'); await s.idle();
  assert.ok(!s.faults().some(fault => fault.startsWith('插件给她的一句话没送到')), s.faults().join('|'));
  assert.match(textOf(s.requests.at(-1)!), /伙伴刚才按了停下/);
});
test('a home rebuilt while her own alarm is pending greets her at once, and the alarm still rings', async t => {
  const s = await setup(t, () => textResponse('新家'), { before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({
    version: 1, homeSessionId: 'archived-home', alarm: { at: '2026-10-23T04:00:00.000Z', note: '歇着', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' },
  })); } });
  s.archived.add('archived-home');
  await s.start();
  assert.equal(s.requests.length, 1, 'only the greeting, nothing after it');
  assert.match(textOf(s.requests[0]), /这是我的家/);
  assert.deepEqual(s.alarm(), { at: '2026-10-23T04:00:00.000Z', source: 'plan' });
  assert.equal(s.store.read().greeting, undefined);
  s.timers.advance(60 * 60_000); await s.idle();
  assert.match(textOf(s.requests.at(-1)!), /上次留的念头：「歇着」/);
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['first', 'plan']);
});
test('an alarm that came due while the app was closed is delivered late with the delay', async t => {
  const s = await setup(t, () => textResponse('醒啦'), { before: async worldDir => {
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-23T00:00:00.000Z', note: '早安', setAt: '2026-10-22T15:00:00.000Z', source: 'plan' } }));
  } });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.match(textOf(s.requests[0]), /「早安」。\n（晚了 3 小时/);
  assert.equal(s.store.wakes()[0].lateMs, 3 * 3_600_000);
});
test('timers run in short segments, so a wall-clock jump still delivers the alarm', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('plan_next', { after_minutes: 120, note: '午睡' }) : textResponse('醒了'));
  await s.start();
  s.timers.jump(2 * 3_600_000);
  s.timers.advance(5 * 60_000); await s.idle();
  assert.match(textOf(s.requests.at(-1)!), /「午睡」/);
});
test('retries back off on schedule even though timers run in short segments', async t => {
  let calls = 0;
  const s = await setup(t, () => textResponse('终于'), { host: host => ({ ...host, resolveAgent: id => ++calls >= 2 && calls <= 4 ? Promise.reject(new Error('home is busy')) : host.resolveAgent(id) }) });
  await s.life.start(); s.timers.advance(0); await s.idle();
  s.timers.advance(60_000); await s.idle();
  s.timers.advance(5 * 60_000); await s.idle();
  assert.ok(s.faults().some(fault => fault.includes('15 分钟后重试')));
  s.timers.advance(5 * 60_000); await s.idle(); s.timers.advance(5 * 60_000); await s.idle();
  assert.equal(s.requests.length, 0, 'a 5-minute segment does not cut the 15-minute retry short');
  s.timers.advance(5 * 60_000); await s.idle();
  assert.equal(s.requests.length, 1); assert.deepEqual(s.store.wakes().map(wake => wake.source), ['first']);
});
test('a failed delivery never fires a newer alarm before it is due', async t => {
  const { held, patch } = holdResolve(2);
  const s = await setup(t, () => textResponse('看书去'), { host: patch, before: existingHome('旧的') });
  await createAgent(s.ctx, 'home-0');
  await s.life.start(); s.timers.advance(0); await held.reached;
  s.life.planNext({ after_minutes: 30 }, '看书');
  held.fail!(new Error('home is busy')); await s.life.settled();
  s.timers.advance(60_000); await s.idle();
  assert.equal(s.store.wakes().length, 0); assert.equal(s.requests.length, 0);
  assert.deepEqual(s.alarm(), { at: '2026-10-23T03:30:00.000Z', source: 'plan' });
  s.timers.advance(29 * 60_000); await s.idle();
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['plan']);
  assert.match(textOf(s.requests[0]), /「看书」/);
});
test('plan_next while a delivery is resolving the home keeps the new alarm', async t => {
  const { held, patch } = holdResolve(2);
  const s = await setup(t, () => textResponse('好'), { host: patch, before: existingHome('旧的') });
  await createAgent(s.ctx, 'home-0');
  await s.life.start(); s.timers.advance(0); await held.reached;
  s.life.planNext({ after_minutes: 30 }, '新的');
  held.release!(); await s.idle();
  assert.equal(s.requests.length, 0, 'the replaced alarm is not delivered'); assert.equal(s.store.wakes().length, 0);
  assert.deepEqual(s.alarm(), { at: '2026-10-23T03:30:00.000Z', source: 'plan' });
  s.timers.advance(30 * 60_000); await s.idle();
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['plan']); assert.match(textOf(s.requests[0]), /「新的」/);
});
test('plan_next without a pending alarm keeps the plain text', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const playing = new Promise<void>(resolve => { entered = resolve; });
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('play_game', {}) : textResponse('好'));
  s.ctx.tools.register(testTool('play_game', async () => { entered(); await gate; return 'played'; }));
  await s.life.start(); s.timers.advance(0); await playing; await s.life.settled();
  assert.equal(s.alarm(), undefined);
  assert.equal(s.life.planNext({ after_minutes: 30 }, '看书'), '记下了，到 2026-10-23T12:30:00+09:00 提醒我。');
  release(); await s.idle();
});
test('plan_next says what it replaced, and the old note with it', async t => {
  const s = await setup(t, () => textResponse('好'));
  await s.start();
  assert.equal(s.alarm()?.source, 'fallback');
  // The plugin's own fallback is not her plan, so replacing it is not worth mentioning.
  assert.equal(s.life.planNext({ after_minutes: 30 }, ''), '记下了，到 2026-10-23T12:30:00+09:00 提醒我。');
  assert.equal(s.life.planNext({ after_minutes: 20 }, '看下一课'), '记下了，到 2026-10-23T12:20:00+09:00 提醒我。（换掉了原来 2026-10-23T12:30:00+09:00 的提醒。）');
  assert.equal(s.life.planNext({ after_minutes: 10 }, '只列检查'), '记下了，到 2026-10-23T12:10:00+09:00 提醒我。（换掉了原来 2026-10-23T12:20:00+09:00 的提醒：「看下一课」。）');
});
test('a relaxed reminder keeps its sampled delivery time through a restart', async t => {
  let draws = 0;
  const s = await setup(t, () => textResponse('好'), { alarmJitter: () => { draws++; return 0.1; } });
  await s.start();
  assert.match(s.life.planNext({ after_minutes: 30 }, '歇会儿'), /12:33:00/);
  assert.equal(s.store.read().alarm?.at, '2026-10-23T03:33:00.000Z');
  s.restart(); await s.start();
  assert.deepEqual(s.alarm(), { at: '2026-10-23T03:33:00.000Z', source: 'plan' });
  assert.equal(draws, 1);
  const before = s.requests.length;
  s.timers.advance(30 * 60_000); await s.idle();
  assert.equal(s.requests.length, before);
  s.timers.advance(3 * 60_000); await s.idle();
  assert.match(textOf(s.requests[before]!), /【我的时间】周五 12:33\n上次留的念头：「歇会儿」。/);
});
test('a new alarm clears the retry fault; one that cannot be saved is a fault but still rings', async t => {
  const { held, patch } = holdResolve(2);
  let failWrites = false;
  const s = await setup(t, () => textResponse('嗯'), { host: patch, before: existingHome('旧的'), store: store => ({ ...store, write: state => { if (failWrites) throw new Error('disk full'); store.write(state); } }) });
  await createAgent(s.ctx, 'home-0');
  await s.life.start(); s.timers.advance(0); await held.reached; held.fail!(new Error('home is busy')); await s.life.settled();
  assert.ok(s.faults().some(fault => fault.includes('分钟后重试')));
  s.life.planNext({ after_minutes: 10 }, '再来');
  assert.ok(!s.faults().some(fault => fault.includes('分钟后重试')));
  failWrites = true;
  assert.throws(() => s.life.planNext({ after_minutes: 20 }, '存不下'), /disk full/);
  assert.ok(s.faults().some(fault => fault.startsWith('闹钟没能保存：')));
  s.timers.advance(20 * 60_000); await s.idle();
  assert.match(textOf(s.requests.at(-1)!), /「存不下」/);
});
test('an alarm that was steered counts as delivered even when recording it fails', async t => {
  let failing = false;
  const s = await setup(t, () => textResponse('嗯'), { store: store => ({
    ...store,
    write: state => { if (failing) throw new Error('disk full'); store.write(state); },
    appendWake: record => { if (failing) throw new Error('disk full'); store.appendWake(record); },
  }) });
  await s.start();
  failing = true;
  await s.untilMorning();
  assert.equal(s.requests.length, 4);
  assert.ok(s.faults().some(fault => fault.startsWith('生活状态没能保存：')));
  s.timers.advance(60_000); await s.idle(); s.timers.advance(5 * 60_000); await s.idle();
  assert.equal(s.requests.length, 4, 'not retried');
});
test('a flush failure after steering does not enqueue a second alarm', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: existingHome() });
  const agent = await createAgent(s.ctx, 'home-0');
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '只响一次');
  const flush = s.ctx.sessions.flush.bind(s.ctx.sessions);
  let failed = false;
  s.ctx.sessions.flush = async session => {
    if (!failed && session.id === agent.id) { failed = true; throw new Error('flush failed'); }
    return flush(session);
  };
  s.timers.advance(60_000); await s.idle();
  s.timers.advance(6 * 60_000); await s.idle();
  assert.equal(failed, true);
  const wakes = agent.session.snapshotEvents().filter(event => event.type === 'user/message'
    && event.data.source.kind === 'dsh-world-life'
    && event.data.content.some(block => block.type === 'text' && block.text.includes('只响一次')));
  assert.equal(wakes.length, 1);
});
test('the detail of a step that finishes after midnight is listed under the new day', async t => {
  const usage = { inputTokens: 100, outputTokens: 10 };
  const s = await setup(t, () => (async function* () {
    s.timers.jump(1000);
    yield { type: 'usage', usage } as StreamChunk;
    yield* textResponse('嗯');
  })(), { before: existingHome() });
  const agent = await createAgent(s.ctx, 'home-0');
  await s.start();
  s.timers.jump(Date.parse('2026-10-23T14:59:59.500Z') - s.clock.now.getTime());
  agent.followup(userMessage('跨日')); await s.idle();
  const spend = s.life.snapshot().spend!;
  assert.equal(spend.day, '2026-10-24');
  assert.equal(spend.turns?.[0]?.trigger, 'DSH：跨日');
  assert.equal(spend.turns?.[0]?.steps, 1);
  assert.equal(spend.turns?.[0]?.yuan, spend.yuan);
  assert.equal(spend.turns?.[0]?.ended, true);
});
test('a fallback alarm that cannot be saved becomes a fault instead of breaking the turn', async t => {
  let failWrites = false;
  const s = await setup(t, () => textResponse('嗯'), {
    before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'home-0' })); },
    store: store => ({ ...store, write: state => { if (failWrites) throw new Error('disk full'); store.write(state); } }),
  });
  await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.life.snapshot().alarm?.source, 'fallback');
  failWrites = true;
  await s.untilMorning();
  assert.deepEqual(s.errors, []); assert.equal(s.requests.length, 3);
  assert.ok(s.faults().some(fault => fault.startsWith('断线保护闹钟没能保存：')));
  assert.equal(s.life.snapshot().alarm?.source, 'fallback');
  await s.untilMorning();
  assert.equal(s.requests.length, 6);
  assert.match(textOf(s.requests[4]!), /我上次没说接下来做什么/, 'the unsaved fallback still rings in this run');
});
test('a failing rename is a fault and retries on the same session', async t => {
  // Creation, the greeting's reopen and its first-turn rename fail; the next resolve retries.
  let renameFails = 3;
  const s = await setup(t, () => textResponse('嗯'), { host: host => ({
    ...host,
    rename: async (id, title) => { if (renameFails-- > 0) throw new Error('rename refused'); await host.rename(id, title); },
  }) });
  await s.life.start();
  s.timers.advance(0); await s.idle();
  const home = s.life.snapshot().homeSessionId!;
  assert.equal(s.created(), 1);
  assert.ok(s.faults().some(fault => fault.startsWith('家改名失败：')));
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['first']);
  await s.untilMorning();
  assert.equal(s.created(), 1); assert.equal(s.renamed.get(home), '鲸鲸的家');
  assert.ok(!s.faults().some(fault => fault.startsWith('家改名失败：')));
});
test('a reloaded runtime replaces the old registrations instead of stacking them', async t => {
  const s = await setup(t, () => textResponse('嗯'));
  const chat = await createAgent(s.ctx, 'chat');
  await s.start();
  const second = s.restart(); await second.start();
  await s.untilMorning();
  const home = toolNames(s.requests.at(-1)!);
  assert.equal(count(home, 'plan_next'), 1); assert.equal(count(home, 'read_diary'), 0);
  chat.followup(userMessage('hi')); await chat.whenIdle();
  assert.equal(count(toolNames(s.requests.at(-1)!), 'plan_next'), 1); assert.equal(count(toolNames(s.requests.at(-1)!), 'read_diary'), 0);
  assert.deepEqual(s.errors, []);
});
test('stop ends the life line: no delivery after it, and plan_next refuses', async t => {
  const { held, patch } = holdResolve(2);
  const s = await setup(t, () => textResponse('嗯'), { host: patch });
  await s.life.start();
  s.timers.advance(0); await held.reached;
  s.life.stop(); held.release!(); await s.idle();
  assert.equal(s.requests.length, 0); assert.equal(s.store.wakes().length, 0);
  assert.equal(s.store.read().greeting?.kind, 'arrival', 'the undelivered greeting stays saved');
  assert.throws(() => s.life.planNext({ after_minutes: 5 }, '还想'), /生活线已停止/);
});
test('a registration failure is a fault and never breaks agent creation', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: async worldDir => { await writeFile(join(worldDir, 'life.json'), JSON.stringify({ version: 1, homeSessionId: 'clash' })); } });
  s.ctx.on('agent/created', ({ agent }) => { if (agent.id === 'clash') agent.ctx.tools.register(testTool('plan_next', async () => 'x')); return undefined; });
  const clash = await createAgent(s.ctx, 'clash');
  assert.ok(clash);
  await s.start().catch(() => undefined);
  assert.ok(s.faults().some(fault => fault.startsWith('工具挂载失败：')));
});
test('home tool calls are logged with the outside-room flag and their outcome', async t => {
  const s = await setup(t, (_request, index) => index === 0 ? toolCall('pwsh', { command: 'Start-Process notepad' }) : index === 1 ? toolCall('broken', {}) : textResponse('写好了'));
  s.ctx.tools.register(testTool('pwsh', async () => 'ok'));
  s.ctx.tools.register(testTool('broken', async () => { throw new Error('boom'); }));
  await s.start();
  const [day] = s.store.activityDays();
  assert.deepEqual(s.store.activity(day).map(record => [record.tool, record.summary, record.outside, record.status]), [['pwsh', 'Start-Process notepad', true, 'ok'], ['broken', '{}', false, 'error']]);
});
test('compactions in world sessions are recorded for the console', async t => {
  const s = await setup(t, request => request.purpose === 'compaction' ? textResponse('摘要') : textResponse('reply ' + 'detail '.repeat(100)));
  await s.ctx.plugin(TokenMeter).await();
  await s.ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  await s.start();
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;
  assert.ok(await s.ctx.compaction.compactNow(home, new AbortController().signal));
  assert.equal(s.store.compactions().length, 1); assert.equal(s.store.compactions()[0].ok, true);
  assert.ok((s.store.compactions()[0].shadowedTokens ?? 0) > 0);
});
test('a compaction log that cannot be written is a fault', async t => {
  const s = await setup(t, request => request.purpose === 'compaction' ? textResponse('摘要') : textResponse('reply ' + 'detail '.repeat(100)), { store: store => ({ ...store, appendCompaction: () => { throw new Error('disk full'); } }) });
  await s.ctx.plugin(TokenMeter).await();
  await s.ctx.plugin(ToolFreeCompaction, { auto: false, timeZone: 'UTC', headroomTokens: 0, maxTokens: 128 }).await();
  await s.start();
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;
  assert.ok(await s.ctx.compaction.compactNow(home, new AbortController().signal));
  assert.ok(s.faults().some(fault => fault.startsWith('压缩记录写入失败：')));
});
test('home() opens the same home the alarm uses', async t => {
  const s = await setup(t, () => textResponse('嗯'));
  await s.start();
  assert.equal((await s.life.home()).id, s.life.snapshot().homeSessionId);
  assert.equal(s.created(), 1);
});
test('check_alarm tells her what is next; cancel_alarm puts her own alarm back to the morning fallback', async t => {
  const s = await setup(t, () => textResponse('嗯'));
  await s.start();
  assert.ok(['check_alarm', 'cancel_alarm'].every(name => toolNames(s.requests[0]!).includes(name)));
  assert.equal(s.life.checkAlarm(), '我现在没有自己定的闹钟。下一次会在 2026-10-24T09:00:00+09:00（还有 21 小时）按平常的时间叫我。');
  s.life.planNext({ after_minutes: 90 }, '看 B 站');
  assert.equal(s.life.checkAlarm(), '下次提醒在 2026-10-23T13:30:00+09:00（还有 1 小时 30 分），留的念头是「看 B 站」。');
  assert.equal(s.life.cancelAlarm(), '取消了 2026-10-23T13:30:00+09:00 的提醒：「看 B 站」。不另定的话，我就休息到 2026-10-24T09:00:00+09:00。');
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' });
  assert.equal(s.life.cancelAlarm(), '现在没有我自己定的闹钟，不用取消。下一次会在 2026-10-24T09:00:00+09:00 按平常的时间叫我。');
  assert.deepEqual(s.alarm(), { at: '2026-10-24T00:00:00.000Z', source: 'fallback' });
});
test('a world alarm.md shapes the wake messages and the tool descriptions; an unreadable one is a fault and the shipped wording is used', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: dir => writeFile(join(dir, 'alarm.md'), '## 第一次到家\n你好呀{{name}}，{{partner}}给你搭了个家。\n## plan_next 说明\n自己定的说明，例如 {{example}}\n') });
  await s.start();
  assert.match(textOf(s.requests[0]!), /【我的时间】你好呀鲸鲸，TA给你搭了个家。$/);
  assert.equal(s.requests[0]!.tools?.find(tool => tool.name === 'plan_next')?.description, '自己定的说明，例如 2026-10-23T21:00:00+09:00');
  assert.ok(!s.faults().some(fault => fault.includes('闹钟模板')));

  const broken = await setup(t, () => textResponse('嗯'), { before: dir => mkdir(join(dir, 'alarm.md')) });
  await broken.start();
  assert.match(textOf(broken.requests[0]!), /【我的时间】这是我的家。/);
  assert.ok(broken.faults().some(fault => /闹钟模板 .* 读不了，先用默认的/.test(fault)), broken.faults().join('|'));
});
test('group facts follow a custom alarm section without rewriting the file or waking an extra turn', async t => {
  const own = '## 闹钟响了\n我自己的闹钟措辞。\n';
  let facts: string | undefined = '微信：「家人」37 条未读，最后是爸爸（20 分钟前）';
  const s = await setup(t, () => textResponse('嗯'), { before: dir => writeFile(join(dir, 'alarm.md'), own), alarmContext: () => facts });
  await s.start();
  assert.doesNotMatch(textOf(s.requests.at(-1)!), /37 条未读/, 'the greeting is not a group wake');
  const before = s.requests.length;
  s.life.planNext({ after_minutes: 1 }, '读一会书');
  assert.equal(s.requests.length, before);
  s.timers.advance(60_000); await s.idle();
  assert.equal(s.requests.length, before + 2, 'the ring, then the ask; the facts wake nothing');
  assert.match(textOf(s.requests[before]!), /我自己的闹钟措辞。[\s\S]*微信：「家人」37 条未读/);
  assert.match(textOf(s.requests[before + 1]!), /【我的时间】还没留接下来的时间/, 'her own alarm.md has no such section, so the shipped one asks');
  assert.equal(await readFile(join(s.worldDir, 'alarm.md'), 'utf8'), own);
  facts = undefined; s.life.planNext({ after_minutes: 1 }, '接着读');
  s.timers.advance(60_000); await s.idle();
  const latest = s.requests[before + 2]!.messages.at(-1)!;
  assert.doesNotMatch(JSON.stringify(latest), /微信：/);
});
test('quiet wake facts travel with the planned wake, while a morning wake stays separate', async t => {
  const seen: string[][] = [];
  const s = await setup(t, () => textResponse('嗯'), { alarmContext: (now, agent, since) => {
    seen.push([now.toISOString(), agent.id, since]);
    return { text: '群里还是原样。', quiet: true };
  } });
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '晚点再来');
  s.timers.advance(60_000); await s.idle();
  const planned = s.requests[1]!.messages.at(-1)!;
  assert.deepEqual(planned.role === 'user' && planned.source, { kind: 'dsh-world-life', alarmWake: true, quietWake: true });
  assert.match(textOf(s.requests[1]!), /上次留的念头：「晚点再来」。\n\n群里还是原样。/);
  assert.deepEqual(seen[0], ['2026-10-23T03:01:00.000Z', s.life.snapshot().homeSessionId, '2026-10-23T03:00:00.000Z']);
  const close = s.requests[2]!.messages.at(-1)!;
  assert.deepEqual(close.role === 'user' && close.source, { kind: 'dsh-world-life', wakeClosing: true });
  s.timers.advance(2 * 60_000);
  s.life.planNext({ after_minutes: 1 }, '再喝口水');
  s.timers.advance(60_000); await s.idle();
  assert.deepEqual(seen[1], ['2026-10-23T03:04:00.000Z', s.life.snapshot().homeSessionId, '2026-10-23T03:01:00.000Z'], 'facts include contact during the previous wake');
  await s.untilMorning();
  const morning = s.requests.findLast(request => /我上次没说接下来做什么/.test(textOf(request)))!.messages.filter(message => message.role === 'user' && message.content.some(block => block.type === 'text' && block.text.includes('我上次没说接下来做什么'))).at(-1)!;
  assert.deepEqual(morning.role === 'user' && morning.source, { kind: 'dsh-world-life', alarmWake: true });
});

test('an occasional memory flash is appended to quiet planned wakes and its cooldown survives a restart', async t => {
  let quiet = false, draw = 0.8, samples = 0;
  const s = await setup(t, () => textResponse('嗯'), {
    alarmContext: () => ({ text: quiet ? '' : '【别处的动静】群里正在聊', quiet }),
    flashRandom: () => draw,
    memoryFlash: async () => { samples++; return { date: '2026-10-03', kind: 'conversation', text: '等发了工资想去看看那把机械键盘' }; },
  });
  await s.start();
  const wake = async () => {
    const before = s.requests.length;
    s.life.planNext({ after_minutes: 1 }, '过一阵看看');
    s.timers.advance(60_000); await s.idle();
    return textOf({ messages: [s.requests[before]!.messages.at(-1)!] } as GenerateOptions);
  };
  assert.doesNotMatch(await wake(), /【脑海一闪】/);
  quiet = true;
  assert.doesNotMatch(await wake(), /【脑海一闪】/);
  draw = 0.1;
  assert.match(await wake(), /【脑海一闪】刚才发呆不知怎么顺嘴想起 10-03 聊过的一句：「等发了工资想去看看那把机械键盘」。（只是随手闪过的旧念头，不用硬接，也没必要为此专门发消息；真想起什么再去翻原话。）$/);
  assert.equal(samples, 1);
  assert.equal(s.store.read().lastFlashAt, s.clock.now.toISOString());
  s.restart(); await s.start();
  assert.doesNotMatch(await wake(), /【脑海一闪】/);
  await s.untilMorning();
  assert.equal(samples, 1, 'the review and morning fallback do not sample');
});

test('partner outreach persists, and the alarm reflects the latest contact without changing its schedule', async t => {
  let contact: NonNullable<ReturnType<typeof createLifeRuntime>['contact']>;
  const s = await setup(t, () => textResponse('嗯'), {
    partner: { accounts: () => new Set(['wechat:friend', 'qq:42']) },
    alarmContext: now => ({ text: '', quiet: false, partnerFact: () => contact.fact('阿明', now.getTime()) }),
  });
  contact = s.life.contact!;
  await s.start();
  contact.receive('wechat:friend', '这道题还没讲完', s.clock.now.getTime() - 1_000);
  contact.sent('微信', '你想从哪儿接着讲？', s.clock.now.getTime());
  const fallback = s.store.read().alarm;
  assert.match(s.life.partnerAlarmHint()!, /下一次提醒要到 09:00/);
  assert.deepEqual(s.store.read().alarm, fallback);
  s.life.planNext({ after_minutes: 91 }, '待会儿看看');
  assert.match(s.life.partnerAlarmHint()!, /下一次提醒要到 13:31/);
  s.life.planNext({ after_minutes: 90 }, '待会儿看看');
  assert.equal(s.life.partnerAlarmHint(), undefined);
  s.life.planNext({ at: new Date(s.clock.now.getTime() + 30 * 60_000).toISOString() }, '回来看看');
  s.timers.advance(30 * 60_000); await s.idle();
  const wake = s.requests.flatMap(request => request.messages).find(message => message.source?.kind === 'dsh-world-life' && message.source.alarmWake)!;
  const text = wake.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
  assert.match(text, /【阿明这边】\n上次在微信收到阿明的话是 30 分钟前；30 分钟前发过一句，还没回。要不再问问？/);
  assert.doesNotMatch(text, /这道题还没讲完|你想从哪儿接着讲|第 \d+ 次/);
  assert.equal(s.store.read().unansweredPings, 1);
  contact.receive('qq:42', '从头讲吧', s.clock.now.getTime());
  assert.equal(s.store.read().unansweredPings, 0);
});
test('an alarm set from a chat session rings at home, not in the chat', async t => {
  const sessionOf = (request: GenerateOptions) => (request as { sessionId?: string }).sessionId;
  let asked = false;
  const s = await setup(t, request => {
    if (sessionOf(request) === 'chat' && !asked) { asked = true; return toolCall('plan_next', { after_minutes: 30, note: '提醒伙伴喝水' }); }
    return textResponse('嗯');
  });
  await s.start();
  const chat = await createAgent(s.ctx, 'chat');
  chat.followup(userMessage('半小时后提醒我喝水')); await chat.whenIdle();
  assert.equal(s.alarm()?.source, 'plan');
  const before = s.requests.length;
  s.timers.advance(30 * 60_000); await s.idle();
  const home = s.life.snapshot().homeSessionId!;
  const rung = s.requests.slice(before).filter(request => sessionOf(request) === home);
  assert.equal(rung.length, 2, 'the ring, then the ask');
  assert.match(textOf(rung[1]!), /【我的时间】还没留接下来的时间/);
  assert.match(textOf(rung[0]!), /【我的时间】周五 12:30\n上次留的念头：「提醒伙伴喝水」/);
  assert.ok(!s.requests.slice(before).some(request => sessionOf(request) === 'chat'));
});

/** A pre-step that holds (or fails) the first step carrying a word of the plugin's own, like a host still starting. */
function holdLifeStep(ctx: Context) {
  let release!: (outcome: 'run' | 'fail') => void;
  let reach!: () => void;
  const reached = new Promise<void>(resolve => { reach = resolve; });
  const outcome = new Promise<'run' | 'fail'>(resolve => { release = resolve; });
  let held = false;
  const dispose = ctx.on('agent/pre-step', async (payload, next) => {
    if (held || !payload.messages.some(message => message.source.kind === 'dsh-world-life')) return next();
    held = true; reach();
    if (await outcome === 'fail') throw new Error('host still starting');
    return next();
  }, { prepend: true });
  return { reached, release, dispose };
}
const lifeJson = async (worldDir: string) => JSON.parse(await readFile(join(worldDir, 'life.json'), 'utf8'));

test('an alarm whose turn takes it in but never starts a step goes back on the schedule and is sent again', async t => {
  const s = await setup(t, () => textResponse('嗯'), { before: existingHome('写日记') });
  await createAgent(s.ctx, 'home-0');
  const hold = holdLifeStep(s.ctx); t.after(hold.dispose);
  hold.release('fail');
  await s.start();
  assert.deepEqual(s.store.wakes(), [], 'not counted as delivered');
  assert.deepEqual(s.alarm(), { at: '2026-10-23T03:00:00.000Z', source: 'plan' }, 'her alarm is back, not replaced by the morning fallback');
  assert.ok(s.faults().some(fault => /^闹钟没开始，1 分钟后重新送：那一轮没开始就结束了（error）/.test(fault)), s.faults().join('|'));
  s.timers.advance(60_000); await s.idle();
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['plan']);
  assert.ok(!s.faults().some(fault => /闹钟/.test(fault)), s.faults().join('|'));
  assert.equal((await lifeJson(s.worldDir)).delivering, undefined);
  assert.match(textOf(s.requests.at(-1)!), /「写日记」/);
});

test('a word stuck before its first step is reported, and after a restart it is sent again unless it ran', async t => {
  for (const ran of [false, true]) {
    let samples = 0;
    const s = await setup(t, () => textResponse('嗯'), { before: existingHome('看书'),
      alarmContext: () => ({ text: '', quiet: true }), flashRandom: () => 0,
      memoryFlash: () => { samples++; return { kind: 'diary', date: '2026-10-01', text: '那天夜市很热闹。' }; },
    });
    const home = await createAgent(s.ctx, 'home-0');
    const hold = holdLifeStep(s.ctx); t.after(hold.dispose);
    await s.life.start(); s.timers.advance(0); await hold.reached;
    assert.equal((await lifeJson(s.worldDir)).delivering.what, '闹钟', 'written before the steer, so a crash still finds it');
    assert.equal(s.store.read().delivering?.flash, true);
    assert.equal(s.store.read().lastFlashAt, undefined, 'a pending wake has not used the cooldown');
    assert.deepEqual(s.store.wakes(), []);
    s.timers.advance(5 * 60_000);
    assert.ok(s.faults().some(fault => /^闹钟在 12:00 送进了家，5 分钟了这一轮还没开始$/.test(fault)), s.faults().join('|'));
    // The app goes away with the turn still open; whatever happens next is seen only from the log.
    const next = s.restart();
    hold.release(ran ? 'run' : 'fail'); await home.whenIdle();
    const before = s.requests.length;
    await next.start(); s.timers.advance(0); await s.idle();
    if (ran) {
      assert.deepEqual(s.store.wakes().map(wake => wake.source), ['plan'], 'counted once it is known to have run');
      assert.equal(s.requests.length, before, 'not sent twice');
      assert.equal(samples, 1, 'a flash already seen in the session log is not sampled again');
    } else {
      assert.deepEqual(s.store.wakes(), []);
      assert.equal(s.store.read().lastFlashAt, undefined);
      assert.ok(s.faults().some(fault => /^闹钟没开始，1 分钟后重新送：上次那一轮没开始就中断了/.test(fault)), s.faults().join('|'));
      s.timers.advance(60_000); await s.idle();
      assert.deepEqual(s.store.wakes().map(wake => wake.source), ['plan']);
      assert.match(textOf(s.requests.at(-1)!), /「看书」/);
    }
    assert.equal(s.store.read().lastFlashAt, s.clock.now.toISOString());
    assert.ok(!s.faults().some(fault => /这一轮还没开始/.test(fault)));
  }
});
const gated = () => { let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); return { gate, release: () => release() }; };
test('alarm facts that take a while are waited for and appear in the alarm', async t => {
  const g = gated();
  const s = await setup(t, () => textResponse('嗯'), { alarmContext: async () => { await g.gate; return 'bilibili/看未读：私信 2'; } });
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '看书');
  const before = s.requests.length;
  s.timers.advance(60_000); await tick();
  assert.equal(s.requests.length, before, 'nothing is sent while the facts are still coming');
  g.release(); await s.idle();
  assert.equal(s.requests.length, before + 2, 'the ring, then the ask');
  assert.match(textOf(s.requests[before]!), /bilibili\/看未读：私信 2/);
});
test('an alarm replaced while its facts are gathered is not sent stale; the new one goes out once', async t => {
  const g = gated();
  const told: string[] = [];
  const s = await setup(t, () => textResponse('嗯'), { alarmContext: async now => {
    await g.gate;
    return { text: '群里有新消息', quiet: false, commit: () => { told.push(now.toISOString()); } };
  } });
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '旧的闹钟');
  const before = s.requests.length;
  s.timers.advance(60_000); await tick();
  s.life.planNext({ after_minutes: 1 }, '新的闹钟');
  g.release(); await s.idle();
  assert.equal(s.requests.length, before, 'the replaced alarm sends nothing');
  assert.deepEqual(told, [], 'discarded facts stay unread');
  s.timers.advance(60_000); await s.idle();
  assert.equal(s.requests.length, before + 2);
  assert.match(textOf(s.requests[before]!), /新的闹钟/);
  assert.match(textOf(s.requests[before]!), /群里有新消息/);
  assert.doesNotMatch(textOf(s.requests[before]!), /旧的闹钟/);
  assert.deepEqual(told, ['2026-10-23T03:02:00.000Z']);
});
test('alarm facts that cannot be gathered never hold the alarm back; the console says so', async t => {
  const s = await setup(t, () => textResponse('嗯'), { alarmContext: async () => { throw new Error('页面没开'); } });
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '看书');
  const before = s.requests.length;
  s.timers.advance(60_000); await s.idle();
  assert.equal(s.requests.length, before + 2);
  assert.match(textOf(s.requests[before]!), /看书/);
  assert.ok(s.faults().some(fault => fault.includes('闹钟附加的信息没取到')), s.faults().join('|'));
});
test('alarm facts that never arrive are given up on after a while', async t => {
  const s = await setup(t, () => textResponse('嗯'), { alarmContext: () => new Promise<string | undefined>(() => {}) });
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '看书');
  const before = s.requests.length;
  s.timers.advance(60_000); await tick();
  assert.equal(s.requests.length, before);
  s.timers.advance(90_000); await s.idle();
  assert.equal(s.requests.length, before + 2);
  assert.ok(s.faults().some(fault => fault.includes('闹钟附加的信息没取到')), s.faults().join('|'));
});
test('stopping while alarm facts are gathered delivers nothing and keeps the alarm pending', async t => {
  const g = gated();
  const s = await setup(t, () => textResponse('嗯'), { alarmContext: async () => { await g.gate; return 'x'; } });
  await s.start();
  s.life.planNext({ after_minutes: 1 }, '看书');
  const before = s.requests.length;
  s.timers.advance(60_000); await tick();
  s.life.stop(); g.release(); await tick(); await tick();
  assert.equal(s.requests.length, before);
  assert.equal(s.alarm()?.source, 'plan');
});
test('room silence wakes once after 30m in daytime with partner context when only fallback is pending, and asks if unplanned', async t => {
  let contact!: NonNullable<ReturnType<typeof createLifeRuntime>['contact']>;
  const s = await setup(t, () => textResponse('我接着看书'), {
    partner: { accounts: () => new Set(['wechat:friend']) },
    alarmContext: now => ({ text: '', quiet: false, partnerFact: () => contact.fact('阿明', now.getTime()) }),
  });
  contact = s.life.contact!;
  await s.start();
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;
  const before = s.requests.length;
  contact.receive(undefined, '嗯 那我去原喽', s.clock.now.getTime());
  home.followup(userMessage('嗯 那我去原喽')); await s.idle();
  assert.equal(s.alarm()?.source, 'fallback');
  assert.ok(s.store.read().roomSilence, 'room silence wake is armed');

  s.timers.advance(29 * 60_000); await s.idle();
  assert.equal(s.requests.length, before + 1, 'not fired before 30 minutes');

  s.timers.advance(60_000); await s.idle();
  assert.equal(s.requests.length, before + 3, 'the silence wake, then the unplanned ask');
  assert.ok(!toolNames(s.requests[before + 1]!).includes('finish_turn'));
  assert.match(textOf(s.requests[before + 1]!), /【我的时间】周五 12:30[\s\S]*【阿明这边】\n上次在屋子里收到阿明的话是 30 分钟前：「嗯 那我去原喽」/);
  assert.doesNotMatch(textOf(s.requests[before + 1]!), /finish_turn|安静结束/);
  assert.match(textOf(s.requests[before + 2]!), /【我的时间】还没留接下来的时间/);
  assert.deepEqual(s.store.wakes().map(wake => wake.source), ['first', 'silence']);
  assert.equal(s.store.read().roomSilence, undefined);

  s.timers.advance(60 * 60_000); await s.idle();
  assert.equal(s.requests.length, before + 3, 'wakes strictly once for the same silence');
});
test('room silence is cleared by partner input or plan_next and stays silent at night', async t => {
  let contact!: NonNullable<ReturnType<typeof createLifeRuntime>['contact']>;
  let replyWithPlan = false;
  const s = await setup(t, () => {
    if (replyWithPlan) { replyWithPlan = false; return toolCall('plan_next', { after_minutes: 45, note: '定好了' }); }
    return textResponse('好');
  }, {
    partner: { accounts: () => new Set(['wechat:friend']) },
    alarmContext: now => ({ text: '', quiet: false, partnerFact: () => contact.fact('阿明', now.getTime()) }),
  });
  contact = s.life.contact!;
  await s.start();
  const home = s.ctx.agents.get(SessionId(s.life.snapshot().homeSessionId!))!;

  // Partner speaks via WeChat before 30m: pending room silence is cancelled.
  contact.receive(undefined, '等会儿聊', s.clock.now.getTime());
  home.followup(userMessage('等会儿聊')); await s.idle();
  assert.ok(s.store.read().roomSilence);
  s.timers.advance(15 * 60_000); await s.idle();
  contact.receive('wechat:friend', '我转微信了', s.clock.now.getTime());
  assert.equal(s.store.read().roomSilence, undefined);
  const afterWechat = s.requests.length;
  s.timers.advance(20 * 60_000); await s.idle();
  assert.equal(s.requests.length, afterWechat);

  // Plan set in the room does not arm room silence.
  replyWithPlan = true;
  contact.receive(undefined, '忙去啦', s.clock.now.getTime());
  home.followup(userMessage('忙去啦')); await s.idle();
  assert.equal(s.alarm()?.source, 'plan');
  assert.equal(s.store.read().roomSilence, undefined);

  // Clear plan back to fallback, advance to 23:10 Seoul (next +30m = 23:40 nighttime): does not arm.
  s.life.cancelAlarm();
  replyWithPlan = false;
  const to2310 = Date.parse('2026-10-23T14:10:00.000Z') - s.clock.now.getTime();
  s.timers.advance(to2310); await s.idle();
  contact.receive(undefined, '晚安前一句', s.clock.now.getTime());
  home.followup(userMessage('晚安前一句')); await s.idle();
  assert.equal(s.store.read().roomSilence, undefined);
});

const lastMsgText = (request: GenerateOptions) => textOf({ messages: [request.messages.at(-1)!] } as GenerateOptions);
const hasReflection = (requests: GenerateOptions[]) => requests.some(request => /\*\*收尾前的念头\*\*/.test(textOf(request)));

test('reflection runs once per home turn in blind mode without stateBlock, and never loops', async t => {
  const s = await setup(t, (request, index) => {
    if ((request as { sessionId?: string }).sessionId === 'chat') return textResponse('在');
    if (index === 0) return textResponse('好，我九点提醒你');
    if (index === 1) return toolCall('plan_next', { after_minutes: 60, note: '九点提醒' });
    return textResponse('');
  }, { before: existingHome(), reflectionMode: 'blind' });
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  home.followup(userMessage('帮我九点提醒一下')); await s.idle();
  assert.equal(s.requests.length, 3);
  assert.equal(turnsOf(home), 1);
  const reflected = s.requests[1]!.messages.at(-1)!;
  assert.deepEqual(reflected.role === 'user' && reflected.source, { kind: 'dsh-world-life', reflection: true });
  assert.match(lastMsgText(s.requests[1]!), /\*\*收尾前的念头\*\*/);
  assert.doesNotMatch(lastMsgText(s.requests[1]!), /\[客观状态\]/);
  assert.equal(s.alarm()?.source, 'plan');
  assert.equal(s.store.read().alarm?.note, '九点提醒');

  const chat = await createAgent(s.ctx, 'chat');
  chat.followup(userMessage('在吗')); await chat.whenIdle();
  assert.equal(s.requests.length, 4, 'non-home session never triggers reflection');
});

test('reflection injects stateBlock in state mode with actual alarm and tool call failures', async t => {
  const s = await setup(t, (_request, index) => {
    if (index === 0) return toolCall('memory_find', { query: '旧事' });
    if (index === 1) return toolCall('plan_next', { after_minutes: 0, note: 'too soon' });
    if (index === 2) return textResponse('记下了');
    return textResponse('');
  }, { before: existingHome(), reflectionMode: 'state' });
  s.ctx.tools.register(defineTool({
    name: 'memory_find',
    description: 'test',
    parameters: { query: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => '找到一条旧事',
  }));
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  home.followup(userMessage('帮我查查旧事顺便定个闹钟')); await s.idle();
  assert.equal(s.requests.length, 4);
  const prompt = lastMsgText(s.requests[3]!);
  assert.match(prompt, /\*\*收尾前的念头\*\*/);
  assert.match(prompt, /\[客观状态\]/);
  assert.match(prompt, /当前闹钟：fallback/);
  assert.match(prompt, /- memory_find\(\{"query":"旧事"\}\) -> 成功/);
  assert.match(prompt, /- plan_next\(\{"after_minutes":0,"note":"too soon"\}\) -> 失败: .*after_minutes 必须是正数/);
});

test('reflection skips reviewWake, askBeforeClosing alarm turns, dailyBudget-exceeded turns, and max-tokens turns', async t => {
  await t.test('reviewWake', async t => {
    const s = await setup(t, () => textResponse('回顾好了'), {
      reflectionMode: 'state',
      reviewHasConversations: () => true,
      before: worldDir => writeFile(join(worldDir, 'life.json'), JSON.stringify({
        version: 1, homeSessionId: 'home-0', alarm: { at: '2026-10-25T00:30:00.000Z', note: '睡觉', setAt: '2026-10-23T02:00:00.000Z', source: 'plan' },
      })),
    });
    await createAgent(s.ctx, 'home-0');
    await s.start();
    s.timers.advance(11 * 3_600_000); await s.idle();
    assert.equal(s.requests.length, 1);
    assert.equal(hasReflection(s.requests), false);
  });

  await t.test('askBeforeClosing', async t => {
    const s = await setup(t, () => textResponse('嗯'), { before: existingHome('起来'), reflectionMode: 'blind' });
    await createAgent(s.ctx, 'home-0');
    await s.start();
    assert.equal(s.requests.length, 2);
    assert.match(textOf(s.requests[1]!), /【我的时间】还没留接下来的时间/);
    assert.equal(hasReflection(s.requests), false);
  });

  await t.test('dailyBudget', async t => {
    const s = await setup(t, () => (async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' } as StreamChunk;
      yield { type: 'text-delta', index: 0, text: '嗯' } as StreamChunk;
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '嗯' } } as StreamChunk;
      yield { type: 'usage', usage: { inputTokens: 4000, outputTokens: 1000 } } as StreamChunk;
      yield { type: 'finish', reason: { kind: 'stop' } } as StreamChunk;
    })(), { before: existingHome(), reflectionMode: 'blind', dailyBudget: () => 0.0001 });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('聊聊')); await s.idle();
    assert.equal(s.store.read().spend?.reminded, true);
    assert.equal(hasReflection(s.requests), false);
  });

  await t.test('max-tokens', async t => {
    const s = await setup(t, () => (async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' } as StreamChunk;
      yield { type: 'text-delta', index: 0, text: '太长了' } as StreamChunk;
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '太长了' } } as StreamChunk;
      yield { type: 'finish', reason: { kind: 'max-tokens' } } as StreamChunk;
    })(), { before: existingHome(), reflectionMode: 'blind' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('写长点')); await s.idle();
    assert.equal(s.requests.length, 1);
    assert.equal(hasReflection(s.requests), false);
  });
});

test('reflection runs on ordinary alarmWake turns when askBeforeClosing did not fire (3-A)', async t => {
  const s = await setup(t, (_request, index) => {
    if (index === 0) return toolCall('plan_next', { after_minutes: 30, note: '接着忙' });
    if (index === 1) return textResponse('好的，继续');
    return textResponse('');
  }, { before: existingHome('起来'), reflectionMode: 'blind' });
  const home = await createAgent(s.ctx, 'home-0');
  await s.start();
  assert.equal(s.requests.length, 3);
  assert.equal(turnsOf(home), 1);
  assert.match(lastMsgText(s.requests[2]!), /\*\*收尾前的念头\*\*/);
  assert.ok(!s.requests.some(req => /还没留接下来的时间/.test(textOf(req))));
  assert.equal(s.alarm()?.source, 'plan');
});

test('queued reflection message is retracted by takeBackAsk on abort or incoming partner message, cross-session alarm edits block blind overwrite during reflection, and mid-turn start skips reflection', async t => {
  await t.test('abort retracts queued reflection message', async t => {
    const s = await setup(t, () => textResponse('好'), { before: existingHome(), reflectionMode: 'blind' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    let sawQueued = false;
    s.ctx.on('agent/turn-stopping', ({ agent }) => {
      if (agent !== home) return;
      sawQueued = home.inbox.nextStep.some(m => m.source.kind === 'dsh-world-life' && (m.source as { reflection?: true }).reflection === true);
      agent.cancel({ kind: 'user' }, { keepInbox: true });
    });
    home.followup(userMessage('记一下')); await s.idle();
    assert.equal(sawQueued, true);
    assert.equal(s.requests.length, 1);
    assert.equal(turnsOf(home), 1);
    assert.deepEqual([...home.inbox.nextStep, ...home.inbox.nextTurn], []);
  });

  await t.test('moveIn keeps old home reflectionAsk so takeBackAsk still retracts it when old home goes idle', async t => {
    const s = await setup(t, () => textResponse('好'), { before: existingHome(), reflectionMode: 'blind' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    let moved = false;
    s.ctx.on('agent/turn-stopping', async ({ agent }) => {
      if (agent !== home || moved) return;
      moved = true;
      s.archived.add('home-0');
      await s.life.home();
      home.cancel({ kind: 'user' }, { keepInbox: true });
    });
    home.followup(userMessage('记一下'));
    await home.whenIdle();
    assert.equal(moved, true);
    assert.notEqual(s.life.snapshot().homeSessionId, 'home-0');
    assert.deepEqual([...home.inbox.nextStep, ...home.inbox.nextTurn], []);
  });

  await t.test('incoming partner message retracts queued reflection message', async t => {
    const s = await setup(t, () => textResponse('好'), { before: existingHome(), reflectionMode: 'blind' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    let spoke = false;
    s.ctx.on('agent/turn-stopping', ({ agent }) => { if (agent === home && !spoke && home.inbox.nextStep.length) { spoke = true; home.steer(userMessage('补充一句')); } });
    home.followup(userMessage('先聊这个')); await s.idle();
    assert.equal(s.requests.length, 2);
    assert.match(lastMsgText(s.requests[1]!), /补充一句/);
    assert.doesNotMatch(lastMsgText(s.requests[1]!), /\*\*收尾前的念头\*\*/);
    assert.deepEqual([...home.inbox.nextStep, ...home.inbox.nextTurn], []);
  });

  await t.test('external planNext edit blocks blind overwrite during reflection', async t => {
    let edited = false;
    const s = await setup(t, (_request, index) => {
      if (index === 0) {
        if (!edited) { edited = true; s.life.planNext({ after_minutes: 45 }, '外部闹钟'); }
        return textResponse('好');
      }
      if (index === 1) return toolCall('plan_next', { after_minutes: 10, note: '反思覆盖' });
      return textResponse('原来已经改过了');
    }, { before: existingHome(), reflectionMode: 'state' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('晚点提醒我')); await s.idle();
    assert.equal(s.requests.length, 3);
    assert.match(lastMsgText(s.requests[1]!), /注意：本轮期间已有其他会话或调度更新过闹钟/);
    assert.match(JSON.stringify(s.requests[2]!.messages.at(-1)), /已有其他会话或调度更新了闹钟/);
    assert.equal(s.store.read().alarm?.note, '外部闹钟');
  });

  await t.test('external planNext edit blocks cancel_alarm during reflection', async t => {
    let edited = false;
    const s = await setup(t, (_request, index) => {
      if (index === 0) {
        if (!edited) { edited = true; s.life.planNext({ after_minutes: 45 }, '外部闹钟'); }
        return textResponse('好');
      }
      if (index === 1) return toolCall('cancel_alarm', {});
      return textResponse('那我不取消了');
    }, { before: existingHome(), reflectionMode: 'state' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('先歇会儿')); await s.idle();
    assert.equal(s.requests.length, 3);
    assert.match(JSON.stringify(s.requests[2]!.messages.at(-1)), /已有其他会话或调度更新了闹钟/);
    assert.equal(s.store.read().alarm?.note, '外部闹钟');
  });

  await t.test('non-reflection alarmWake or outside message steered after a reflection step resets activeTurn.reflecting', async t => {
    for (const kind of ['alarmWake', 'outside'] as const) {
      await t.test(kind, async t => {
        let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
        let entered!: () => void; const reflectingTool = new Promise<void>(resolve => { entered = resolve; });
        const s = await setup(t, (_request, index) => {
          if (index === 0) return textResponse('先聊一句');
          if (index === 1) return toolCall('slow_reflect_tool', {});
          if (index === 2) return toolCall('plan_next', { after_minutes: 30, note: `${kind}后重定` });
          return textResponse('重定好了');
        }, { before: existingHome(), reflectionMode: 'state' });
        s.ctx.tools.register(testTool('slow_reflect_tool', async () => { entered(); await gate; return 'checked'; }));
        const home = await createAgent(s.ctx, 'home-0');
        await s.start();
        if (kind === 'alarmWake') s.life.planNext({ after_minutes: 1 }, '定时响');
        const turnDone = (home.followup(userMessage('说说刚才的事')), s.idle());
        await reflectingTool;
        if (kind === 'alarmWake') {
          s.timers.advance(60_000);
          await s.life.settled();
        } else {
          s.life.planNext({ after_minutes: 45 }, '外部先定');
          home.steer(createUserMessage({ source: { kind: 'dsh-world-outside', form: 'ring' }, content: [{ type: 'text', text: '外面有人敲门' }] }));
        }
        release();
        await turnDone;
        assert.equal(s.requests.length, 4);
        assert.equal(s.store.read().alarm?.note, `${kind}后重定`);
        assert.doesNotMatch(JSON.stringify(s.requests[3]!.messages.at(-1)), /已有其他会话或调度更新了闹钟/);
      });
    }
  });

  await t.test('another session calling plan_next blocks blind overwrite during home reflection', async t => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void; const running = new Promise<void>(resolve => { entered = resolve; });
    const sessionOf = (request: GenerateOptions) => (request as { sessionId?: string }).sessionId;
    const s = await setup(t, request => {
      if (sessionOf(request) === 'chat') {
        return request.messages.at(-1)?.role === 'tool' ? textResponse('群里定好了') : toolCall('plan_next', { after_minutes: 50, note: '群里定的' }, 'chat-plan');
      }
      if (request.messages.at(-1)?.role === 'tool' && JSON.stringify(request.messages.at(-1)).includes('wait_step')) return textResponse('先聊着');
      if (lastMsgText(request).includes('**收尾前的念头**')) return toolCall('plan_next', { after_minutes: 15, note: '家里覆盖' }, 'home-reflect-plan');
      if (request.messages.at(-1)?.role === 'tool') return textResponse('不覆盖了');
      return toolCall('wait_step', {}, 'wait-call');
    }, { before: existingHome(), reflectionMode: 'state' });
    s.ctx.tools.register(testTool('wait_step', async () => { entered(); await gate; return 'done'; }));
    const home = await createAgent(s.ctx, 'home-0');
    const chat = await createAgent(s.ctx, 'chat');
    await s.start();
    home.followup(userMessage('先忙着'));
    await running;
    chat.followup(userMessage('五十分钟后提醒')); await chat.whenIdle();
    release(); await s.idle();
    assert.equal(s.store.read().alarm?.note, '群里定的');
    assert.ok(s.requests.some(req => sessionOf(req) === 'home-0' && JSON.stringify(req.messages.at(-1)).includes('已有其他会话或调度更新了闹钟')));
  });

  await t.test('same-turn step-1 plan_next can still be amended during reflection when unchanged externally', async t => {
    const s = await setup(t, (_request, index) => {
      if (index === 0) return toolCall('plan_next', { after_minutes: 20, note: '第一步定的' });
      if (index === 1) return textResponse('好的');
      if (index === 2) return toolCall('plan_next', { after_minutes: 35, note: '第二步改的' });
      return textResponse('');
    }, { before: existingHome(), reflectionMode: 'blind' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('帮我定个闹钟')); await s.idle();
    assert.equal(s.requests.length, 4);
    assert.equal(s.store.read().alarm?.note, '第二步改的');
  });

  await t.test('mid-turn startup skips reflection for the in-flight turn, then reflects on the next turn', async t => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void; const running = new Promise<void>(resolve => { entered = resolve; });
    const s = await setup(t, (_request, index) => {
      if (index === 0) return toolCall('wait_here', {});
      if (index === 1) return textResponse('弄完了');
      if (index === 2) return textResponse('下一轮好');
      return textResponse('');
    }, { before: existingHome(), reflectionMode: 'state' });
    s.ctx.tools.register(testTool('wait_here', async () => { entered(); await gate; return 'waited'; }));
    const home = await createAgent(s.ctx, 'home-0');
    home.followup(userMessage('先跑起来'));
    await running;
    await s.life.start();
    release(); await home.whenIdle(); await s.idle();
    assert.equal(s.requests.length, 2, 'mid-turn start skips reflection without turn/start');
    assert.equal(hasReflection(s.requests), false);

    home.followup(userMessage('下一轮')); await s.idle();
    assert.equal(s.requests.length, 4, 'next full turn runs reflection normally');
    assert.match(lastMsgText(s.requests[3]!), /\*\*收尾前的念头\*\*/);
  });

  await t.test('check_alarm in home reflection unblocks plan_next/cancel_alarm after external edit, while non-home check_alarm does not', async t => {
    let edited = false;
    let checked = false;
    const sessionOf = (request: GenerateOptions) => (request as { sessionId?: string }).sessionId;
    const s = await setup(t, request => {
      const last = request.messages.at(-1);
      if (last?.role === 'user' && lastMsgText(request).includes('晚点提醒')) {
        if (!edited) { edited = true; s.life.planNext({ after_minutes: 45 }, '外部闹钟'); }
        return textResponse('好');
      }
      if (last?.role === 'user' && lastMsgText(request).includes('**收尾前的念头**')) {
        return toolCall('plan_next', { after_minutes: 15, note: '未查重定' }, 'blind-retry-1');
      }
      if (last?.role === 'tool') {
        const text = JSON.stringify(last.content);
        if (!checked && text.includes('已有其他会话或调度更新了闹钟')) {
          checked = true;
          return toolCall('check_alarm', {}, 'home-check');
        }
        if (text.includes('外部闹钟')) {
          return toolCall('plan_next', { after_minutes: 25, note: '查过重定' }, 'home-replan');
        }
        return textResponse('查过重定好了');
      }
      return textResponse('');
    }, { before: existingHome(), reflectionMode: 'state' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('晚点提醒')); await s.idle();
    assert.equal(s.store.read().alarm?.note, '查过重定');
    assert.ok(s.requests.some(req => sessionOf(req) === 'home-0' && JSON.stringify(req.messages.at(-1)).includes('已有其他会话或调度更新了闹钟')));

    // Non-home session calling check_alarm must NOT unblock home's blocked reflection.
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
    let blockedStep = 0;
    const s2 = await setup(t, request => {
      if (sessionOf(request) === 'chat') {
        return request.messages.at(-1)?.role === 'tool' ? textResponse('群里看过了') : toolCall('check_alarm', {}, 'chat-check-2');
      }
      const last = request.messages.at(-1);
      if (last?.role === 'user' && lastMsgText(request).includes('测试跨会话')) {
        s2.life.planNext({ after_minutes: 50 }, '外部先定');
        return textResponse('好');
      }
      if (last?.role === 'user' && lastMsgText(request).includes('**收尾前的念头**')) {
        return toolCall('wait_gate', {}, 'wait-gate');
      }
      if (last?.role === 'tool') {
        if (blockedStep++ === 0) return toolCall('plan_next', { after_minutes: 10, note: '偷跑重定' }, 'home-sneak');
        return textResponse('还是得先自己查');
      }
      return textResponse('');
    }, { before: existingHome(), reflectionMode: 'state' });
    s2.ctx.tools.register(testTool('wait_gate', async () => { entered(); await gate; return 'ok'; }));
    const home2 = await createAgent(s2.ctx, 'home-0');
    const chat2 = await createAgent(s2.ctx, 'chat');
    await s2.start();
    home2.followup(userMessage('测试跨会话'));
    await waiting;
    chat2.followup(userMessage('帮我看看闹钟')); await chat2.whenIdle();
    release(); await s2.idle();
    assert.equal(s2.store.read().alarm?.note, '外部先定');
    assert.ok(s2.requests.some(req => sessionOf(req) === 'home-0' && JSON.stringify(req.messages.at(-1)).includes('已有其他会话或调度更新了闹钟')));
  });

  await t.test('a single reflection phase can edit or cancel its own alarm twice without false external-edit block', async t => {
    const s = await setup(t, (_request, index) => {
      if (index === 0) return textResponse('先聊着');
      if (index === 1) return toolCall('plan_next', { after_minutes: 20, note: '第一次定' }, 'refl-plan-1');
      if (index === 2) return toolCall('plan_next', { after_minutes: 35, note: '第二次改' }, 'refl-plan-2');
      if (index === 3) return toolCall('cancel_alarm', {}, 'refl-cancel');
      return textResponse('');
    }, { before: existingHome(), reflectionMode: 'state' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(userMessage('聊聊')); await s.idle();
    assert.equal(s.requests.length, 5);
    assert.equal(s.store.read().alarm?.source, 'fallback');
    assert.ok(!s.requests.some(req => JSON.stringify(req.messages.at(-1)).includes('已有其他会话或调度更新了闹钟')));
  });

  await t.test('home own mid-turn alarmWake does not trigger false external-alarm warning or block plan_next in 3-A reflection', async t => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void; const inTool = new Promise<void>(resolve => { entered = resolve; });
    const s = await setup(t, (_request, index) => {
      if (index === 0) return toolCall('slow_step', {}, 'slow-1');
      if (index === 1) return textResponse('闹钟响了先收着');
      if (index === 2) return toolCall('plan_next', { after_minutes: 25, note: '反思续定' }, 'refl-replan');
      return textResponse('');
    }, { before: existingHome(), reflectionMode: 'state' });
    s.ctx.tools.register(testTool('slow_step', async () => { entered(); await gate; return 'done'; }));
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    // Schedule an alarm to fire mid-turn while partner is talking.
    s.life.planNext({ after_minutes: 1 }, '中场提醒');
    const done = (home.followup(userMessage('边说边等')), s.idle());
    await inTool;
    s.timers.advance(60_000);
    await s.life.settled();
    release();
    await done;
    assert.equal(s.requests.length, 4);
    const reflReq = s.requests[2]!;
    assert.match(lastMsgText(reflReq), /\*\*收尾前的念头\*\*/);
    assert.doesNotMatch(lastMsgText(reflReq), /已有其他会话或调度更新过闹钟/);
    assert.doesNotMatch(JSON.stringify(s.requests[3]!.messages.at(-1)), /已有其他会话或调度更新了闹钟/);
    assert.equal(s.store.read().alarm?.note, '反思续定');
  });

  await t.test('dsh-world-reply-nudge turns never trigger reflection', async t => {
    const s = await setup(t, () => textResponse('[[silent]]'), { before: existingHome(), reflectionMode: 'state' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    home.followup(createUserMessage({ source: { kind: 'dsh-world-reply-nudge' }, content: [{ type: 'text', text: '对方还在等' }] }));
    await s.idle();
    assert.equal(s.requests.length, 1);
    assert.equal(hasReflection(s.requests), false);
  });

  await t.test('overlapping moveIn + immediate new-home reflection does not drop old-home reflectionAsk', async t => {
    const s = await setup(t, () => textResponse('好'), { before: existingHome(), reflectionMode: 'blind' });
    const home = await createAgent(s.ctx, 'home-0');
    await s.start();
    let moved = false;
    s.ctx.on('agent/turn-stopping', async ({ agent }) => {
      if (agent !== home || moved) return;
      moved = true;
      s.archived.add('home-0');
      const newHome = await s.life.home();
      newHome.followup(userMessage('新家直接聊'));
      await newHome.whenIdle();
      home.cancel({ kind: 'user' }, { keepInbox: true });
    });
    home.followup(userMessage('旧家最后一句'));
    await home.whenIdle();
    assert.equal(moved, true);
    assert.deepEqual([...home.inbox.nextStep, ...home.inbox.nextTurn], []);
  });
});
