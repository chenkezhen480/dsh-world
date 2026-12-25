import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  adapterDimFor,
  applyAdapterToWeights,
  buildAdapterSpec,
  buildProbeFeature,
  stepBackwardAdapter,
  stepForwardCached,
  validateAdapterDelta,
} from 'dsh-world-core/internal/cfc/dreamAdapter';
import { dreamAdapterVersion, validDreamVersion, fitDream } from 'dsh-world-core/internal/cfc/dreamTrainer';
import { isV43Weights, VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { tryResolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';

const vaCfcRoot = [resolve('..', 'va-cfc'), resolve('..', 'VA-CFC')].find(d => existsSync(resolve(d, 'v4_3', 'adapter.py')));

function resolveV43Assets() {
  const fromSdk = tryResolveCfcWeightFile('engine');
  if (fromSdk) {
    try {
      const parsed = JSON.parse(readFileSync(fromSdk, 'utf8'));
      if (isV43Weights(parsed)) {
        const replay = tryResolveCfcWeightFile('replay');
        return { enginePath: fromSdk, weights: parsed, hasReplay: Boolean(replay), weightsDir: undefined };
      }
    } catch { /* fall through */ }
  }
  if (vaCfcRoot) {
    const sibling = resolve(vaCfcRoot, 'v4_3', 'weights', 'va_cfc_v4_3_weights.json');
    if (existsSync(sibling)) {
      const parsed = JSON.parse(readFileSync(sibling, 'utf8'));
      if (isV43Weights(parsed)) {
        const replay = tryResolveCfcWeightFile('replay', vaCfcRoot);
        return { enginePath: sibling, weights: parsed, hasReplay: Boolean(replay), weightsDir: vaCfcRoot };
      }
    }
  }
  return undefined;
}

function tryRunPython(args) {
  for (const bin of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      return execFileSync(bin, args, { encoding: 'utf8' });
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      throw err;
    }
  }
  return undefined;
}

describe('VA-CfC v4.3 dynamic local adapter (cfc-adapter-v3) cross-language parity & compatibility', () => {
  it('derives dynamic spec from v4.3 weights and matches Python forward & analytic gradients within 1e-6', (t) => {
    const found = resolveV43Assets();
    if (!found) { t.skip('VA-CfC v4.3 weights not present'); return; }
    const { enginePath, weights: base } = found;
    const spec = buildAdapterSpec(base);
    const dim = adapterDimFor(base);
    assert.equal(dim, spec.reduce((s, x) => s + x.size, 0));
    assert.ok(!spec.some(s => s.key.startsWith('expect_head')));

    const delta = Array.from({ length: dim }, (_, i) => ((i % 9) - 4) * 0.008);
    assert.equal(validateAdapterDelta(delta, base), true);
    // Reject wrong-length legacy 149-dim v2 delta against v4.3 weights (Review Focus #5)
    assert.equal(validateAdapterDelta(new Array(149).fill(0), base), false);

    const anchor = {
      h: Array.from({ length: base.hidden_dim }, (_, i) => ((i % 7) - 3) * 0.1),
      lastEventTs: '2026-12-25T11:00:00+08:00',
      activeClueId: null,
      activeClueExpiresTs: null,
      activeClueValence: 0.25,
      activeClueUrgency: 0.35,
      deliveredClueIds: [],
      alarmInProgress: false,
      unansweredHookActive: false,
      partnerBusyActive: false,
      thought: { ts: '2026-12-25T11:00:00+08:00', ref: null, pulseV: 0.2, pulseA: 0.1, valence: 0.3, urgency: 0.7 },
    };
    const ts = '2026-12-25T11:30:00+08:00';
    const target = { valence: 0.35, arousal: -0.15, expression: 0.80, reflection: 0.10 };
    const eff = applyAdapterToWeights(base, delta);
    const pf = buildProbeFeature(ts, anchor, 'Asia/Shanghai', base.hidden_dim);
    const fwd = stepForwardCached(eff.weights, pf.feat, pf.hPrev, pf.dtHours);
    const grad = new Float64Array(dim);
    stepBackwardAdapter(eff.weights, fwd, {
      dv: fwd.v - target.valence,
      da: fwd.a - target.arousal,
      dExpect: 0,
      duExpr: (fwd.uExpr - target.expression) * fwd.uExpr * (1 - fwd.uExpr),
      duRefl: (fwd.uRefl - target.reflection) * fwd.uRefl * (1 - fwd.uRefl),
    }, grad, spec);

    if (!vaCfcRoot) return;
    const pyCode = `
import json, sys
sys.path.insert(0, sys.argv[1])
from v4_3.adapter import apply_adapter_to_weights, build_probe_feature, step_forward_cached, step_backward_adapter
base = json.load(open(sys.argv[2], encoding='utf8'))
arg = json.loads(sys.argv[3])
eff = apply_adapter_to_weights(base, arg['delta'])
pf = build_probe_feature(arg['ts'], arg['anchor'], hidden_dim=base['hidden_dim'])
cache = step_forward_cached(eff, pf)
g = step_backward_adapter(eff, pf, cache, arg['target'], weight=1.0)
print(json.dumps({'out': cache['out'], 'grad': g}))
`;
    const pyRaw = tryRunPython(['-c', pyCode, vaCfcRoot, enginePath, JSON.stringify({ delta, ts, anchor, target })]);
    if (pyRaw === undefined) return;
    const py = JSON.parse(pyRaw);
    assert.ok(Math.abs(fwd.v - py.out[0]) < 1e-6);
    assert.ok(Math.abs(fwd.a - py.out[1]) < 1e-6);
    assert.ok(Math.abs(fwd.uExpr - py.out[2]) < 1e-6);
    assert.ok(Math.abs(fwd.uRefl - py.out[3]) < 1e-6);
    let maxDiff = 0;
    for (let i = 0; i < dim; i++) maxDiff = Math.max(maxDiff, Math.abs(grad[i] - py.grad[i]));
    assert.ok(maxDiff < 1e-6, `TS vs Python adapter grad maxDiff=${maxDiff}`);
  });

  it('trains and validates cfc-adapter-v3 via fitDream on v4.3 weights and rejects stale v2 version', (t) => {
    const found = resolveV43Assets();
    if (!found) { t.skip('VA-CfC v4.3 weights not present'); return; }
    const { enginePath, weights: base, hasReplay, weightsDir } = found;
    const resolvedDir = weightsDir ?? dirname(enginePath);
    const dim = adapterDimFor(base);
    const v3Ver = dreamAdapterVersion(new Array(dim).fill(0.01), undefined, 1, base);
    assert.ok(v3Ver.id.startsWith('cfc-adapter-v3:'));
    assert.equal(validDreamVersion(v3Ver, resolvedDir), true);
    // Old 149-dim v2 version must be cleanly rejected under v4.3 weights
    const staleV2 = { id: 'cfc-adapter-v2:deadbeef', delta: new Array(149).fill(0.01) };
    assert.equal(validDreamVersion(staleV2, resolvedDir), false);

    if (!hasReplay) return;
    const eng = new VACfCEngineV3TS(base, undefined, undefined, 'Asia/Shanghai');
    eng.onEvent({ ts: '2026-12-25T11:00:00+08:00', type: 'partner_reply', pulse_v: 0.15, pulse_a: 0.10, reach_impulse: 0.30 });
    const anchor = eng.dumpState();
    const examples = Array.from({ length: 6 }, () => ({
      origin: { ts: '2026-12-25T11:30:00+08:00', anchor },
      target: { expression: 0.85 },
      weight: 1.2,
    }));
    const trained = fitDream({ examples, ...(weightsDir ? { weightsDir } : {}), timeZone: 'Asia/Shanghai' });
    assert.ok(trained, 'fitDream must produce an accepted cfc-adapter-v3 candidate');
    assert.ok(trained.id.startsWith('cfc-adapter-v3:'));
    assert.equal(trained.delta?.length, dim);
  });
});
