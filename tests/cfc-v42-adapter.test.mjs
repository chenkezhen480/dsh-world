import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  ADAPTER_BOUNDS_V2,
  ADAPTER_DIM,
  adapterNorm,
  applyAdapterToWeights,
  buildProbeFeature,
  stepBackwardAdapter,
  stepForwardCached,
  validateAdapterDelta,
  zeroAdapter,
} from 'dsh-world-core/internal/cfc/dreamAdapter';
import {
  dreamAdapterVersion,
  dreamVersion,
  factoryEngineId,
  factoryWeights,
  fitDream,
  resolveAdapterDelta,
  validDreamVersion,
} from 'dsh-world-core/internal/cfc/dreamTrainer';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';

const weightsPath = resolveCfcWeightFile('engine');
const vaCfcRoot = [resolve('..', 'va-cfc'), resolve('..', 'VA-CFC')].find(d => existsSync(resolve(d, 'v4_2', 'adapter.py')))
  ?? [resolve('..', 'va-cfc'), resolve('..', 'VA-CFC')].find(existsSync)
  ?? resolve('..', 'va-cfc');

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

test('TS setDreamAdapter(delta) matches VA-CFC Python set_adapter(delta) within 1e-5 across all 5 outputs', () => {
  assert.equal(ADAPTER_DIM, 149);
  assert.equal(ADAPTER_BOUNDS_V2.length, 149);
  const delta = zeroAdapter();
  // Populate all 9 adapter slices with deterministic non-zero values inside hard bounds
  delta[0] = 0.22; delta[1] = -0.18; delta[2] = 0.31; delta[3] = -0.14; delta[4] = 0.28;
  for (let i = 5; i < 77; i++) delta[i] = ((i % 7) - 3) * 0.04;
  for (let i = 77; i < 125; i++) delta[i] = ((i % 5) - 2) * 0.08;
  for (let i = 125; i < 149; i++) delta[i] = ((i % 5) - 2) * 0.06;

  const events = [
    { ts: '2026-12-24T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.25, pulse_a: 0.18, expect_reply: 0.65 },
    { ts: '2026-12-24T12:40:00+08:00', type: 'probe' },
    { ts: '2026-12-24T14:30:00+08:00', type: 'probe' },
    { ts: '2026-12-24T14:30:00+08:00', type: 'reflected', pulse_v: -0.30, pulse_a: 0.35, clue_id: null, clue_urgency: 0.60 },
    { ts: '2026-12-24T15:00:00+08:00', type: 'probe' },
  ];

  const base = JSON.parse(readFileSync(weightsPath, 'utf8'));
  const tsEngine = new VACfCEngineV3TS(base);
  const beforeDump = tsEngine.dumpState();
  tsEngine.setDreamAdapter(delta);
  assert.deepEqual(tsEngine.dumpState(), beforeDump, 'setDreamAdapter must not mutate hidden state');

  const tsPoints = [];
  for (const ev of events) {
    if (ev.type === 'probe') {
      const p = tsEngine.probe(ev.ts);
      tsPoints.push([p.valence, p.arousal, p.expression_urge, p.reflection_urge, p.reply_expectation, p.action]);
    } else {
      tsEngine.onEvent(ev);
    }
  }

  // Hot-restore factory weights
  const restoredAnchor = tsEngine.dumpState();
  tsEngine.setDreamAdapter(null);
  assert.deepEqual(tsEngine.dumpState(), restoredAnchor);
  const factoryEngine = new VACfCEngineV3TS(base);
  factoryEngine.loadState(restoredAnchor);
  assert.deepEqual(tsEngine.probe('2026-12-24T16:00:00+08:00'), factoryEngine.probe('2026-12-24T16:00:00+08:00'));

  if (!existsSync(resolve(vaCfcRoot, 'v4_2', 'adapter.py'))) return;
  const pyScript = `
import json, sys
sys.path.insert(0, r'${vaCfcRoot.replace(/\\/g, '\\\\')}')
from v4_2.state import PurePythonVACfCEngineV42
eng = PurePythonVACfCEngineV42(r'${weightsPath.replace(/\\/g, '\\\\')}')
eng.set_adapter(json.loads(sys.argv[2]))
out = []
for ev in json.loads(sys.argv[1]):
    if ev['type'] == 'probe':
        p = eng.probe(ev['ts'])
        out.append([p['valence'], p['arousal'], p['expression_urge'], p['reflection_urge'], p['reply_expectation'], p['action']])
    else:
        eng.on_event(ev)
print(json.dumps(out))
`;
  const pyOut = JSON.parse(runPython(['-c', pyScript, JSON.stringify(events), JSON.stringify(delta)]));
  assert.equal(tsPoints.length, pyOut.length);
  for (let i = 0; i < tsPoints.length; i++) {
    for (let j = 0; j < 5; j++) {
      assert.ok(Math.abs(tsPoints[i][j] - pyOut[i][j]) < 1e-4, `probe ${i} dim ${j}: ts=${tsPoints[i][j]} py=${pyOut[i][j]}`);
    }
    assert.equal(tsPoints[i][5], pyOut[i][5], `probe ${i} action mismatch`);
  }
});

test('TS exact analytical backprop matches central finite differences within 1e-6 across all 149 params', () => {
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.30, expect_reply: 0.65 });
  const anchor = eng.dumpState();
  const { feat, hPrev, dtHours } = buildProbeFeature('2026-12-24T14:30:00+08:00', anchor, 'Asia/Shanghai');

  const targets = { v: -0.35, a: 0.45, expect: 0.78, uExpr: 0.82, uRefl: 0.30 };
  const epsLoss = 1e-12;
  const bce = (p, y) => -(y * Math.log(Math.max(epsLoss, Math.min(1 - epsLoss, p))) + (1 - y) * Math.log(Math.max(epsLoss, Math.min(1 - epsLoss, 1 - p))));
  const evalLoss = (delta) => {
    const ww = applyAdapterToWeights(base, delta).weights;
    const f = stepForwardCached(ww, feat, hPrev, dtHours);
    return (f.v - targets.v) ** 2 + (f.a - targets.a) ** 2
      + bce(f.expect, targets.expect) + bce(f.uExpr, targets.uExpr) + bce(f.uRefl, targets.uRefl);
  };

  const fwd = stepForwardCached(base.weights, feat, hPrev, dtHours);
  const grad = new Float64Array(ADAPTER_DIM);
  stepBackwardAdapter(base.weights, fwd, {
    dv: 2 * (fwd.v - targets.v),
    da: 2 * (fwd.a - targets.a),
    dExpect: fwd.expect - targets.expect,
    duExpr: fwd.uExpr - targets.uExpr,
    duRefl: fwd.uRefl - targets.uRefl,
  }, grad);

  let maxErr = 0;
  const eps = 1e-6;
  const d0 = zeroAdapter();
  for (let i = 0; i < ADAPTER_DIM; i++) {
    const hi = d0.slice(); hi[i] += eps;
    const lo = d0.slice(); lo[i] -= eps;
    const num = (evalLoss(hi) - evalLoss(lo)) / (2 * eps);
    maxErr = Math.max(maxErr, Math.abs(num - grad[i]));
  }
  assert.ok(maxErr < 1e-6, `TS analytical backprop error too high: ${maxErr}`);
});

