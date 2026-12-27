import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { createCfcSdk } from 'dsh-world-core/internal/cfc/sdk';
import { createWorldClock } from 'dsh-world-core/internal/cfc/lifecycle';
import { formatLocalTime } from 'dsh-world-core/internal/timeContext';
import { createLockedDshPrivateHost } from 'dsh-world-core/internal/cfc/privateOutput';
import { privateMemoryReader, reflect } from 'dsh-world-core/internal/cfc/reflection';
import { classifyReflectionError } from 'dsh-world-core/internal/cfc/voiceArchive';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createMemory } from 'dsh-world-core/internal/memory';
import { record } from './fixtures.ts';
import { hostFixture, textResponse } from './hostFixture.ts';

const marker = 'PRIVATE-REFLECTION-TEST';
const voice = { innerVoice: marker, summary: '我还惦记着那次散步。', vLevel: 0, aLevel: 0, clueVLevel: 0, shareLevel: 2 };
const original = '旧事原文，仅供私下阅读';
const ts = '2026-12-15T12:00:00+08:00';
const later = '2026-12-15T15:00:00+08:00';

function competingUrges() {
  const sdk = createCfcSdk(undefined, undefined, undefined, { timeZone: 'Asia/Shanghai' });
  const at = '2026-12-15T15:00:00Z';
  const next = '2026-12-15T15:15:00Z';
  sdk.engine.onEvent({ type: 'self_emotional_hook', ts: '2026-12-15T14:00:00Z' });
  sdk.engine.onEvent({ type: 'reflected', ts: at, pulse_v: -.8, pulse_a: .4, clue_id: 'own', clue_urgency: .70 });
  return { ...sdk, at, next };
}

test('unified v4 expression_urge respects thought readability and threshold without duplicate wakes', () => {
  const { engine, at, next } = competingUrges();
  const probe = (t, patch = {}) => engine.probe(t, null, null, false, { waiting: true, ...patch });
  const first = probe(at);
  assert.equal(first.expression_urge, first.followup_urge);
  assert.ok(first.expression_urge > .45);
  assert.equal(first.action, 'expression');
  assert.equal(first.clue_id, 'own');
  assert.equal(probe(next, { waiting: false }).action, 'expression');
  // Under v4.3, once the thought is expressed or revoked after a 1h gap, urge drops cleanly to none.
  assert.equal(probe(at, { expressed: at }).action, 'none');
  assert.equal(probe(at, { canRead: () => false }).action, 'none');
  assert.equal(probe(at, { waiting: false, expressed: at }).action, 'none');
  assert.equal(probe(at, { waiting: false, canRead: () => false }).action, 'none');
  engine.setThresholds({ expression: .95 });
  assert.equal(probe(next, { waiting: false }).action, 'none');
  engine.setThresholds({ expression: .45 });
  assert.equal(probe(at).action, 'expression');
  assert.equal(probe(at, { expressed: at }).action, 'none');
});

test('neither old settings nor unanswered counts can scale or silence native CfC urges', () => {
  const { engine } = createCfcSdk();
  engine.onEvent({ type: 'self_emotional_hook', ts });
  const at = '2026-12-15T12:25:00+08:00';
  const raw = engine.evaluateRaw(at, null, { waiting: true });
  const initial = engine.probe(at, null, null, false, { waiting: true });
  assert.equal(initial.action, 'expression');
  for (const count of [0, 1, 2, 3, 10]) {
    const point = engine.probe(at, null, null, false, {
      waiting: true,
      policy: { enabled: true, unansweredDecay: .72, maxUnanswered: 3, reflectionMinCooldownMinutes: 30 },
      policyState: { unansweredProactiveCount: count, lastReflectionAt: at },
    });
    assert.equal(point.expression_urge, raw.expression_urge);
    assert.equal(point.reflection_urge, raw.reflection_urge);
    assert.deepEqual(point, initial);
  }
});

test('a silent expression stays consumed across restart and a change in the leading cause', () => {
  const { engine, weightsId, at } = competingUrges();
  const claims = [];
  let tick, now = at, canRead = true, checkpoint = { worldId: 'world', weightsId, anchor: engine.dumpState() };
  const clock = createWorldClock({
    worldId: 'world', engine, weightsId, tickMs: 1000, now: () => now, alarm: () => ({}),
    timers: { set: fn => { tick = fn; }, clear() {} },
    load: () => checkpoint, save: value => { checkpoint = value; },
    reflection: { waiting: () => true, canRead: () => canRead, expressed: () => undefined, ready: () => false },
    claim(point) { claims.push(point.action); return true; }, fault: assert.fail,
  });
  clock.start(); tick(); clock.stop();
  // Even after restart with the thought still readable, considered='expression' prevents duplicate claim.
  clock.start(); tick();
  assert.equal(clock.snapshot().current.action, 'expression');
  assert.deepEqual(claims, ['expression']);
  clock.stop();
});

