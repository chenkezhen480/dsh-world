import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';

test('World CfC saves the stop view without moving the anchor and resumes the same curve', t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const stateFile = join(worldDir, 'cfc', 'state.json');
  const faults = [];
  let now = new Date('2026-12-14T07:00:00Z');
  const make = (observeOnly = false) => createWorldCfc({ worldId: 'w', worldDir, timeZone: 'Asia/Shanghai', observeOnly,
    moodPrompt: true, now: () => now, alarm: () => ({}), fault: code => faults.push(code) });
  const cfc = make();
  t.after(() => cfc.stop());
  assert.equal(cfc.chatMood(), undefined);
  const owner = cfc.start();
  assert.ok(owner);
  assert.ok(cfc.chatMood().includes('【此刻心境】'));
  assert.ok(cfc.event(owner, { type: 'self_emotional_hook', ts: '2026-12-14T15:00:00+08:00' }));
  const original = JSON.parse(readFileSync(stateFile)).checkpoint.anchor;
  now = new Date('2026-12-14T07:04:00Z');
  cfc.stop();
  assert.equal(cfc.chatMood(), undefined);
  assert.equal(cfc.event(owner, { type: 'partner_reply', ts: now.toISOString() }), false);
  const stopped = JSON.parse(readFileSync(stateFile)).checkpoint;
  assert.equal(stopped.stoppedAt.ts, '2026-12-14T15:04:00+08:00');
  assert.deepEqual(stopped.anchor, original);
  now = new Date('2026-12-14T07:15:00Z');
  const resumed = make(true);
  t.after(() => resumed.stop());
  assert.ok(resumed.start());
  assert.equal(resumed.snapshot().offlineMs, 11 * 60_000);
  assert.equal(resumed.event(owner, { type: 'partner_reply', ts: now.toISOString() }), false);
  assert.equal(resumed.chatMood(), undefined);
  assert.deepEqual(faults, []);
});

test('active follow-up freezes the claim, sends once, and only its confirmed room receipt can unlock explicit feedback', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-active-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(worldDir, 'cfc'));
  const { createCfcSdk } = await import('dsh-world-core/internal/cfc/sdk');
  const { engine, weightsId } = createCfcSdk();
  const ts = '2026-12-14T15:00:00+08:00';
  engine.onEvent({ ts, type: 'self_emotional_hook' });
  const stateFile = join(worldDir, 'cfc', 'state.json');
  writeFileSync(stateFile, JSON.stringify({ version: 1, worldId: 'w', weightsId, revision: 0, waitingSince: ts, pending: [], terminal: [],
    checkpoint: { worldId: 'w', weightsId, anchor: engine.dumpState(), afterEvent: { ts, ...engine.probe(ts) } } }));
  let resolveTrigger;
  const trigger = new Promise(resolve => { resolveTrigger = resolve; });
  let sends = 0;
  const cfc = createWorldCfc({ worldId: 'w', worldDir, timeZone: 'Asia/Shanghai', observeOnly: false, moodPrompt: true,
    now: () => new Date('2026-12-14T07:15:00Z'), alarm: () => ({}), dreamIdle: () => true,
    proactive: () => ({ homeSessionId: 'home', allow: () => true, enqueue(id, prompt) { sends++; assert.match(prompt, /约 15 分钟/); resolveTrigger(id); return true; } }),
    role: { modelPath: 'test', embedding: () => ({ embedPair: async () => [1, ...new Array(127).fill(0)], close: () => {} }) },
    fault: code => assert.fail(code),
  });
  t.after(() => cfc.stop());
  cfc.start();
  let timeout;
  const id = await Promise.race([trigger, new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('no real CfC trigger')), 3500); })]);
  clearTimeout(timeout);
  assert.equal(sends, 1);
  assert.equal(cfc.recordDreamFeedback(id, { source: 'partner', outcome: 'welcomed' }), false);
  const scope = cfc.reserveRoom({ homeSessionId: 'home', turn: 2, triggerId: id, current: () => true });
  assert.ok(scope);
  const marker = 'DO-NOT-PERSIST-THIS-INNER-VOICE';
  await scope.onRole({ reply: '房间消息', innerVoice: marker, expectsReply: false }, scope.signal);
  assert.equal(JSON.parse(readFileSync(stateFile)).pending.length, 1);
  const at = Date.parse('2026-12-14T07:15:00Z');
  cfc.roomEvent('home', { type: 'assistant/message', time: at, data: { turn: 2, stream: [], message: { content: [{ type: 'text', text: '房间消息' }] } } });
  cfc.roomEvent('home', { type: 'turn/end', time: at, data: { turn: 2, reason: { kind: 'completed' } } });
  cfc.roomEvent('home', { type: 'turn/end', time: at, data: { turn: 2, reason: { kind: 'completed' } } });
  assert.equal(cfc.dreamTargets().length, 1);
  assert.equal(cfc.recordDreamFeedback(id, { source: 'partner', outcome: 'welcomed' }), true);
  assert.equal(cfc.recordDreamFeedback(id, { source: 'partner', outcome: 'rejected' }), false);
  const raw = readFileSync(stateFile, 'utf8');
  assert.equal(JSON.parse(raw).terminal.filter(entry => entry.id === id).length, 1);
  assert.equal(JSON.parse(raw).dream.pending.length, 1);
  assert.ok(!raw.includes(marker));
});