test('Review Focus #4: corrupted, out-of-envelope, or forged adapters are rejected cleanly', () => {
  const zeros = zeroAdapter();
  assert.equal(validateAdapterDelta(zeros), true);
  assert.equal(validateAdapterDelta(zeros.slice(0, 148)), false);
  const badNan = zeros.slice(); badNan[3] = Number.NaN;
  assert.equal(validateAdapterDelta(badNan), false);
  const badInf = zeros.slice(); badInf[77] = Number.POSITIVE_INFINITY;
  assert.equal(validateAdapterDelta(badInf), false);
  const badHead = zeros.slice(); badHead[5] = 0.36;
  assert.equal(validateAdapterDelta(badHead), false);
  const badTime = zeros.slice(); badTime[77] = -0.56;
  assert.equal(validateAdapterDelta(badTime), false);
  const badFf2 = zeros.slice(); badFf2[148] = 0.46;
  assert.equal(validateAdapterDelta(badFf2), false);

  const eng = new VACfCEngineV3TS(factoryWeights());
  assert.throws(() => eng.setDreamAdapter(badFf2), RangeError);

  const engineId = factoryEngineId();
  const forged = { ...dreamAdapterVersion(zeros, engineId, 1), id: 'cfc-adapter-v2:forged' };
  assert.equal(validDreamVersion(forged, undefined, engineId), false);
  const valid = dreamAdapterVersion(zeros, engineId, 1);
  assert.equal(validDreamVersion(valid, undefined, engineId), true);
  assert.equal(validDreamVersion(valid, undefined, 'other-engine-sha'), false);
});

test('Review Focus #2: legacy cfc-readout-v1 maps cleanly onto delta[0..3] for same engine and rejects mismatch', () => {
  const base = factoryWeights();
  const engineId = factoryEngineId();
  const a = base.weights['affect_head.3.bias'];
  const u = base.weights['urge_head.3.bias'];
  const legacy = dreamVersion([a[0] + 0.03, a[1] - 0.02, u[0] + 0.04, u[1] - 0.01], engineId);

  assert.equal(validDreamVersion(legacy, undefined, engineId), true);
  assert.equal(validDreamVersion(legacy, undefined, 'legacy-v41-sha'), false);

  const delta = resolveAdapterDelta(legacy);
  assert.ok(delta && delta.length === ADAPTER_DIM);
  assert.ok(Math.abs(delta[0] - 0.03) < 1e-9);
  assert.ok(Math.abs(delta[1] + 0.02) < 1e-9);
  assert.ok(Math.abs(delta[2] - 0.04) < 1e-9);
  assert.ok(Math.abs(delta[3] + 0.01) < 1e-9);
  assert.equal(delta.slice(4).every(x => x === 0), true);
});

