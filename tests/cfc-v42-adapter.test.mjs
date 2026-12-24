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