test('room restart accepts an exact persisted visible proof, ignores uncertain receipts and does not redispatch', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-recover-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const { createCfcSdk } = await import('dsh-world-core/internal/cfc/sdk');
  const { createCfcDeliveryLedger } = await import('dsh-world-core/internal/cfc/delivery');
  const { contentDigest } = await import('dsh-world-core/internal/cfc/nativeChat');
  const { roomDeliveryProof } = await import('dsh-world-core/internal/cfc/roomProof');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = join(worldDir, 'cfc'); mkdirSync(dir);
  const file = join(dir, 'state.json');
  const ts = '2026-12-14T15:06:35+08:00', millis = Date.parse(ts);
  const { weightsId } = createCfcSdk();
  const setup = createCfcDeliveryLedger({ worldId: 'w', weightsId, now: () => ts, load: () => undefined,
    save: value => writeFileSync(file, JSON.stringify(value)), authorizeRoute: () => true, canWake: () => false, authorizeClue: () => false });
  const init = new AbortController().signal;
  const turn = { ...setup.reserveChat({ homeSessionId: 'home', conversationId: 'home', turnId: 'home:9' }, init), kind: 'chat', userText: '' };
  setup.prepare(turn, { visible: 'checked', expectsReply: true }, turn.id);
  const route = { channel: 'room', target: 'home', transportId: '9', bodyDigest: contentDigest('checked') };
  setup.beginDispatch(turn.id, route, init);
  let proofAvailable = false;
  const events = [{ type: 'turn/start', data: { turn: 9 } },
    { type: 'assistant/message', time: millis, data: { turn: 9, stream: [], message: { content: [{ type: 'text', text: 'checked' }] } } }];
  const actual = { id: 'home', seq: events.length, snapshotEvents: (from, to) => events.slice(from, to) };
  assert.equal(roomDeliveryProof(actual, { ...route, bodyDigest: contentDigest('wrong') }), undefined);
  const cfc = createWorldCfc({ worldId: 'w', worldDir, timeZone: 'Asia/Shanghai', observeOnly: true,
    moodPrompt: false, now: () => new Date(millis), alarm: () => ({}),
    proof(candidate) { return proofAvailable && roomDeliveryProof(actual, candidate) ? { status: 'sent', ts } : undefined; },
    proactive: () => assert.fail('should never resend'), fault: () => {},
  });
  t.after(() => cfc.stop());
  cfc.start();
  assert.equal(JSON.parse(readFileSync(file)).pending.length, 1);
  proofAvailable = true;
  const deadline = Date.now() + 3000;
  while (JSON.parse(readFileSync(file)).pending.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  const state = JSON.parse(readFileSync(file));
  assert.equal(state.pending.length, 0);
  assert.equal(state.terminal.filter(entry => entry.id === turn.id && entry.status === 'sent').length, 1);
  assert.equal(state.checkpoint.anchor.unansweredHookActive, true);
});

test('Telegram restart closes an unprovable prior dispatch without resending', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-telegram-recover-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const { createCfcSdk } = await import('dsh-world-core/internal/cfc/sdk');
  const { createCfcDeliveryLedger } = await import('dsh-world-core/internal/cfc/delivery');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = join(worldDir, 'cfc'); mkdirSync(dir);
  const file = join(dir, 'state.json');
  const ts = '2026-12-14T15:06:35+08:00';
  const { weightsId } = createCfcSdk();
  const setup = createCfcDeliveryLedger({ worldId: 'w', weightsId, now: () => ts, load: () => undefined,
    save: value => writeFileSync(file, JSON.stringify(value)), authorizeRoute: () => true, canWake: () => true, authorizeClue: () => true });
  const signal = new AbortController().signal;
  const binding = { homeSessionId: 'home', conversationId: 'home', turnId: 'telegram-prior' };
  const attempt = setup.claim({ ts, action: 'recall', clue_id: 'hint', blocked_by: null }, binding, signal);
  assert.ok(attempt);
  const turn = { ...binding, worldId: 'w', revision: attempt.revision, kind: 'recall', clueId: 'hint', triggerId: attempt.triggerId, origin: attempt.origin };
  assert.equal(setup.prepare(turn, { visible: 'checked', expectsReply: true }, attempt.id), attempt.id);
  const route = { channel: 'telegram', target: '12345', transportId: 'old-request' };
  assert.equal(setup.beginDispatch(attempt.id, route, signal), true);
  const cfc = createWorldCfc({ worldId: 'w', worldDir, timeZone: 'Asia/Shanghai', observeOnly: true,
    moodPrompt: false, now: () => new Date(ts), alarm: () => ({}),
    proactive: () => assert.fail('should never resend'), fault: code => { assert.equal(code, 'recovery'); },
  });
  t.after(() => cfc.stop());
  cfc.start();
  const deadline = Date.now() + 3500;
  while (JSON.parse(readFileSync(file)).pending.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  const state = JSON.parse(readFileSync(file));
  assert.equal(state.pending.length, 0);
  assert.deepEqual(state.terminal.filter(entry => entry.id === attempt.id).map(entry => [entry.status, entry.route]), [['unknown', route]]);
  assert.equal(state.waitingSince, undefined);
  assert.equal(cfc.dreamTargets().length, 0);
});

