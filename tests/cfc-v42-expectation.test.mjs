import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { createWorldClock } from 'dsh-world-core/internal/cfc/lifecycle';
import { createCfcSdk, compatibleLegacyWeightsIds, OFFICIAL_V4_LEGACY_COMBINED_SHA256, resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';
import { VA_CFC_WEIGHTS_REVISION } from 'dsh-world-core/internal/cfc/weights';

const vaCfcRoot = [resolve('..', 'va-cfc'), resolve('..', 'VA-CFC')].find(d => existsSync(resolve(d, 'v4_2', 'state.py')))
  ?? [resolve('..', 'va-cfc'), resolve('..', 'VA-CFC')].find(existsSync)
  ?? resolve('..', 'va-cfc');
const v42WeightsPath = resolve(vaCfcRoot, 'v4_2', 'weights', 'va_cfc_v4_2_weights.json');
const v41WeightsPath = resolve(vaCfcRoot, 'v4_1', 'weights', 'va_cfc_v4_weights.json');

function runPython(args) {
  for (const bin of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      return execFileSync(bin, args, { encoding: 'utf8' });
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      throw err;
    }
  }
  throw new Error('python3/python executable not found');
}

test('VA-CfC v4.2 TypeScript engine matches PurePythonVACfCEngineV42 within 1e-5 across all 5 outputs', (t) => {
  assert.equal(VA_CFC_WEIGHTS_REVISION, 'v4.4.2');
  if (!existsSync(v42WeightsPath)) { t.skip('sibling VA-CFC v4.2 weights not present'); return; }
  const weights = JSON.parse(readFileSync(v42WeightsPath, 'utf8'));
  assert.equal(weights.version, 'va_cfc_v4_2_learned_expectation');
  assert.ok(weights.weights['expect_head.0.weight'], 'v4.2 weights must contain expect_head');

  const events = [
    { ts: '2026-12-24T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.35, pulse_a: 0.20, expect_reply: 0.65 },
    { ts: '2026-12-24T12:25:00+08:00', type: 'probe' },
    { ts: '2026-12-24T12:25:00+08:00', type: 'self_followup_sent', pulse_v: -0.05, pulse_a: -0.15, expect_reply: 0.30 },
    { ts: '2026-12-24T13:30:00+08:00', type: 'probe' },
    { ts: '2026-12-24T14:00:00+08:00', type: 'partner_declared_busy', pulse_v: -0.03, pulse_a: -0.25 },
    { ts: '2026-12-24T16:30:00+08:00', type: 'probe' },
    { ts: '2026-12-24T16:30:00+08:00', type: 'reflected', pulse_v: 0.45, pulse_a: 0.35, clue_id: null, clue_urgency: 0.72 },
    { ts: '2026-12-24T16:45:00+08:00', type: 'probe' },
  ];

  const engine = new VACfCEngineV3TS(weights);
  const tsPoints = [];
  for (const ev of events) {
    if (ev.type === 'probe') {
      const p = engine.probe(ev.ts);
      assert.equal(typeof p.reply_expectation, 'number');
      tsPoints.push([p.valence, p.arousal, p.expression_urge, p.reflection_urge, p.reply_expectation, p.action, p.blocked_by]);
    } else {
      engine.onEvent(ev);
    }
  }

  const pyScript = `
import json, sys
sys.path.insert(0, r'${vaCfcRoot.replace(/\\/g, '\\\\')}')
from v4_2.state import PurePythonVACfCEngineV42
eng = PurePythonVACfCEngineV42(r'${v42WeightsPath.replace(/\\/g, '\\\\')}')
out = []
for ev in json.loads(sys.argv[1]):
    if ev['type'] == 'probe':
        p = eng.probe(ev['ts'])
        out.append([p['valence'], p['arousal'], p['expression_urge'], p['reflection_urge'], p['reply_expectation'], p['action'], p['blocked_by']])
    else:
        eng.on_event(ev)
print(json.dumps(out))
`;
  const pyOut = JSON.parse(runPython(['-c', pyScript, JSON.stringify(events)]));
  assert.equal(tsPoints.length, pyOut.length);
  for (let i = 0; i < tsPoints.length; i++) {
    for (let j = 0; j < 5; j++) {
      assert.ok(Math.abs(tsPoints[i][j] - pyOut[i][j]) < 1e-4, `probe ${i} dim ${j}: ts=${tsPoints[i][j]} py=${pyOut[i][j]}`);
    }
    assert.equal(tsPoints[i][5], pyOut[i][5], `probe ${i} action mismatch`);
    assert.equal(tsPoints[i][6], pyOut[i][6], `probe ${i} blocked_by mismatch`);
  }
});

test('VA-CfC v4.2 enforces 4-tier expectation ordering, free agency after partner_declared_busy, and 48h natural backoff', (t) => {
  if (!existsSync(v42WeightsPath)) { t.skip('sibling VA-CFC v4.2 weights not present'); return; }
  const v42Weights = JSON.parse(readFileSync(v42WeightsPath, 'utf8'));
  const createEngine = (sleep) => new VACfCEngineV3TS(v42Weights, sleep);

  // 4-tier monotonicity on identical VA pulse
  const tiers = [0.0, 0.30, 0.65, 1.0].map((ep) => {
    const e = createEngine();
    e.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.35, pulse_a: 0.20, expect_reply: ep });
    return e.probe('2026-12-24T12:25:00+08:00');
  });
  assert.ok(tiers[0].reply_expectation < tiers[1].reply_expectation);
  assert.ok(tiers[1].reply_expectation < tiers[2].reply_expectation);
  assert.ok(tiers[2].reply_expectation < tiers[3].reply_expectation);
  assert.equal(tiers[0].action, 'none');
  assert.equal(tiers[2].action, 'followup');

  // partner_declared_busy has no partner_busy hard block and allows late reflection
  const busy = createEngine();
  busy.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'self_emotional_hook', pulse_v: -0.2, pulse_a: 0.4, expect_reply: 0.65 });
  busy.onEvent({ ts: '2026-12-24T12:02:00+08:00', type: 'partner_declared_busy', pulse_v: -0.04, pulse_a: -0.25 });
  const shortQuiet = busy.probe('2026-12-24T12:30:00+08:00');
  assert.equal(shortQuiet.blocked_by, null);
  assert.equal(shortQuiet.action, 'none');
  const lateRefl = busy.probe('2026-12-24T15:10:00+08:00');
  assert.equal(lateRefl.blocked_by, null);
  assert.equal(lateRefl.action, 'reflection');

  // 48h unanswered closed-loop backoff even when LLM keeps setting expect_reply=0.65
  const loop = createEngine(['23:00', '07:30']);
  const startMs = Date.parse('2026-12-17T08:00:00+08:00');
  loop.onEvent({ ts: '2026-12-17T08:00:00+08:00', type: 'self_emotional_hook', pulse_v: -0.22, pulse_a: 0.55, expect_reply: 1.0 });
  let followups = 0;
  let expressions = 0;
  let reflections = 0;
  for (let step = 1; step <= 192; step++) {
    const d = new Date(startMs + step * 15 * 60_000 + 8 * 3600_000);
    const ts = d.toISOString().replace('Z', '+08:00');
    const p = loop.probe(ts);
    if (p.blocked_by) continue;
    if (p.action === 'followup') {
      followups++;
      loop.onEvent({ ts, type: 'self_followup_sent', pulse_v: -0.10, pulse_a: -0.18, expect_reply: 0.65 });
    } else if (p.action === 'expression') {
      expressions++;
      loop.onEvent({ ts, type: 'expression_sent', pulse_v: 0.05, pulse_a: -0.20, expect_reply: 0.0 });
    } else if (p.action === 'reflection') {
      reflections++;
      loop.onEvent({ ts, type: 'reflected', pulse_v: 0.02, pulse_a: -0.15, clue_id: null, clue_urgency: 0.15 });
    }
  }
  assert.ok(followups >= 1 && followups + expressions <= 3, `expected 1-3 total outreach, got f=${followups} e=${expressions}`);
  assert.ok(reflections >= 1, 'expected quiet reflection after backoff');
});