function fixture(t, results, lifecycle = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worldDir = mkdtempSync(join(tmpdir(), 'cfc-reflection-'));
  const file = join(worldDir, 'cfc', 'state.json');
  const state = () => JSON.parse(readFileSync(file, 'utf8'));
  const calls = [], searches = [], reads = [], usage = [], sends = [], faults = [], vectors = [];
  let now = ts, available = true, canRead = true;
  const room = {
    begin: lifecycle.begin,
    reflectionMaxCalls: lifecycle.reflectionMaxCalls,
    provider: 'test', model: 'test', identity: () => '角色',
    allowed: () => available, spent: cost => usage.push(cost),
    excerpt: lifecycle.excerpt ?? (ref => canRead && ref === 'own' ? '可见摘录' : undefined),
    memory: lifecycle.memory ?? {
      async find(input) {
        searches.push(input);
        return { items: [{ ref: 'group', excerpt: 'FORBIDDEN' }, { ref: 'own', excerpt: '摘录' }] };
      },
      async read(input) { reads.push(input); return { ref: 'own', content: original }; },
    },
    host: {
      supports: () => true,
      async *dispatch(request) {
        calls.push(request);
        const text = JSON.stringify(await results.shift());
        yield { type: 'block-start', blockType: 'text', index: 0 };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  const world = createWorldCfc({
    worldId: 'world', worldDir, timeZone: 'Asia/Shanghai', observeOnly: false, moodPrompt: true,
    diagnosticLog: lifecycle.diagnosticLog,
    previewEnabled: lifecycle.previewEnabled,
    inlineScorer: lifecycle.inlineScorer ?? createInlineAffectScorer(),
    alarm: lifecycle.alarm ?? (() => ({})), now: () => new Date(now), fault: code => faults.push(code),
    reflection: () => room,
    thresholds: { expression: .95 },
    proactive: () => ({ homeSessionId: 'home', allow: () => true, enqueue(id, prompt) { sends.push({ id, prompt }); return true; } }),
  });
  const owner = world.start();
  world.event(owner, { type: 'partner_reply', ts });
  now = later;
  t.after(() => { world.stop(); rmSync(worldDir, { recursive: true, force: true }); });
  async function tick() { t.mock.timers.tick(1000); await setImmediate(); }
  return { world, tick, calls, worldDir, voices: () =>
    readFileSync(join(worldDir, 'cfc', 'inner-voice.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row)), searches, reads, vectors, usage, sends, state, faults, block() { available = false; },
    revoke() { canRead = false; }, advance(hours) { now = new Date(Date.parse(now) + hours * 3600000).toISOString(); } };
}

test('a superseded private preview cannot score or commit the previous letter', async t => {
  const old = Promise.withResolvers();
  const f = fixture(t, [old.promise], { previewEnabled: true });
  const result = f.world.previewInput({ triggerText: '我先回家了。' });
  await setImmediate();
  assert.equal(f.calls.length, 1);
  f.world.partnerArrived();
  const after = f.state();
  assert.equal(await Promise.race([result, setImmediate('still waiting')]), undefined,
    'a provider ignoring cancellation must not block the public turn');
  old.resolve({ innerVoice: '我有点担心。', vLevel: 0, aLevel: 0, focus: '先回家' });
  await setImmediate();
  assert.deepEqual(f.state(), after);
  assert.equal(existsSync(join(f.worldDir, 'cfc', 'inner-voice.jsonl')), false);
  assert.deepEqual(f.faults, []);
});

test('private samples append across the legacy rotation limit without overwriting earlier data', async t => {
  const f = fixture(t, [{ innerVoice: '我放心了。', vLevel: 0, aLevel: 0, expectsReply: false }]);
  const file = join(f.worldDir, 'cfc', 'inner-voice.jsonl');
  const old = '{"old":true}\n'.repeat(170000);
  writeFileSync(file, old);
  writeFileSync(file + '.1', 'older');
  f.world.observeOutput({ kind: 'chat', triggerText: '到家啦。', replyText: '好。' });
  await setImmediate();
  const data = readFileSync(file, 'utf8');
  assert.ok(data.startsWith(old));
  assert.equal(JSON.parse(data.slice(old.length)).innerVoice, '我放心了。');
  assert.equal(readFileSync(file + '.1', 'utf8'), 'older');
  assert.deepEqual(f.faults, []);
});

test('a blocked sample file reports a separate fault without losing the actual observation', async t => {
  const f = fixture(t, [{ innerVoice: '我在等他。', vLevel: 0, aLevel: 0, expectsReply: true }]);
  mkdirSync(join(f.worldDir, 'cfc', 'inner-voice.jsonl'));
  f.world.observeOutput({ kind: 'chat', triggerText: '快回家了。', replyText: '到了告诉我。' });
  await setImmediate();
  assert.ok(f.state().waitingSince);
  assert.deepEqual(f.faults, ['voiceArchive']);
});

test('disabling preview skips dispatch and keeps final observation active', async t => {
  const f = fixture(t, [{ innerVoice: '我放心了。', vLevel: 0, aLevel: 0, expectsReply: false }], { previewEnabled: false });
  const triggerText = '到家啦。';
  assert.equal(await f.world.previewInput({ triggerText }), undefined);
  assert.equal(f.calls.length, 0);
  assert.ok(f.world.observeOutput({ kind: 'chat', triggerText, replyText: '好，晚安。' }));
  await setImmediate();
  assert.equal(f.calls.length, 1);
  assert.equal(f.voices().length, 1);
  assert.deepEqual(f.faults, []);
});

test('a late private observation cannot reopen the wait after the partner has replied', async t => {
  const old = Promise.withResolvers();
  const f = fixture(t, [old.promise, { innerVoice: '知道他到家了，我放心了。', vLevel: 0, aLevel: 0, expectsReply: false }]);
  f.world.partnerArrived();
  assert.ok(f.world.observeOutput({ kind: 'chat', triggerText: '我先回家了。', replyText: '到家告诉我一声。' }));
  await setImmediate();
  assert.equal(f.calls.length, 1);
  f.world.partnerArrived();
  assert.ok(f.world.observeOutput({ kind: 'chat', triggerText: '到家啦。', replyText: '好，晚安。' }));
  await setImmediate();
  const closed = f.state();
  assert.equal(closed.waitingSince, undefined);
  assert.equal(closed.checkpoint.anchor.unansweredHookActive, false);
  old.resolve({ innerVoice: '我还在等他报平安。', vLevel: 0, aLevel: 0, expectsReply: true });
  await setImmediate();
  assert.deepEqual(f.state(), closed);
  assert.deepEqual(f.voices().map(v => v.innerVoice), ['知道他到家了，我放心了。']);
  assert.deepEqual(f.faults, []);
});

test('the clock defers one crossing through the alarm, then holds the timer until scoring commits', async t => {
  const pending = Promise.withResolvers();
  let running = true, starts = 0, finishes = 0;
  const f = fixture(t, [pending.promise], {
    alarm: () => ({ running }),
    begin() {
      starts++;
      return () => { finishes++; };
    },
  });
  await f.tick(); await f.tick();
  assert.equal(f.world.snapshot().current.blocked_by, 'alarm_in_progress');
  assert.equal(f.calls.length, 0);
  assert.equal(starts, 0);
  running = false;
  await f.tick(); await f.tick();
  assert.equal(f.calls.length, 1);
  assert.ok((f.calls[0].maxTokens ?? 0) >= 1024, 'reflection must leave enough maxTokens headroom for reasoning models');
  assert.equal(starts, 1);
  assert.equal(finishes, 0);
  pending.resolve(voice);
  await setImmediate();
  assert.equal(finishes, 1);
  assert.ok(f.state().checkpoint.anchor.thought);
  assert.equal(f.sends.length, 0);
  assert.deepEqual(f.faults, []);
});

test('a failed reflection releases the alarm timer even when no pulse can be committed', async t => {
  let releases = 0;
  const f = fixture(t, [{ reply: 'invalid' }], { begin: () => () => { releases++; } });
  await f.tick();
  assert.deepEqual(f.faults, ['reflection']);
  assert.equal(releases, 1);
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
  await f.tick();
  assert.equal(f.calls.length, 1, 'failed requests should not be retried on every clock tick');
});

test('reflection chooses scoped memory, changes VA privately and only expresses after an independent crossing', async t => {
  const f = fixture(t, [{ memory_find: '旧事' }, { memory_read: 1 }, voice]);
  const before = f.state().checkpoint.anchor;
  await f.tick();
  assert.equal(f.calls.length, 3);
  assert.equal(f.usage.length, 3);
  assert.equal(f.searches[0].query, '旧事');
  assert.equal(f.reads[0].ref, 'own');
  assert.doesNotMatch(JSON.stringify(f.calls), /FORBIDDEN/);
  assert.equal(f.voices().length, 1);
  assert.equal(f.voices()[0].innerVoice, marker);
  const after = f.state();
  assert.equal(after.checkpoint.recentThoughts[0].summary, voice.summary);
  assert.deepEqual(after.checkpoint.recentThoughts[0].memoryRefs, ['own']);
  assert.notDeepEqual(after.checkpoint.anchor.h, before.h);
  assert.equal(after.checkpoint.anchor.thought.ref, 'own');
  assert.equal(after.pending.length, 0);
  assert.equal(after.waitingSince, undefined);
  assert.deepEqual(after.checkpoint.anchor.deliveredClueIds, []);
  assert.equal(f.sends.length, 0);
  assert.doesNotMatch(JSON.stringify(after), /PRIVATE-REFLECTION|旧事原文/);
  f.world.stop(); f.world.start();
  const alarmNotice = f.world.moodNotice('alarm');
  assert.ok(alarmNotice.text.includes(voice.summary));
  assert.doesNotMatch(alarmNotice.text, /【此刻心境】/);
  assert.ok(f.world.moodNotice('chat').text.includes(voice.summary));
  // Consuming once clears pending thoughts for subsequent turns (including across restart), while keeping internal history for reflection.
  alarmNotice.consume();
  assert.equal(f.world.moodNotice('chat'), undefined);
  assert.equal(f.world.moodNotice('alarm'), undefined);
  f.world.stop(); f.world.start();
  assert.equal(f.world.moodNotice('chat'), undefined);
  assert.equal(f.world.moodNotice('alarm'), undefined);
  await f.tick();
  assert.equal(f.calls.length, 3);
  assert.equal(f.sends.length, 0);
  f.world.setThresholds({ expression: .08 });
  await f.tick();
  assert.equal(f.sends.length, 1);
  const [{ id, prompt }] = f.sends;
  assert.match(prompt, /可见摘录/);
  assert.doesNotMatch(prompt, /PRIVATE-REFLECTION/);
  assert.equal(f.world.startTrigger(id), true);
  assert.equal(f.state().waitingSince, undefined);
  f.world.settleTrigger(id, 'sent');
  assert.equal(f.state().pending.length, 0);
  assert.equal(f.state().waitingSince, undefined);
  assert.equal('policyState' in f.state(), false);
  const { engine } = createCfcSdk();
  engine.loadState(f.state().checkpoint.anchor);
  const expected = engine.probe(later, null, null, false, { waiting: false });
  assert.equal(f.state().checkpoint.afterEvent.expression_urge, expected.expression_urge);
  assert.equal(f.state().checkpoint.afterEvent.valence, expected.valence);
  assert.equal(expected.expression_urge, engine.evaluateRaw(later, null, { waiting: false }).expression_urge);
  const samples = f.voices();
  assert.deepEqual(samples.map(row => row.kind), ['reflection']);
  assert.equal(samples[0].ref, 'own');
  assert.deepEqual(samples[0].memoryRefs, ['own']);
  assert.ok(Number.isFinite(Date.parse(samples[0].triggeredAt)));
  assert.doesNotMatch(JSON.stringify(samples), /旧事原文|可见摘录/);
  assert.deepEqual(f.state().checkpoint.anchor.deliveredClueIds, ['own']);
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
  assert.deepEqual(f.faults, []);
});

test('private reflection follows a second association and commits only the chosen thought and final scores', async t => {
  const final = Promise.withResolvers();
  const f = fixture(t, [
    { memory_find: '散步' }, { memory_read: 1 }, { memory_find: '木桥' }, { memory_read: 2 }, final.promise,
  ], {
    inlineScorer: createInlineAffectScorer(),
    excerpt: ref => ref.startsWith('allowed-') ? '可读' : undefined,
    memory: {
      async find({ query }) {
        return { items: [{ ref: 'group', excerpt: 'GROUP-SECRET' }, { ref: 'allowed-' + query, excerpt: query }] };
      },
      async read({ ref }) { return { ref, content: ref === 'allowed-散步' ? '一座木桥' : '河畔的风' }; },
    },
  });
  const before = f.state().checkpoint.anchor;
  await f.tick();
  assert.equal(f.calls.length, 5);
  assert.deepEqual(f.state().checkpoint.anchor, before);
  assert.equal(existsSync(join(f.worldDir, 'cfc', 'inner-voice.jsonl')), false);
  assert.match(JSON.stringify(f.calls[2]), /一座木桥/);
  assert.match(JSON.stringify(f.calls[4]), /河畔的风/);
  assert.doesNotMatch(JSON.stringify(f.calls), /GROUP-SECRET|allowed-/);
  final.resolve({ ...voice, memoryId: 1, vLevel: 1, aLevel: -1, clueVLevel: 2, shareLevel: 2 });
  await setImmediate();
  assert.deepEqual(f.faults, []);
  assert.equal(f.usage.length, 5);
  assert.equal(f.voices().length, 1);
  const [sample] = f.voices();
  assert.equal(sample.reflectionCalls, 5);
  assert.equal(sample.ref, 'allowed-散步');
  assert.deepEqual(sample.memoryRefs, ['allowed-散步', 'allowed-木桥']);
  assert.deepEqual(sample.pulse, { pulse_v: .22, pulse_a: -.15, clue_valence: .48, clue_urgency: .48 });
  assert.equal(f.state().checkpoint.recentThoughts.length, 1);
  assert.equal(f.state().checkpoint.anchor.thought.ref, sample.ref);
  assert.equal(f.voices().length, 1);
  assert.equal(f.sends.length, 0);
  assert.doesNotMatch(JSON.stringify([f.state(), sample]), /一座木桥|河畔的风/);
});

test('reflection can page a search and a long record, then finish on a new idea', async t => {
  const cursors = [], offsets = [];
  const f = fixture(t, [
    { memory_find: '旧事' }, { memory_find: '旧事' }, { memory_read: 1 }, { memory_read: 1 },
    { ...voice, memoryId: null },
  ], {
    memory: {
      async find({ cursor }) {
        cursors.push(cursor);
        return cursor ? { items: [{ ref: 'own', excerpt: '摘录' }] } : { items: [], nextCursor: 'PRIVATE-CURSOR' };
      },
      async read({ ref, offset = 0 }) {
        offsets.push(offset);
        return offset ? { ref, content: '下半页' } : { ref, content: '上半页', nextOffset: 3 };
      },
    },
  });
  await f.tick();
  assert.deepEqual(cursors, [undefined, 'PRIVATE-CURSOR']);
  assert.deepEqual(offsets, [0, 3]);
  assert.match(JSON.stringify(f.calls.at(-1)), /上半页.*下半页/);
  assert.doesNotMatch(JSON.stringify(f.calls), /PRIVATE-CURSOR/);
  assert.equal(f.voices()[0].ref, null);
  assert.deepEqual(f.voices()[0].memoryRefs, ['own']);
  assert.equal(f.state().checkpoint.anchor.thought.ref, null);
});

test('the last budgeted request only accepts a final thought, never another lookup', async t => {
  const f = fixture(t, [{ memory_find: '散步' }, { memory_read: 1 }, voice], { reflectionMaxCalls: 2 });
  await f.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.searches.length, 1);
  assert.deepEqual(f.faults, ['reflection']);
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
  assert.equal(f.reads.length + f.sends.length, 0);
  const errorFile = join(f.worldDir, 'cfc', 'errors.jsonl');
  const errors = readFileSync(errorFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].slot, 'reflection');
  assert.equal(errors[0].reason, 'budget_exhausted');
  assert.equal(errors[0].call, 2);
  assert.equal(errors[0].phase, 'validate');
  assert.equal(errors[0].revisionChanged, false);
  assert.equal(errors[0].ledgerPending, false);
  assert.equal(errors[0].provider, 'test');
  assert.equal(errors[0].model, 'test');
  assert.equal(typeof errors[0].durationMs, 'number');
  assert.doesNotMatch(JSON.stringify(errors[0]), new RegExp(marker));
});

test('reflection error logging respects diagnosticLog: false and classifies/redacts errors safely', async t => {
  const f = fixture(t, [{ reply: 'invalid' }], { diagnosticLog: false });
  await f.tick();
  assert.deepEqual(f.faults, ['reflection']);
  assert.equal(existsSync(join(f.worldDir, 'cfc', 'errors.jsonl')), false);

  const syntax = new SyntaxError(`Unexpected token '${marker}' in JSON at position 10`);
  assert.deepEqual(classifyReflectionError(syntax, { callAborted: false, outerAborted: false, localAborted: false }), {
    reason: 'invalid_json',
    errorName: 'SyntaxError',
    message: 'JSON parse error',
  });
  assert.equal(
    classifyReflectionError(new Error('Reflection expired'), { callAborted: true, outerAborted: false, localAborted: false }).reason,
    'timeout',
  );
  assert.equal(
    classifyReflectionError(new Error('Reflection expired'), { callAborted: false, outerAborted: false, localAborted: false }).reason,
    'expired',
  );
  assert.equal(
    classifyReflectionError(Object.assign(new Error('rate limited\nline2'), { status: 429 }), { callAborted: false, outerAborted: false, localAborted: false }).reason,
    'http_error',
  );
});

test('a reflection loop cannot bind an unread search result as a clue', async t => {
  const f = fixture(t, [{ memory_find: '散步' }, { ...voice, memoryId: 1 }]);
  await f.tick();
  assert.deepEqual(f.faults, ['reflection']);
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
  assert.equal(f.reads.length + f.sends.length, 0);
});

test('a new message releases a reflection loop stuck mid-lookup without waiting for the reader', async t => {
  const pending = Promise.withResolvers();
  let releases = 0;
  const f = fixture(t, [{ memory_find: '散步' }, { memory_read: 1 }, voice], {
    begin: () => () => { releases++; },
    memory: {
      async find() { return { items: [{ ref: 'own', excerpt: '散步' }] }; },
      read: () => pending.promise,
    },
  });
  await f.tick();
  f.world.partnerArrived();
  await setImmediate();
  assert.equal(releases, 1);
  pending.resolve({ ref: 'own', content: '散步' });
  await setImmediate();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.faults, []);
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
});

test('a revoked excerpt stops the next lookup even when the model already requested it', async t => {
  const next = Promise.withResolvers();
  const f = fixture(t, [{ memory_find: '旧事' }, next.promise, voice]);
  await f.tick();
  f.revoke();
  next.resolve({ memory_read: 1 });
  await setImmediate();
  assert.equal(f.reads.length, 0);
  assert.equal(f.calls.length, 2);
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
});

test('chat carries only an unconsumed thought and revoking its memory permission hides it', async t => {
  const f = fixture(t, [{ memory_find: '旧事' }, { memory_read: 1 }, voice]);
  await f.tick();
  const chat = f.world.moodNotice('chat');
  assert.ok(chat.text.includes(voice.summary));
  assert.doesNotMatch(chat.text, /【此刻心境】|PRIVATE-REFLECTION/);
  f.revoke();
  assert.equal(f.world.moodNotice('chat'), undefined);
  assert.equal(f.world.moodNotice('alarm'), undefined);
});

test('the next private reflection receives a separate summary without replaying the private voice', async t => {
  const f = fixture(t, [voice, { innerVoice: marker, summary: '我想去看看黄昏的云。', vLevel: 0, aLevel: 0, clueVLevel: null, shareLevel: 0 }]);
  await f.tick();
  f.advance(4);
  f.world.setThresholds({ recall: .05, expression: .95 });
  await f.tick();
  assert.equal(f.calls.length, 2);
  assert.ok(JSON.stringify(f.calls[1]).includes(voice.summary));
  assert.ok(!JSON.stringify(f.calls[1]).includes(marker));
  assert.equal(f.state().checkpoint.recentThoughts.length, 2);
});

test('reflection needs no clue or lookup, a silent expression never repeats or creates a receipt for delivery', async t => {
  const f = fixture(t, [voice]);
  await f.tick();
  assert.equal(f.state().checkpoint.anchor.thought.ref, null);
  assert.equal(f.searches.length, 0);
  f.world.setThresholds({ expression: .05 });
  await f.tick();
  assert.equal(f.world.startTrigger(f.sends[0].id), true);
  f.world.settleTrigger(f.sends[0].id, 'silent');
  assert.equal(f.state().pending.length, 0);
  f.world.stop(); f.world.start();
  await f.tick();
  assert.equal(f.sends.length, 1);
  assert.equal(f.voices().filter(v => v.stage === 'committed').length, 1);
  assert.equal(f.state().terminal[0].status, 'silent');
  assert.equal(f.state().waitingSince, undefined);
  assert.deepEqual(f.faults, []);
});

for (const cause of ['input', 'stop', 'busy']) test('discard late private work on ' + cause, async t => {
  const wait = Promise.withResolvers();
  const f = fixture(t, [wait.promise]);
  await f.tick(); await f.tick();
  assert.equal(f.calls.length, 1);
  if (cause === 'input') f.world.partnerArrived();
  if (cause === 'stop') f.world.stop();
  if (cause === 'busy') f.block();
  wait.resolve(voice);
  await setImmediate();
  assert.equal(f.state().checkpoint.anchor.thought, undefined);
  assert.equal(f.sends.length, 0);
});

test('unknown memory ordinal and public reply are rejected before any embedding', async t => {
  const f = fixture(t, [{ memory_find: '旧事' }, { memory_read: 2, reply: '不应出现' }]);
  await f.tick(); await f.tick();
  assert.deepEqual(f.faults, ['reflection']);
  assert.equal(f.sends.length + f.reads.length, 0);
});

test('the first action after a neutral exchange depends on whether an answer is expected', () => {
  const firstAction = type => {
    const { engine } = createCfcSdk();
    engine.onEvent({ type, ts, pulse_v: 0, pulse_a: 0 });
    for (let minute = 1; minute <= 180; minute++) {
      const at = formatLocalTime(new Date(Date.parse(ts) + minute * 60_000), 'Asia/Shanghai');
      const point = engine.probe(at);
      if (point.action !== 'none') return point;
    }
    assert.fail('expected a spontaneous action during three hours of quiet');
  };
  const quiet = firstAction('partner_reply');
  assert.equal(quiet.action, 'reflection');
  assert.equal(quiet.mood_label, 'calm');
  assert.equal(firstAction('self_emotional_hook').action, 'expression');
});

test('time alone may awaken reflection, never expression, and existing priority gates still apply', () => {
  const { engine } = createCfcSdk();
  engine.onEvent({ type: 'partner_reply', ts });
  const anchor = engine.dumpState();
  assert.equal(engine.probe(later, null, null, false).action, 'reflection');
  assert.equal(engine.probe(later, 1, null, false).action, 'reflection');
  assert.equal(engine.probe(later, 0, null, true).blocked_by, 'alarm_in_progress');
  assert.equal(engine.probe('2026-12-16T02:00:00+08:00', null, null, false).blocked_by, 'sleep_window');
  assert.deepEqual(engine.dumpState(), anchor);
  engine.partnerArrived(true);
  const arrived = engine.probe(later, null, null, false);
  assert.equal(arrived.blocked_by, null);
  assert.equal(arrived.action, 'reflection');
});

test('one private pulse can trigger expression without replaying the pulse, and partner arrival cancels it', () => {
  const { engine } = createCfcSdk();
  const start = '2026-12-15T15:00:00+08:00';
  engine.onEvent({ type: 'partner_reply', ts: '2026-12-15T12:00:00+08:00' });
  engine.onEvent({ type: 'reflected', ts: start, pulse_v: -.75, pulse_a: .45, clue_urgency: .7 });
  const anchor = engine.dumpState();
  const late = '2026-12-15T15:15:00+08:00';
  assert.equal(engine.probe(late, null, null, false).action, 'expression');
  assert.deepEqual(engine.dumpState(), anchor);
  engine.partnerArrived();
  assert.notEqual(engine.probe(late, null, null, false).action, 'expression');
});

test('DSH private adapter and SQLite keep each step of a reflection loop private across searches', async t => {
  const responses = [
    { memory_find: '潮汐' }, { memory_read: 1 }, { memory_find: '晚霞' }, { memory_read: 2 },
    { ...voice, memoryId: 1 },
  ];
  const calls = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    calls.push(request);
    return textResponse(JSON.stringify(responses.shift()));
  });
  let publicCalls = 0;
  ctx.on('llm/stream', (request, next) => { publicCalls++; return next(); });
  const timeZone = 'Asia/Shanghai';
  const store = createArchiveStore({ worldId: 'fish', root, timeZone, agentPreset: 'companion' });
  cleanup.push(() => store.close());
  const memory = createMemory({ store: store.memory, timeZone, sources: { diaryDir: join(root, 'diary') }, visible: () => true });
  await store.commitRecords([
    record('a1', { role: 'user', sourceSessionId: 'home', content: '潮汐公园的晚霞很美' }),
    record('a2', { role: 'user', sourceSessionId: 'group', conversationType: 'group', content: '潮汐 GROUP-SECRET' }),
    record('a3', { role: 'user', sourceSessionId: 'external', conversationType: 'private', speakerId: 'qq:other', content: '潮汐 PRIVATE-SECRET' }),
    record('a4', { role: 'user', sourceSessionId: 'home', content: '晚霞映红了远处的小船' }),
    record('a5', { role: 'user', sourceSessionId: 'group', conversationType: 'group', content: '晚霞 GROUP-SECRET' }),
  ]);
  const result = await reflect({
    provider: 'test', model: 'test', identity: () => '角色', allowed: () => true, spent() {},
    host: createLockedDshPrivateHost(ctx.llm, () => true), memory,
    excerpt: privateMemoryReader(store.memory, 'home', () => true, () => new Set(['qq:owner'])),
  }, { ts, mood_label: 'calm', clue_id: null }, new AbortController().signal, () => true, new Set(), undefined, createInlineAffectScorer());
  assert.equal(result.context, '潮汐公园的晚霞很美');
  assert.equal(result.innerVoice, marker);
  assert.equal(publicCalls, 0);
  assert.equal(ctx.agents.list().length, 0);
  assert.equal(calls.length, 5);
  assert.equal(result.memoryRefs.length, 2);
  assert.match(JSON.stringify(calls.at(-1)), /晚霞映红了远处的小船/);
  assert.ok(result.memoryRefs.every(ref => !JSON.stringify(calls).includes(ref)));
  assert.ok(JSON.stringify(calls[0]).includes('不在原地反复咀嚼'));
  assert.doesNotMatch(JSON.stringify(calls), /GROUP-SECRET|PRIVATE-SECRET/);
});