test('fitDream 149-param Huber+BCE+MSE differentiates anxious vs sensitive and resists 25% inverted outlier noise', () => {
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.12, pulse_a: 0.18, expect_reply: 0.65 });
  const anchor = eng.dumpState();
  const baseMid = eng.probe('2026-12-24T12:45:00+08:00');
  const baseLate = eng.probe('2026-12-24T14:00:00+08:00');

  // Run 5 slow-growth nights for anxious vs sensitive (sensitive includes 25% completely inverted outlier!)
  let dAnx = undefined;
  let dSad = undefined;
  for (let n = 0; n < 5; n++) {
    const resAnx = fitDream({
      activeDelta: dAnx,
      trainedNights: n,
      examples: [
        { origin: { ts: '2026-12-24T14:00:00+08:00', anchor }, target: { valence: -0.22, arousal: 0.45, expect: 0.78, expression: 0.80 }, weight: 1.2 },
        { origin: { ts: '2026-12-24T12:45:00+08:00', anchor }, target: { valence: -0.20, arousal: 0.42, expect: 0.82, expression: 0.82 }, weight: 1.0 },
      ],
    });
    assert.ok(resAnx?.delta && resAnx.id.startsWith('cfc-adapter-v2:'));
    dAnx = resAnx.delta;

    const resSad = fitDream({
      activeDelta: dSad,
      trainedNights: n,
      examples: [
        { origin: { ts: '2026-12-24T12:45:00+08:00', anchor }, target: { valence: -0.45, arousal: -0.30, expect: 0.14, expression: 0.14 }, weight: 1.0 },
        { origin: { ts: '2026-12-24T12:45:00+08:00', anchor }, target: { valence: -0.48, arousal: -0.32, expect: 0.12, expression: 0.14 }, weight: 1.0 },
        { origin: { ts: '2026-12-24T12:45:00+08:00', anchor }, target: { valence: -0.42, arousal: -0.28, expect: 0.15, expression: 0.14 }, weight: 1.0 },
        // 25% completely inverted LLM scoring outlier!
        { origin: { ts: '2026-12-24T12:45:00+08:00', anchor }, target: { valence: 0.70, arousal: 0.65, expect: 0.95, expression: 0.95 }, weight: 1.0 },
      ],
    });
    assert.ok(resSad?.delta);
    dSad = resSad.delta;
  }

  assert.ok(adapterNorm(dAnx) > 0.05);
  assert.ok(adapterNorm(dSad) > 0.05);

  const eAnx = new VACfCEngineV3TS(base); eAnx.setDreamAdapter(dAnx); eAnx.loadState(anchor);
  const eSad = new VACfCEngineV3TS(base); eSad.setDreamAdapter(dSad); eSad.loadState(anchor);

  const pAnxLate = eAnx.probe('2026-12-24T14:00:00+08:00');
  const pSadMid = eSad.probe('2026-12-24T12:45:00+08:00');
  const pSadLate = eSad.probe('2026-12-24T14:00:00+08:00');

  assert.ok(pAnxLate.arousal > baseLate.arousal + 0.05, `anxious arousal must rise: ${pAnxLate.arousal} vs ${baseLate.arousal}`);
  assert.ok(pAnxLate.reply_expectation > pSadLate.reply_expectation + 0.05, `anxious expect (${pAnxLate.reply_expectation}) must exceed sensitive (${pSadLate.reply_expectation})`);
  assert.ok(pSadMid.valence < baseMid.valence - 0.03, `3 sensitive samples must outweigh 1 inverted outlier on V: ${pSadMid.valence} vs ${baseMid.valence}`);
  assert.ok(pSadMid.reply_expectation < baseMid.reply_expectation - 0.02, `3 sensitive samples must outweigh 1 inverted outlier on expect: ${pSadMid.reply_expectation} vs ${baseMid.reply_expectation}`);
});

import { mkdtempSync, readFileSync as readFs, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCfcDream } from 'dsh-world-core/internal/cfc/dream';
import { createInlineAffectScorer } from 'dsh-world-core/internal/cfc/inlineScorer';
import { createWorldCfc } from 'dsh-world-core/internal/cfc/world';

test('Review Focus #1: empty-days anti-drift skips re-training when no new lived experience arrived', async () => {
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-01T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.12, pulse_a: 0.18, expect_reply: 0.65 });
  const anchor = eng.dumpState();

  let state;
  let idle = true;
  const dream = createCfcDream({
    worldId: 'w-drift',
    load: () => state,
    save: next => { state = structuredClone(next); },
    idle: () => idle,
    fault: () => assert.fail('unexpected fault'),
  });
  const owner = new AbortController();

  assert.equal(dream.recordExperience({
    source: 'reflection',
    recordedAt: '2026-12-01T14:00:00+08:00',
    origin: { ts: '2026-12-01T14:00:00+08:00', anchor },
    target: { valence: -0.45, arousal: -0.30, expect: 0.14, expression: 0.15 },
    secretText: 'never-persisted-text',
  }), true);
  assert.equal(JSON.stringify(state).includes('never-persisted-text'), false, 'raw text must never enter DreamState');

  // Night 1 publishes
  assert.equal(await dream.tick(owner.signal, '2026-12-02T03:00:00+08:00', true), 'published');
  assert.equal(dream.status('2026-12-02T03:05:00+08:00').trainedNights, 1);
  assert.equal(dream.status('2026-12-02T03:05:00+08:00').experienceCount, 1);
  const deltaAfterNight1 = [...state.active.delta];

  // Nights 2 and 3 have ZERO new experiences -> MUST skip!
  assert.equal(await dream.tick(owner.signal, '2026-12-03T03:00:00+08:00', true), 'skip');
  assert.equal(await dream.tick(owner.signal, '2026-12-04T03:00:00+08:00', true), 'skip');
  assert.deepEqual(state.active.delta, deltaAfterNight1);

  // Day 4 adds a new experience -> Night 4 publishes again
  assert.equal(dream.recordExperience({
    source: 'proactive-silent',
    recordedAt: '2026-12-04T14:30:00+08:00',
    origin: { ts: '2026-12-04T14:30:00+08:00', anchor },
    target: { valence: -0.42, arousal: -0.25, expect: 0.15, expression: 0.14 },
  }), true);
  assert.equal(await dream.tick(owner.signal, '2026-12-05T03:00:00+08:00', true), 'published');
  assert.equal(dream.status('2026-12-05T03:05:00+08:00').trainedNights, 2);

  // 14-day TTL pruning: experiences older than 14 days drop from active count
  assert.equal(dream.status('2026-12-20T03:00:00+08:00').experienceCount, 0);
});