test('upgrading a legacy v3.2 cfc/state.json to v4 migrates smoothly without faults, preserving recentThoughts and resetting incompatible h/dream', async t => {
  const worldDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-migrate-'));
  t.after(() => rmSync(worldDir, { recursive: true, force: true }));
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { createCfcSdk } = await import('dsh-world-core/internal/cfc/sdk');
  const { weightsId } = createCfcSdk();
  mkdirSync(join(worldDir, 'cfc'));
  const file = join(worldDir, 'cfc', 'state.json');
  const ts = '2026-12-17T11:30:00+08:00';
  const legacyThought = {
    createdAt: '2026-12-17T10:15:00+08:00',
    summary: '我挂念这份说不清的失落，想给自己一点时间慢慢缓过来。',
    memoryRefs: [],
    valence: -0.18,
    arousal: 0.22,
  };
  writeFileSync(file, JSON.stringify({
    version: 1,
    worldId: 'default',
    weightsId: 'legacy-v32-weights-hash',
    revision: 7,
    waitingSince: '2026-12-17T09:00:00+08:00',
    deliveredClues: ['clue-old'],
    expressed: '2026-12-17T08:00:00+08:00',
    pending: [],
    terminal: [],
    checkpoint: {
      worldId: 'default',
      weightsId: 'legacy-v32-weights-hash',
      anchor: {
        h: new Array(24).fill(0.123),
        lastEventTs: '2026-12-17T10:15:00+08:00',
        activeClueId: null,
        activeClueExpiresTs: null,
        activeClueValence: 0.25,
        activeClueUrgency: 0.35,
        deliveredClueIds: ['clue-old'],
        reflectedRefs: ['ref-old'],
        alarmInProgress: false,
        unansweredHookActive: true,
        partnerBusyActive: false,
      },
      reflectionSince: '2026-12-17T10:15:00+08:00',
      recentThoughts: [legacyThought],
    },
    dream: {
      active: { id: 'cfc-readout-v1:legacy', biases: [9, 9, 9, 9] },
      snapshots: [{ id: 'cfc-readout-v1:legacy', biases: [9, 9, 9, 9] }],
      pending: [],
      seen: ['k1'],
    },
  }));
  const faults = [];
  const cfc = createWorldCfc({
    worldId: 'default', worldDir, timeZone: 'Asia/Shanghai', observeOnly: false, moodPrompt: true,
    now: () => new Date(ts), alarm: () => ({}), fault: code => faults.push(code),
  });
  t.after(() => cfc.stop());
  assert.ok(cfc.start());
  assert.deepEqual(faults, []);
  const migrated = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(migrated.weightsId, weightsId);
  assert.equal(migrated.checkpoint.weightsId, weightsId);
  assert.equal(Array.isArray(migrated.checkpoint.anchor.h) && migrated.checkpoint.anchor.h.length === 24, true);
  assert.equal(migrated.checkpoint.anchor.lastEventTs, '2026-12-17T10:15:00+08:00');
  assert.deepEqual(migrated.checkpoint.anchor.deliveredClueIds, ['clue-old']);
  assert.deepEqual(migrated.checkpoint.anchor.reflectedRefs, ['ref-old']);
  assert.deepEqual(migrated.checkpoint.recentThoughts, [legacyThought]);
  assert.equal(migrated.dream.active, null);
  assert.deepEqual(migrated.dream.snapshots, []);
  assert.equal(migrated.revision, 7);
  assert.equal(migrated.waitingSince, undefined);
  assert.notEqual(cfc.snapshot().current.mood_label, 'restless');
});