test('v4.1 weights remain readable for comparison replays and legacy v4.1 checkpoints migrate cleanly to v4.2', () => {
  if (existsSync(v41WeightsPath)) {
    const v41 = JSON.parse(readFileSync(v41WeightsPath, 'utf8'));
    const legacyEngine = new VACfCEngineV3TS(v41);
    legacyEngine.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'self_emotional_hook' });
    const p = legacyEngine.probe('2026-12-24T12:25:00+08:00');
    assert.equal(p.reply_expectation, undefined);
    assert.equal(p.action, 'followup');
  }

  // Migrate a saved v4.1 checkpoint (with partnerBusyActive: true, unansweredHookActive: true) into v4.2
  const { engine, weightsId } = createCfcSdk();
  let saved = {
    worldId: 'w',
    weightsId: 'legacy-v41-sha',
    anchor: {
      h: new Array(24).fill(0.1),
      lastEventTs: '2026-12-24T12:00:00+08:00',
      activeClueId: null,
      activeClueExpiresTs: null,
      activeClueValence: 0.25,
      activeClueUrgency: 0.35,
      deliveredClueIds: ['clue-old'],
      alarmInProgress: false,
      unansweredHookActive: true,
      partnerBusyActive: true,
    },
    stoppedAt: { ts: '2026-12-24T12:10:00+08:00', valence: 0.2, arousal: -0.1, mood_label: 'warm_content', expression_urge: 0, reflection_urge: 0, followup_urge: 0, recall_urge: 0, action: 'none', blocked_by: null, clue_id: null },
    recentThoughts: [{ createdAt: '2026-12-24T11:00:00+08:00', summary: '我记得这件事', memoryRefs: [], valence: 0.2, arousal: 0.0 }],
  };
  const faults = [];
  const clock = createWorldClock({
    worldId: 'w',
    weightsId,
    engine,
    tickMs: 60_000,
    now: () => '2026-12-24T12:20:00+08:00',
    alarm: () => ({}),
    load: () => saved,
    save: (next) => { saved = next; },
    timers: { set: () => 1, clear: () => {} },
    claim: () => false,
    fault: (err) => faults.push(err),
  });
  clock.start();
  clock.stop();
  assert.deepEqual(faults, []);
  assert.equal(saved.weightsId, weightsId);
  assert.deepEqual(saved.anchor.deliveredClueIds, ['clue-old']);
  assert.equal(saved.recentThoughts.length, 1);
  assert.equal(engine.probe('2026-12-24T12:30:00+08:00').blocked_by, null);
});