test('reflection receives diary and wiki catalogs and can find/read wiki & diary pages while still blocking group/stranger records', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const responses = [{ memory_find: '章鱼' }, { memory_read: 1 }, voice];
  const calls = [];
  const { ctx, root, cleanup } = await hostFixture(t, request => {
    calls.push(request);
    return textResponse(JSON.stringify(responses.shift()));
  });
  const timeZone = 'Asia/Shanghai';
  const diaryDir = join(root, 'diary');
  const wikiDir = join(root, 'room', '认识');
  mkdirSync(diaryDir, { recursive: true });
  mkdirSync(wikiDir, { recursive: true });
  writeFileSync(join(diaryDir, '2026-12-16.md'), '## 傍晚记事\n今天傍晚看了海面。');
  writeFileSync(join(wikiDir, '章鱼的睡眠.md'), '## 活跃睡眠\n章鱼睡觉时皮肤会变色，像在做梦。');
  const store = createArchiveStore({ worldId: 'fish', root, timeZone, agentPreset: 'companion' });
  cleanup.push(() => store.close());
  const memory = createMemory({ store: store.memory, timeZone, sources: { diaryDir, wikiDir }, visible: () => true });
  await store.commitRecords([
    record('g1', { role: 'user', sourceSessionId: 'group', conversationType: 'group', content: '章鱼 GROUP-SECRET' }),
    record('s1', { role: 'user', sourceSessionId: 'external', conversationType: 'private', speakerId: 'qq:other', content: '章鱼 PRIVATE-SECRET' }),
  ]);
  const result = await reflect({
    provider: 'test', model: 'test', identity: () => '角色', allowed: () => true, spent() {},
    host: createLockedDshPrivateHost(ctx.llm, () => true), memory,
    excerpt: privateMemoryReader(store.memory, 'home', () => true, () => new Set(['qq:owner']), { diaryDir, wikiDir }),
  }, { ts, mood_label: 'calm', clue_id: null }, new AbortController().signal, () => true, new Set(), undefined, createInlineAffectScorer());
  assert.ok(JSON.stringify(calls[0]).includes('2026-12-16'));
  assert.ok(JSON.stringify(calls[0]).includes('章鱼的睡眠'));
  assert.ok(result.context.includes('章鱼睡觉时皮肤会变色'));
  assert.ok(result.ref);
  assert.equal(calls.length, 3);
  assert.doesNotMatch(JSON.stringify(calls), /GROUP-SECRET|PRIVATE-SECRET/);
});