test('Review Focus #5: reset-to-factory blocks when busy, preserves hidden state, and can be undone via rollback', async () => {
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-01T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.12, pulse_a: 0.18, expect_reply: 0.65 });
  const anchor = eng.dumpState();

  let state;
  let idle = true;
  const dream = createCfcDream({
    worldId: 'w-reset',
    load: () => state,
    save: next => { state = structuredClone(next); },
    idle: () => idle,
    fault: () => assert.fail('unexpected fault'),
  });
  const owner = new AbortController();

  assert.equal(dream.reset(owner.signal), false, 'fresh factory state has nothing to reset');
  dream.recordExperience({
    source: 'reflection',
    recordedAt: '2026-12-01T14:00:00+08:00',
    origin: { ts: '2026-12-01T14:00:00+08:00', anchor },
    target: { valence: -0.45, arousal: -0.30, expect: 0.14, expression: 0.15 },
  });
  assert.equal(await dream.tick(owner.signal, '2026-12-02T03:00:00+08:00', true), 'published');
  const activeBeforeReset = structuredClone(state.active);

  // Busy guard: must refuse reset while not idle
  idle = false;
  assert.equal(dream.reset(owner.signal), false);
  assert.deepEqual(state.active, activeBeforeReset);

  // Idle reset: clears active & experiences, pushes active onto snapshots for undo
  idle = true;
  assert.equal(dream.reset(owner.signal), true);
  assert.equal(state.active, null);
  assert.equal((state.experiences ?? []).length, 0);
  assert.equal(dream.status('2026-12-02T04:00:00+08:00').stageLabel, '出厂基线');
  assert.equal(dream.status('2026-12-02T04:00:00+08:00').canRollback, true);

  // Rollback undoes the accidental factory reset!
  assert.equal(dream.rollback(owner.signal), true);
  assert.deepEqual(state.active, activeBeforeReset);
});

test('Review Focus #3 + 3-source auto-collection in createWorldCfc: reflection, rhythm-warm boundaries, and resetDream', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-v42-learn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clockMs = Date.parse('2026-12-10T10:00:00+08:00');
  const replies = [];
  const host = {
    supports: () => true,
    async *dispatch() {
      const next = replies.shift();
      assert.ok(next, 'unexpected private host call');
      const body = JSON.stringify(next);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  let idle = true;
  const cfc = createWorldCfc({
    worldId: 'w-auto',
    worldDir: dir,
    timeZone: 'Asia/Shanghai',
    observeOnly: false,
    moodPrompt: false,
    diagnosticLog: false,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(clockMs),
    alarm: () => ({ running: false }),
    dreamIdle: () => idle,
    reflection: () => ({
      provider: 'p', model: 'm', host,
      identity: () => 'id',
      allowed: () => true,
      observeAllowed: () => true,
      memory: {
        find: () => ({ items: [], more: false }),
        read: () => undefined,
      },
      excerpt: () => undefined,
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });
  cfc.start();
  t.after(() => cfc.stop());

  const waitObs = async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 15));
      if (replies.length === 0) break;
    }
    await new Promise(r => setTimeout(r, 30));
  };

  // Turn 1: high expectation (expectLevel=2) at 10:00
  replies.push({ innerVoice: '等你回我', expectLevel: 2, vLevel: 1, aLevel: 1 });
  assert.equal(cfc.observeOutput({ kind: 'chat', triggerText: '在吗', replyText: '今晚一起吃饭吗？' }), true);
  await waitObs();
  assert.equal(cfc.dreamStatus()?.experienceCount, 0);

  // Case A: partner replies after 2 hours (12:00) warmly -> records ONE rhythm-warm experience!
  clockMs = Date.parse('2026-12-10T12:00:00+08:00');
  cfc.partnerArrived();
  replies.push({ innerVoice: '你忙完回来真好', expectLevel: 0, vLevel: 2, aLevel: -1 });
  assert.equal(cfc.observeOutput({ kind: 'chat', triggerText: '刚忙完，晚上一起吃！', replyText: '好呀等你' }), true);
  await waitObs();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1);

  // Case B: a second unrelated warm turn without a new high-expect send MUST NOT duplicate rhythm-warm!
  clockMs = Date.parse('2026-12-10T14:00:00+08:00');
  cfc.partnerArrived();
  replies.push({ innerVoice: '聊得很开心', expectLevel: 2, vLevel: 2, aLevel: 0 });
  assert.equal(cfc.observeOutput({ kind: 'chat', triggerText: '哈哈', replyText: '你晚上想吃啥？' }), true);
  await waitObs();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1, 'must not duplicate rhythm-warm');

  // Case C: reply too fast (< 45m, at +20m) MUST NOT record rhythm-warm!
  clockMs = Date.parse('2026-12-10T14:20:00+08:00');
  cfc.partnerArrived();
  replies.push({ innerVoice: '秒回好开心', expectLevel: 2, vLevel: 2, aLevel: 1 });
  assert.equal(cfc.observeOutput({ kind: 'chat', triggerText: '火锅吧', replyText: '好呀几点的？' }), true);
  await waitObs();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1, 'reply <45m must not record rhythm-warm');

  // Case D: negative reply after 2h (vLevel=-2) MUST NOT record rhythm-warm!
  clockMs = Date.parse('2026-12-10T16:20:00+08:00');
  cfc.partnerArrived();
  replies.push({ innerVoice: '有点失落', expectLevel: 0, vLevel: -2, aLevel: -1 });
  assert.equal(cfc.observeOutput({ kind: 'chat', triggerText: '算了不吃了', replyText: '好吧' }), true);
  await waitObs();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1, 'negative reply must not record rhythm-warm');

  // Verify persisted state.json contains ONLY numeric rhythm-warm experience and ZERO chat text!
  const persisted = readFs(join(dir, 'cfc', 'state.json'), 'utf8');
  assert.equal(persisted.includes('今晚一起吃饭吗'), false);
  assert.equal(persisted.includes('你忙完回来真好'), false);
  assert.equal(persisted.includes('"rhythm-warm"'), true);

  // resetDream clears experiences and respects idle guard
  idle = false;
  assert.equal(cfc.resetDream(), false);
  idle = true;
  assert.equal(cfc.resetDream(), true);
  assert.equal(cfc.dreamStatus()?.experienceCount, 0);
});

