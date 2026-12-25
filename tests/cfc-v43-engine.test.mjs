import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isV43Weights, isV44Weights, VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { tryResolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';

const vaCfcRoot = [resolve('..', 'va-cfc'), resolve('..', 'VA-CFC')].find(d => existsSync(resolve(d, 'v4_4', 'state.py')) || existsSync(resolve(d, 'v4_3', 'state.py')));

function resolveV43EnginePath() {
  const fromSdk = tryResolveCfcWeightFile('engine');
  if (fromSdk) {
    try {
      const parsed = JSON.parse(readFileSync(fromSdk, 'utf8'));
      if (isV43Weights(parsed)) return { path: fromSdk, weights: parsed };
    } catch { /* fall through */ }
  }
  if (vaCfcRoot) {
    for (const rel of [['v4_4', 'weights', 'va_cfc_v4_4_weights.json'], ['v4_3', 'weights', 'va_cfc_v4_3_weights.json']]) {
      const sibling = resolve(vaCfcRoot, ...rel);
      if (existsSync(sibling)) {
        const parsed = JSON.parse(readFileSync(sibling, 'utf8'));
        if (isV43Weights(parsed)) return { path: sibling, weights: parsed };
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

describe('VA-CfC v4.3 TypeScript engine parity, unified expression, and migration safety', () => {
  it('matches Python VACfCEngineV43 within 1e-4 across partner, alarm, group, and proactive events', (t) => {
    const found = resolveV43EnginePath();
    if (!found) { t.skip('VA-CfC v4.3 engine weights not present'); return; }
    const { path: weightsPath, weights } = found;
    const eng = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
    assert.equal(eng.isV43(), true);

    const events = [
      { ts: '2026-12-25T11:06:10+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 },
      { ts: '2026-12-25T11:09:12+08:00', type: 'schedule_reminder', pulse_v: 0.22, pulse_a: 0.0, reach_impulse: 0.0 },
      { ts: '2026-12-25T11:15:00+08:00', type: 'group_chat', pulse_v: -0.22, pulse_a: 0.18, reach_impulse: 0.65 },
      { ts: '2026-12-25T11:20:08+08:00', type: 'schedule_reminder', pulse_v: 0.45, pulse_a: -0.15, reach_impulse: 0.0 },
    ];
    for (const ev of events) eng.onEvent(ev);
    const tsProbe = eng.probe('2026-12-25T11:45:00+08:00');
    assert.equal(tsProbe.reply_expectation, undefined);
    assert.notEqual(tsProbe.action, 'followup');

    if (!vaCfcRoot) return;
    const isV44 = isV44Weights(weights);
    const pyCode = isV44
      ? `
import json, sys
sys.path.insert(0, sys.argv[1])
from v4_4.state import VACfCEngineV44
eng = VACfCEngineV44(sys.argv[2])
for ev in json.loads(sys.argv[3]):
    eng.on_event(ev)
print(json.dumps(eng.probe('2026-12-25T11:45:00+08:00')))
`
      : `
import json, sys
sys.path.insert(0, sys.argv[1])
from v4_3.state import VACfCEngineV43
eng = VACfCEngineV43(sys.argv[2])
for ev in json.loads(sys.argv[3]):
    eng.on_event(ev)
print(json.dumps(eng.probe('2026-12-25T11:45:00+08:00')))
`;
    const pyRaw = tryRunPython(['-c', pyCode, vaCfcRoot, weightsPath, JSON.stringify(events)]);
    if (pyRaw === undefined) return;
    const pyProbe = JSON.parse(pyRaw);
    assert.ok(Math.abs(tsProbe.valence - pyProbe.valence) < 1e-4, `valence ${tsProbe.valence} vs ${pyProbe.valence}`);
    assert.ok(Math.abs(tsProbe.arousal - pyProbe.arousal) < 1e-4, `arousal ${tsProbe.arousal} vs ${pyProbe.arousal}`);
    assert.ok(Math.abs(tsProbe.expression_urge - pyProbe.expression_urge) < 1e-4);
    assert.ok(Math.abs(tsProbe.reflection_urge - pyProbe.reflection_urge) < 1e-4);
    assert.equal(tsProbe.action, pyProbe.action);
  });

  it('preserves partner waiting across interleaved solo alarms and fires unified expression (not followup)', (t) => {
    const found = resolveV43EnginePath();
    if (!found) { t.skip('VA-CfC v4.3 engine weights not present'); return; }
    const eng = new VACfCEngineV3TS(found.weights, undefined, undefined, 'Asia/Shanghai');
    eng.onEvent({ ts: '2026-12-25T11:06:10+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 });
    eng.onEvent({ ts: '2026-12-25T11:09:12+08:00', type: 'schedule_reminder', pulse_v: 0.22, pulse_a: 0.0, reach_impulse: 0.0 });
    eng.onEvent({ ts: '2026-12-25T11:17:00+08:00', type: 'schedule_reminder', pulse_v: 0.45, pulse_a: -0.15, reach_impulse: 0.0 });
    eng.onEvent({ ts: '2026-12-25T11:25:00+08:00', type: 'schedule_reminder', pulse_v: -0.22, pulse_a: -0.15, reach_impulse: 0.0 });

    let fired = false;
    for (let m = 30; m <= 65; m += 3) {
      const ts = new Date(Date.parse('2026-12-25T11:06:10+08:00') + m * 60_000).toISOString();
      const p = eng.probe(ts);
      assert.notEqual(p.action, 'followup');
      if (p.action === 'expression') { fired = true; break; }
    }
    assert.equal(fired, true, 'must trigger unified expression after interleaved alarms');
  });

  it('triggers expression for solo high-reach share while keeping group_chat forced to reach=0', (t) => {
    const found = resolveV43EnginePath();
    if (!found) { t.skip('VA-CfC v4.3 engine weights not present'); return; }
    const engShare = new VACfCEngineV3TS(found.weights, undefined, undefined, 'Asia/Shanghai');
    engShare.onEvent({ ts: '2026-12-25T10:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.10, pulse_a: -0.05, reach_impulse: 0.0 });
    engShare.onEvent({ ts: '2026-12-25T10:40:00+08:00', type: 'schedule_reminder', pulse_v: 0.45, pulse_a: 0.40, reach_impulse: 0.65 });
    let maxShareU = 0;
    for (let m = 10; m <= 36; m += 2) {
      const ts = new Date(Date.parse('2026-12-25T10:40:00+08:00') + m * 60_000).toISOString();
      maxShareU = Math.max(maxShareU, engShare.probe(ts).expression_urge);
    }
    assert.ok(maxShareU >= 0.45, `expected solo share uExpr >= 0.45, got ${maxShareU}`);

    const engGrp = new VACfCEngineV3TS(found.weights, undefined, undefined, 'Asia/Shanghai');
    engGrp.onEvent({ ts: '2026-12-25T10:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.10, pulse_a: -0.05, reach_impulse: 0.0 });
    engGrp.onEvent({ ts: '2026-12-25T10:30:00+08:00', type: 'group_chat', pulse_v: 0.45, pulse_a: 0.40, reach_impulse: 0.65 });
    const pGrp = engGrp.probe('2026-12-25T11:00:00+08:00');
    assert.ok(pGrp.expression_urge < 0.30, `group_chat must force reach=0, got uExpr=${pGrp.expression_urge}`);
  });

  it('Review Focus #5: safely resets mismatched legacy h.length (24 -> hidden_dim) on loadState without throwing', (t) => {
    const found = resolveV43EnginePath();
    if (!found) { t.skip('VA-CfC v4.3 engine weights not present'); return; }
    const { weights } = found;
    const eng = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
    assert.notEqual(weights.hidden_dim, 24);
    eng.loadState({
      h: new Array(24).fill(0.1),
      lastEventTs: '2026-12-25T10:00:00+08:00',
      activeClueId: null,
      activeClueExpiresTs: null,
      activeClueValence: 0.25,
      activeClueUrgency: 0.35,
      deliveredClueIds: ['old-clue-1'],
      reflectedRefs: ['old-ref-1'],
      alarmInProgress: false,
      unansweredHookActive: false,
      partnerBusyActive: false,
    });
    assert.equal(eng.dumpState().h, null);
    assert.deepEqual(eng.dumpState().deliveredClueIds, ['old-clue-1']);
    assert.deepEqual(eng.dumpState().reflectedRefs, ['old-ref-1']);
    eng.onEvent({ ts: '2026-12-25T11:00:00+08:00', type: 'partner_reply', pulse_v: 0.2, pulse_a: 0.1, reach_impulse: 0.0 });
    assert.equal(eng.dumpState().h?.length, weights.hidden_dim);
  });

  it('Review Fix #4: revoked/expressed reflection must not suppress a subsequent solo high-reach schedule_reminder', (t) => {
    const found = resolveV43EnginePath();
    if (!found) { t.skip('VA-CfC v4.3 engine weights not present'); return; }
    const eng = new VACfCEngineV3TS(found.weights, undefined, undefined, 'Asia/Shanghai');
    eng.onEvent({ ts: '2026-12-25T10:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.10, pulse_a: -0.05, reach_impulse: 0.0 });
    eng.onEvent({ ts: '2026-12-25T12:00:00+08:00', type: 'reflected', pulse_v: -0.35, pulse_a: 0.20, clue_id: 'revoked-mem', clue_urgency: 0.72 });
    assert.equal(eng.probe('2026-12-25T12:10:00+08:00', undefined, undefined, false, { canRead: () => false }).action, 'none');
    eng.onEvent({ ts: '2026-12-25T12:40:00+08:00', type: 'schedule_reminder', pulse_v: 0.45, pulse_a: 0.40, reach_impulse: 0.65 });
    let fired = false;
    for (let m = 10; m <= 38; m += 2) {
      const ts = new Date(Date.parse('2026-12-25T12:40:00+08:00') + m * 60_000).toISOString();
      const p = eng.probe(ts, undefined, undefined, false, { canRead: () => false });
      if (p.action === 'expression' && p.clue_id === null) { fired = true; break; }
    }
    assert.equal(fired, true, 'solo high-reach schedule_reminder must not be suppressed by a prior revoked reflection');
  });

  it('v4.4 Jump-Flow: stays responsive after 60m silence, recovers after expression_sent, and drops sharply on 30s rapid crisis', (t) => {
    const found = resolveV43EnginePath();
    if (!found) { t.skip('VA-CfC v4.3+ engine weights not present'); return; }
    const eng = new VACfCEngineV3TS(found.weights, undefined, undefined, 'Asia/Shanghai');
    assert.equal(eng.isV44(), isV44Weights(found.weights));
    eng.onEvent({ ts: '2026-12-25T19:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.15, pulse_a: 0.0, reach_impulse: 0.0 });
    let lastTs = '';
    for (let s = 0; s < 15; s++) {
      lastTs = new Date(Date.parse('2026-12-25T20:00:00+08:00') + s * 30_000).toISOString();
      eng.onEvent({ ts: lastTs, type: 'partner_reply', pulse_v: 0.45, pulse_a: 0.18, reach_impulse: 0.65 });
    }
    const afterLong = eng.probe(lastTs);
    assert.ok(afterLong.valence >= 0.35, `expected V >= 0.35 after 60m silence + 15 happy turns, got ${afterLong.valence}`);
    assert.ok(afterLong.arousal >= 0.12, `expected A >= 0.12 after 60m silence + 15 happy turns, got ${afterLong.arousal}`);

    // Rapid 30-second crisis shock from warm state must drop deeply (Jump-Flow)
    for (let s = 1; s <= 3; s++) {
      lastTs = new Date(Date.parse('2026-12-25T20:07:00+08:00') + s * 30_000).toISOString();
      eng.onEvent({ ts: lastTs, type: 'partner_reply', pulse_v: -0.45, pulse_a: 0.40, reach_impulse: 1.0 });
    }
    const afterShock = eng.probe(lastTs);
    assert.ok(afterShock.valence <= -0.28, `expected V <= -0.28 after 3x 30s crisis shock, got ${afterShock.valence}`);
    assert.ok(afterShock.arousal >= 0.30, `expected A >= 0.30 after 3x 30s crisis shock, got ${afterShock.arousal}`);

    const engEx = new VACfCEngineV3TS(found.weights, undefined, undefined, 'Asia/Shanghai');
    engEx.onEvent({ ts: '2026-12-25T19:00:00+08:00', type: 'partner_reply', pulse_v: 0.22, pulse_a: 0.18, reach_impulse: 0.65 });
    engEx.onEvent({ ts: '2026-12-25T19:25:00+08:00', type: 'expression_sent', pulse_v: -0.22, pulse_a: 0.18, reach_impulse: 0.65 });
    for (let s = 0; s < 5; s++) {
      lastTs = new Date(Date.parse('2026-12-25T19:25:30+08:00') + s * 30_000).toISOString();
      engEx.onEvent({ ts: lastTs, type: 'partner_reply', pulse_v: 0.45, pulse_a: 0.18, reach_impulse: 0.65 });
    }
    const afterEx = engEx.probe(lastTs);
    assert.ok(afterEx.valence >= 0.35, `expected V >= 0.35 after expression_sent + 5 happy turns, got ${afterEx.valence}`);
    assert.ok(afterEx.arousal >= 0.10, `expected A >= 0.10 after expression_sent + 5 happy turns, got ${afterEx.arousal}`);
  });
});