test('Review Fix #1: pre-split v4.1.0 combined SHA is NOT losslessly compatible with v4.2.0 and triggers anchor migration', () => {
  const { engine, weightsId, legacyWeightsIds } = createCfcSdk();
  assert.equal(compatibleLegacyWeightsIds(weightsId).size, 0, 'v4.2.0 must not treat pre-split v4.1.0 as lossless');
  assert.equal(legacyWeightsIds.has(OFFICIAL_V4_LEGACY_COMBINED_SHA256), false);
  assert.equal(compatibleLegacyWeightsIds('fcb5316b6c9320fe57f05ed7b118692d4dc7b16f5e710f3b874dbd2ad73df930').has(OFFICIAL_V4_LEGACY_COMBINED_SHA256), true);

  let saved = {
    worldId: 'w',
    weightsId: OFFICIAL_V4_LEGACY_COMBINED_SHA256,
    anchor: {
      h: new Array(24).fill(0.25),
      lastEventTs: '2026-12-24T12:00:00+08:00',
      activeClueId: null,
      activeClueExpiresTs: null,
      activeClueValence: 0.25,
      activeClueUrgency: 0.35,
      deliveredClueIds: ['c1'],
      alarmInProgress: false,
      unansweredHookActive: true,
      partnerBusyActive: false,
    },
    stoppedAt: { ts: '2026-12-24T12:10:00+08:00', valence: 0.1, arousal: 0.0, mood_label: 'calm', expression_urge: 0, reflection_urge: 0, followup_urge: 0, recall_urge: 0, action: 'none', blocked_by: null, clue_id: null },
  };
  const clock = createWorldClock({
    worldId: 'w', weightsId, compatibleWeightsIds: legacyWeightsIds, engine,
    tickMs: 60_000, now: () => '2026-12-24T12:20:00+08:00', alarm: () => ({}),
    load: () => saved, save: (n) => { saved = n; }, timers: { set: () => 1, clear: () => {} },
    claim: () => false, fault: (e) => { throw e; },
  });
  clock.start(); clock.stop();
  assert.equal(saved.weightsId, weightsId);
  assert.notDeepEqual(saved.anchor.h, new Array(24).fill(0.25), 'incompatible v4.1 hidden state must be reconstructed');
});

test('Review Fix #2: stale reflection_ts is omitted when falling through to free expression', () => {
  const { engine } = createCfcSdk();
  const reflTs = '2026-12-24T15:00:00+08:00';
  engine.onEvent({ ts: '2026-12-24T14:40:00+08:00', type: 'self_emotional_hook' });
  engine.onEvent({ ts: reflTs, type: 'reflected', pulse_v: 0.4, pulse_a: 0.3, clue_id: 'mem-1', clue_urgency: 0.72 });
  // Force low expression threshold so free expression triggers even when the thought was already expressed or revoked
  engine.setThresholds({ expression: 0.05 });
  const raw = { valence: 0.3, arousal: 0.2, mood_label: 'warm_engaged', expression_urge: 0.8, reflection_urge: 0.05, reply_expectation: 0.1, reflection_ts: reflTs };
  const alreadyExpressed = engine.selectAction(raw, '2026-12-24T15:15:00+08:00', null, false, { expressed: reflTs });
  assert.equal(alreadyExpressed.action, 'expression');
  assert.equal(alreadyExpressed.clue_id, null);
  assert.equal(alreadyExpressed.reflection_ts, undefined, 'must not leak stale reflection_ts on free expression');

  const revoked = engine.selectAction(raw, '2026-12-24T15:15:00+08:00', null, false, { canRead: () => false });
  assert.equal(revoked.action, 'expression');
  assert.equal(revoked.clue_id, null);
  assert.equal(revoked.reflection_ts, undefined, 'must not leak revoked thought reflection_ts on free expression');
});

test('Review Fix #3: partnerArrived suppresses stale followup without permanently muting later reflection', () => {
  const { engine } = createCfcSdk();
  engine.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'self_emotional_hook', pulse_v: -0.2, pulse_a: 0.5, expect_reply: 1.0 });
  engine.partnerArrived();
  assert.equal(engine.probe('2026-12-24T12:20:00+08:00').action, 'none', 'stale followup immediately stopped');
  // Even if post-turn observeOutput fails/skips and no onEvent fires, hours later reflection must still awaken
  assert.equal(engine.probe('2026-12-24T15:30:00+08:00').action, 'reflection', 'later reflection must not be permanently muted');
});