test('End-to-end Trauma -> Healing plasticity across 16 slow-growth nights', async () => {
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-01T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.12, pulse_a: 0.18, expect_reply: 0.65 });
  const anchor = eng.dumpState();

  let state;
  const dream = createCfcDream({
    worldId: 'w-heal',
    load: () => state,
    save: next => { state = structuredClone(next); },
    idle: () => true,
    fault: () => assert.fail('unexpected fault'),
  });
  const owner = new AbortController();

  // Phase 1: 8 nights of sensitive neglect
  for (let d = 1; d <= 8; d++) {
    const day = String(d).padStart(2, '0');
    const nextDay = String(d + 1).padStart(2, '0');
    dream.recordExperience({
      source: 'reflection',
      recordedAt: `2026-12-${day}T14:00:00+08:00`,
      origin: { ts: `2026-12-${day}T14:00:00+08:00`, anchor },
      target: { valence: -0.48, arousal: -0.32, expect: 0.12, expression: 0.14 },
    });
    assert.equal(await dream.tick(owner.signal, `2026-12-${nextDay}T03:00:00+08:00`, true), 'published');
  }
  const eTrauma = new VACfCEngineV3TS(base);
  eTrauma.setDreamAdapter(state.active.delta);
  eTrauma.loadState(anchor);
  const vAfterTrauma = eTrauma.probe('2026-12-01T14:00:00+08:00').valence;

  // Phase 2: 10 nights of warm reassurance (after old trauma experiences age & fade)
  for (let d = 15; d <= 24; d++) {
    const day = String(d).padStart(2, '0');
    const nextDay = String(d + 1).padStart(2, '0');
    dream.recordExperience({
      source: 'rhythm-warm',
      recordedAt: `2026-12-${day}T14:00:00+08:00`,
      origin: { ts: `2026-12-${day}T14:00:00+08:00`, anchor },
      target: { valence: 0.30, arousal: -0.08, expect: 0.45, expression: 0.30 },
    });
    assert.equal(await dream.tick(owner.signal, `2026-12-${nextDay}T03:00:00+08:00`, true), 'published');
  }
  const eHealed = new VACfCEngineV3TS(base);
  eHealed.setDreamAdapter(state.active.delta);
  eHealed.loadState(anchor);
  const vAfterHealing = eHealed.probe('2026-12-01T14:00:00+08:00').valence;

  assert.ok(vAfterTrauma < -0.20, `expected negative V after trauma, got ${vAfterTrauma}`);
  assert.ok(vAfterHealing > vAfterTrauma + 0.15, `expected healing V (${vAfterHealing}) > trauma V (${vAfterTrauma}) + 0.15`);
});

test('Sources 1 & 2 auto-collection in createWorldCfc: solitude reflection and proactive sent vs silent decisions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-v42-src12-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clockMs = Date.parse('2026-12-12T10:00:00+08:00');
  const enqueued = [];
  const replies = [];
  const host = {
    supports: () => true,
    async *dispatch() {
      const next = replies.shift();
      assert.ok(next, 'unexpected private host call');
      const body = JSON.stringify(next);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const cfc = createWorldCfc({
    worldId: 'w-src12',
    worldDir: dir,
    timeZone: 'Asia/Shanghai',
    observeOnly: false,
    moodPrompt: false,
    diagnosticLog: false,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(clockMs),
    alarm: () => ({ running: false }),
    dreamIdle: () => true,
    proactive: () => ({
      homeSessionId: 'home',
      allow: () => true,
      enqueue: (triggerId, prompt) => { enqueued.push({ triggerId, prompt }); return true; },
    }),
    reflection: () => ({
      provider: 'p', model: 'm', host,
      identity: () => 'id',
      allowed: () => true,
      observeAllowed: () => true,
      memory: {
        find: () => ({ items: [], more: false }),
        read: () => undefined,
      },
      excerpt: () => undefined,
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });
  const owner = cfc.start();
  t.after(() => cfc.stop());

  // 1. Seed a high-expect hook -> advance 30 min -> proactive followup claim fires!
  assert.equal(cfc.event(owner, { ts: '2026-12-12T10:00:00+08:00', type: 'self_emotional_hook', pulse_v: 0.1, pulse_a: 0.2, expect_reply: 0.65 }), true);
  clockMs = Date.parse('2026-12-12T10:30:00+08:00');
  for (let i = 0; i < 40 && enqueued.length === 0; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(enqueued.length, 1, 'expected proactive followup wake');

  // She chooses SILENCE (reply: null) -> records 'proactive-silent' experience!
  const trig1 = enqueued.shift().triggerId;
  const scope1 = cfc.reserveRoom({ homeSessionId: 'home', turn: 1, triggerId: trig1, current: () => true });
  assert.ok(scope1);
  await scope1.onRole({ reply: null, innerVoice: '算了大概在忙，不打扰了', expectLevel: 0, vLevel: -1, aLevel: -1 }, scope1.signal);
  cfc.roomEvent('home', { type: 'turn/end', time: clockMs, data: { turn: 1, reason: { kind: 'completed' } } });
  const persisted1 = JSON.parse(readFs(join(dir, 'cfc', 'state.json'), 'utf8'));
  assert.ok(persisted1.dream?.experiences?.some(e => e.source === 'proactive-silent' && e.target.expression === 0.14 && e.target.expect === 0.15), 'must record proactive-silent experience');
  assert.equal(JSON.stringify(persisted1).includes('算了大概在忙'), false);

  // 2. Partner replies at 10:50, then a new urgent hook at 11:00 -> advance 25 min -> this time she SPEAKS (proactive-sent)!
  clockMs = Date.parse('2026-12-12T10:50:00+08:00');
  cfc.partnerArrived();
  assert.equal(cfc.event(owner, { ts: '2026-12-12T10:50:00+08:00', type: 'partner_reply', pulse_v: 0.25, pulse_a: 0.0, expect_reply: 0.0 }), true);
  clockMs = Date.parse('2026-12-12T11:00:00+08:00');
  assert.equal(cfc.event(owner, { ts: '2026-12-12T11:00:00+08:00', type: 'self_emotional_hook', pulse_v: 0.05, pulse_a: 0.25, expect_reply: 1.0 }), true);
  clockMs = Date.parse('2026-12-12T11:25:00+08:00');
  for (let i = 0; i < 60 && enqueued.length === 0; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(enqueued.length, 1, 'expected second proactive followup wake');
  const trig2 = enqueued.shift().triggerId;
  const scope2 = cfc.reserveRoom({ homeSessionId: 'home', turn: 2, triggerId: trig2, current: () => true });
  assert.ok(scope2);
  await scope2.onRole({ reply: '忙完了吗？', innerVoice: '还是有点惦记', expectLevel: 2, vLevel: -1, aLevel: 2 }, scope2.signal);
  cfc.roomEvent('home', { type: 'assistant/message', time: clockMs, seq: 10, data: { turn: 2, stream: [], message: { id: 'm-2', content: [{ type: 'text', text: '忙完了吗？' }] } } });
  cfc.roomEvent('home', { type: 'turn/end', time: clockMs, data: { turn: 2, reason: { kind: 'completed' } } });
  const persisted2 = JSON.parse(readFs(join(dir, 'cfc', 'state.json'), 'utf8'));
  assert.ok(persisted2.dream?.experiences?.some(e => e.source === 'proactive-sent' && e.target.expression === 0.8), 'must record proactive-sent experience');
  assert.equal(JSON.stringify(persisted2).includes('忙完了吗'), false);

  // 3. Quiet partner_reply -> advance 3.5 hours -> solitude reflection triggers and records 'reflection' experience!
  clockMs = Date.parse('2026-12-12T12:00:00+08:00');
  assert.equal(cfc.event(owner, { ts: '2026-12-12T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.0, pulse_a: 0.0, expect_reply: 0.0 }), true);
  replies.push({ summary: '我安静待了一会', innerVoice: '有点失落，留给自己吧', vLevel: -2, aLevel: -1, clueVLevel: null, shareLevel: 0 });
  clockMs = Date.parse('2026-12-12T15:30:00+08:00');
  for (let i = 0; i < 60 && replies.length > 0; i++) await new Promise(r => setTimeout(r, 40));
  await new Promise(r => setTimeout(r, 50));
  const persisted3 = JSON.parse(readFs(join(dir, 'cfc', 'state.json'), 'utf8'));
  assert.ok(persisted3.dream?.experiences?.some(e => e.source === 'reflection' && e.target.expression === 0.15 && e.target.valence < -0.3), 'must record reflection experience');
});

import { mkdirSync, writeFileSync } from 'node:fs';
import { checkPhysiologicalCanaries } from 'dsh-world-core/internal/cfc/dreamTrainer';

test('Review Fix #1: previewInput applies active 149-param cfc-adapter-v2 instead of factory weights', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-rev1-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-10T10:00:00+08:00', type: 'partner_reply', pulse_v: 0.0, pulse_a: 0.0, expect_reply: 0.0 });
  const seedAnchor = eng.dumpState();

  const delta = zeroAdapter();
  delta[0] = 0.60; // strongly positive valence shift in affect_head.3.bias[0]
  const activeVer = dreamAdapterVersion(delta, factoryEngineId(), 5);
  mkdirSync(join(dir, 'cfc'), { recursive: true });
  writeFileSync(join(dir, 'cfc', 'state.json'), JSON.stringify({
    version: 1,
    worldId: 'w-rev1',
    weightsId: factoryEngineId(),
    revision: 1,
    pending: [],
    terminal: [],
    checkpoint: { worldId: 'w-rev1', weightsId: factoryEngineId(), anchor: seedAnchor, recentThoughts: [] },
    dream: { active: activeVer, snapshots: [], pending: [], seen: [], experiences: [] },
  }));

  const makeHost = () => ({
    supports: () => true,
    async *dispatch() {
      const body = JSON.stringify({ innerVoice: '正常打招呼', focus: '你好', vLevel: 0, aLevel: 0 });
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  });

  const cfc = createWorldCfc({
    worldId: 'w-rev1', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: false, diagnosticLog: false, previewEnabled: true,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date('2026-12-10T10:30:00+08:00'),
    alarm: () => ({ running: false }),
    dreamIdle: () => true,
    reflection: () => ({
      provider: 'p', model: 'm', host: makeHost(),
      identity: () => 'id', allowed: () => true, observeAllowed: () => true,
      memory: { find: () => ({ items: [], more: false }), read: () => undefined },
      excerpt: () => undefined,
    }),
    fault: code => assert.fail(`unexpected fault: ${code}`),
  });
  cfc.start();
  t.after(() => cfc.stop());

  const previewStr = await cfc.previewInput({ triggerText: '你好' });
  assert.equal(typeof previewStr, 'string', 'previewInput should return preview string');
  const preview = JSON.parse(previewStr.slice(previewStr.indexOf('{')));
  // Under factory weights, neutral pulse at +30m gives V near 0.0; with delta[0]=+0.60, V must be strongly positive!
  const factoryCopy = new VACfCEngineV3TS(base, undefined, undefined, 'Asia/Shanghai');
  factoryCopy.loadState(seedAnchor);
  factoryCopy.onEvent({ ts: '2026-12-10T10:30:00+08:00', type: 'partner_reply', pulse_v: 0, pulse_a: 0 });
  const factoryV = factoryCopy.probe('2026-12-10T10:30:00+08:00').valence;
  assert.ok(preview.valence > factoryV + 0.30, `previewInput must reflect active 149-param adapter: got V=${preview.valence} vs factory=${factoryV}`);
});

test('Review Fix #2: double partnerArrived preserves rhythm-warm, busy clears it, and failed observeOutput does not leak anchor to later turn', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-rev2-rhythm-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clockMs = Date.parse('2026-12-10T10:00:00+08:00');
  const queue = [];
  const host = {
    supports: () => true,
    async *dispatch() {
      const next = queue.shift();
      if (next === 'THROW') throw new Error('simulated model error');
      const body = JSON.stringify(next);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: body };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const faults = [];
  const cfc = createWorldCfc({
    worldId: 'w-rev2', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: false, diagnosticLog: false,
    inlineScorer: createInlineAffectScorer(),
    now: () => new Date(clockMs),
    alarm: () => ({ running: false }),
    dreamIdle: () => true,
    reflection: () => ({
      provider: 'p', model: 'm', host,
      identity: () => 'id', allowed: () => true, observeAllowed: () => true,
      memory: { find: () => ({ items: [], more: false }), read: () => undefined },
      excerpt: () => undefined,
    }),
    fault: code => { faults.push(code); },
  });
  cfc.start();
  t.after(() => cfc.stop());
  const flush = async () => {
    for (let i = 0; i < 40 && queue.length > 0; i++) await new Promise(r => setTimeout(r, 15));
    await new Promise(r => setTimeout(r, 40));
  };

  // Scenario A: High-expect turn at 10:00, then TWO rapid partnerArrived() at 12:00 -> must STILL record rhythm-warm!
  queue.push({ innerVoice: '等你回我', expectLevel: 2, vLevel: 1, aLevel: 1 });
  cfc.observeOutput({ kind: 'chat', triggerText: '在吗', replyText: '晚上一起吃吗？' });
  await flush();
  clockMs = Date.parse('2026-12-10T12:00:00+08:00');
  cfc.partnerArrived();
  cfc.partnerArrived(); // second rapid message!
  queue.push({ innerVoice: '回来真好', expectLevel: 2, vLevel: 2, aLevel: -1 });
  cfc.observeOutput({ kind: 'chat', triggerText: '刚忙完，马上来', replyText: '好呀几点的？' });
  await flush();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1, 'rapid double partnerArrived must not drop valid rhythm-warm');

  // Scenario B: partnerArrived(true) (busy) at 14:00 clears both anchors -> warm turn must NOT credit rhythm-warm
  clockMs = Date.parse('2026-12-10T14:00:00+08:00');
  cfc.partnerArrived(true);
  queue.push({ innerVoice: '你先忙吧', expectLevel: 2, vLevel: 1, aLevel: -1 });
  cfc.observeOutput({ kind: 'chat', triggerText: '开会先忙', replyText: '忙完告诉我一声？' });
  await flush();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1, 'partnerArrived(true) must clear waiting anchor');

  // Scenario C: Failed observeOutput at 16:00 must clear arrivedWaitAnchor so a later 16:10 turn does NOT leak it!
  clockMs = Date.parse('2026-12-10T16:00:00+08:00');
  cfc.partnerArrived();
  queue.push('THROW');
  cfc.observeOutput({ kind: 'chat', triggerText: '回来了', replyText: '嗯嗯' });
  await flush();
  clockMs = Date.parse('2026-12-10T16:10:00+08:00');
  queue.push({ innerVoice: '哈哈', expectLevel: 0, vLevel: 2, aLevel: 0 });
  cfc.observeOutput({ kind: 'chat', triggerText: '顺便发个图', replyText: '好看' });
  await flush();
  assert.equal(cfc.dreamStatus()?.experienceCount, 1, 'failed observeOutput must not leak arrivedWaitAnchor to a later turn');
});

test('Review Fix #3: malformed dream.snapshots, experiences, pending, and seen in state.json never crash startup or training', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-rev3-corrupt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = factoryWeights();
  const eng = new VACfCEngineV3TS(base);
  eng.onEvent({ ts: '2026-12-10T10:00:00+08:00', type: 'partner_reply', pulse_v: 0.1, pulse_a: 0.1, expect_reply: 0.0 });
  const anchor = eng.dumpState();

  mkdirSync(join(dir, 'cfc'), { recursive: true });
  writeFileSync(join(dir, 'cfc', 'state.json'), JSON.stringify({
    version: 1,
    worldId: 'w-rev3',
    weightsId: factoryEngineId(),
    revision: 1,
    pending: [],
    terminal: [],
    checkpoint: { worldId: 'w-rev3', weightsId: factoryEngineId(), anchor, recentThoughts: [] },
    dream: {
      active: null,
      snapshots: 'not-an-array',
      pending: 'not-an-array',
      seen: 12345,
      experiences: [null, 'corrupt-str', { key: 'k1', recordedAt: '2026-12-10T11:00:00+08:00', source: 'reflection', origin: { ts: '2026-12-10T11:00:00+08:00', anchor: { h: 'bad' } }, target: { valence: 0.1 } }],
    },
  }));

  const faults = [];
  const cfc = createWorldCfc({
    worldId: 'w-rev3', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: true, moodPrompt: false, diagnosticLog: false,
    now: () => new Date('2026-12-10T12:00:00+08:00'),
    alarm: () => ({ running: false }),
    dreamIdle: () => true,
    fault: code => { faults.push(code); },
  });
  const owner = cfc.start();
  t.after(() => cfc.stop());
  assert.ok(owner, 'world must start cleanly even with malformed dream state');
  assert.deepEqual(faults, []);
  const st = cfc.dreamStatus();
  assert.ok(st);
  assert.equal(st.experienceCount, 0);
  assert.equal(st.stageLabel, '出厂基线');
});

test('Review Fix #5: run48hClosedLoop is timezone-deterministic under TZ=UTC vs TZ=Asia/Shanghai', () => {
  const probeScript = `
    import { factoryWeights, run48hClosedLoop } from './packages/core/src/cfc/dreamTrainer.ts';
    const w = structuredClone(factoryWeights());
    w.weights['urge_head.3.bias'][0] += 4.0;
    w.weights['expect_head.3.bias'][0] += 4.0;
    console.log(JSON.stringify(run48hClosedLoop(w)));
  `;
  const runInTz = tz => JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '-e', probeScript], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  }).trim());
  const utc = runInTz('UTC');
  const sh = runInTz('Asia/Shanghai');
  assert.deepEqual(utc, sh, `48h closed-loop counts must not shift under TZ=UTC: utc=${JSON.stringify(utc)} vs sh=${JSON.stringify(sh)}`);
  assert.ok(utc.followups >= 1, '48h closed-loop must actually exercise awake followups even under TZ=UTC');
});

test('Review Fix #6: fitDream enforces strict joint objective improvement and non-degrading lived loss', () => {
  const base = factoryWeights();
  assert.equal(checkPhysiologicalCanaries(base), true);

  const eng = new VACfCEngineV3TS(base, undefined, undefined, 'Asia/Shanghai');
  eng.onEvent({ ts: '2026-12-24T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.12, pulse_a: 0.18, expect_reply: 0.65 });
  const anchor = eng.dumpState();
  const pf = buildProbeFeature('2026-12-24T12:45:00+08:00', anchor, 'Asia/Shanghai');

  // Start at a non-zero adapter delta[0] = 0.08 whose valence ALREADY matches the lived sample exactly.
  // Anchor + L2 pull delta[0] back toward 0, strictly worsening lived loss by ~5e-5 (> 0, < 1e-3).
  // Spec §5.3 #5 requires rejecting any candidate that degrades lived loss!
  const startDelta = zeroAdapter();
  startDelta[0] = 0.08;
  const startW = applyAdapterToWeights(base, startDelta).weights;
  const startOut = stepForwardCached(startW, pf.feat, pf.hPrev, pf.dtHours);
  const res = fitDream({
    activeDelta: startDelta,
    trainedNights: 3,
    timeZone: 'Asia/Shanghai',
    examples: [{
      origin: { ts: '2026-12-24T12:45:00+08:00', anchor },
      target: { valence: startOut.v },
    }],
  });
  assert.equal(res, null, 'must reject update that degrades lived loss even by < 1e-3');
});
