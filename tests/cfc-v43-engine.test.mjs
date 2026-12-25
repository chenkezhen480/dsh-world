import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { VACfCEngineV3TS } from '../packages/core/src/cfc/engine.ts';

const V43_WEIGHTS_PATH = join('C:', 'projects', 'VA-CFC', 'v4_3', 'weights', 'va_cfc_v4_3_weights.json');

describe('VA-CfC v4.3 TypeScript engine parity, unified expression, and migration safety', () => {
  it('matches Python VACfCEngineV43 within 1e-4 across partner, alarm, group, and proactive events', () => {
    const weights = JSON.parse(readFileSync(V43_WEIGHTS_PATH, 'utf8'));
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

    const pyCode = `
import json, sys
sys.path.insert(0, r'C:\\projects\\VA-CFC')
from v4_3.state import VACfCEngineV43
eng = VACfCEngineV43(r'${V43_WEIGHTS_PATH.replace(/\\/g, '\\\\')}')
for ev in json.loads(sys.argv[1]):
    eng.on_event(ev)
print(json.dumps(eng.probe('2026-12-25T11:45:00+08:00')))
`;
    const pyProbe = JSON.parse(execFileSync('python', ['-c', pyCode, JSON.stringify(events)], { encoding: 'utf8' }));
    assert.ok(Math.abs(tsProbe.valence - pyProbe.valence) < 1e-4, `valence ${tsProbe.valence} vs ${pyProbe.valence}`);
    assert.ok(Math.abs(tsProbe.arousal - pyProbe.arousal) < 1e-4, `arousal ${tsProbe.arousal} vs ${pyProbe.arousal}`);
    assert.ok(Math.abs(tsProbe.expression_urge - pyProbe.expression_urge) < 1e-4);
    assert.ok(Math.abs(tsProbe.reflection_urge - pyProbe.reflection_urge) < 1e-4);
    assert.equal(tsProbe.action, pyProbe.action);
  });

  it('preserves partner waiting across interleaved solo alarms and fires unified expression (not followup)', () => {
    const weights = JSON.parse(readFileSync(V43_WEIGHTS_PATH, 'utf8'));
    const eng = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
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

  it('triggers expression for solo high-reach share while keeping group_chat forced to reach=0', () => {
    const weights = JSON.parse(readFileSync(V43_WEIGHTS_PATH, 'utf8'));
    const engShare = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
    engShare.onEvent({ ts: '2026-12-25T10:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.10, pulse_a: -0.05, reach_impulse: 0.0 });
    engShare.onEvent({ ts: '2026-12-25T10:40:00+08:00', type: 'schedule_reminder', pulse_v: 0.45, pulse_a: 0.40, reach_impulse: 0.65 });
    let maxShareU = 0;
    for (let m = 10; m <= 36; m += 2) {
      const ts = new Date(Date.parse('2026-12-25T10:40:00+08:00') + m * 60_000).toISOString();
      maxShareU = Math.max(maxShareU, engShare.probe(ts).expression_urge);
    }
    assert.ok(maxShareU >= 0.45, `expected solo share uExpr >= 0.45, got ${maxShareU}`);

    const engGrp = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
    engGrp.onEvent({ ts: '2026-12-25T10:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.10, pulse_a: -0.05, reach_impulse: 0.0 });
    engGrp.onEvent({ ts: '2026-12-25T10:30:00+08:00', type: 'group_chat', pulse_v: 0.45, pulse_a: 0.40, reach_impulse: 0.65 });
    const pGrp = engGrp.probe('2026-12-25T11:00:00+08:00');
    assert.ok(pGrp.expression_urge < 0.30, `group_chat must force reach=0, got uExpr=${pGrp.expression_urge}`);
  });

  it('Review Focus #5: safely resets mismatched legacy h.length (24 -> hidden_dim) on loadState without throwing', () => {
    const weights = JSON.parse(readFileSync(V43_WEIGHTS_PATH, 'utf8'));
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
    // Can immediately accept new events and probe cleanly
    eng.onEvent({ ts: '2026-12-25T11:00:00+08:00', type: 'partner_reply', pulse_v: 0.2, pulse_a: 0.1, reach_impulse: 0.0 });
    assert.equal(eng.dumpState().h?.length, weights.hidden_dim);
  });

  it('Review Fix #4: revoked/expressed reflection must not suppress a subsequent solo high-reach schedule_reminder', () => {
    const weights = JSON.parse(readFileSync(V43_WEIGHTS_PATH, 'utf8'));
    const eng = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
    eng.onEvent({ ts: '2026-12-25T10:00:00+08:00', type: 'calm_chat_closed', pulse_v: 0.10, pulse_a: -0.05, reach_impulse: 0.0 });
    eng.onEvent({ ts: '2026-12-25T12:00:00+08:00', type: 'reflected', pulse_v: -0.35, pulse_a: 0.20, clue_id: 'revoked-mem', clue_urgency: 0.72 });
    // Revoking the reflection memory hides the reflection itself
    assert.equal(eng.probe('2026-12-25T12:10:00+08:00', undefined, undefined, false, { canRead: () => false }).action, 'none');
    // A subsequent exciting solo alarm with reach_impulse=0.65 MUST clear stale thought and fire expression!
    eng.onEvent({ ts: '2026-12-25T12:40:00+08:00', type: 'schedule_reminder', pulse_v: 0.45, pulse_a: 0.40, reach_impulse: 0.65 });
    let fired = false;
    for (let m = 10; m <= 38; m += 2) {
      const ts = new Date(Date.parse('2026-12-25T12:40:00+08:00') + m * 60_000).toISOString();
      const p = eng.probe(ts, undefined, undefined, false, { canRead: () => false });
      if (p.action === 'expression' && p.clue_id === null) { fired = true; break; }
    }
    assert.equal(fired, true, 'solo high-reach schedule_reminder must not be suppressed by a prior revoked reflection');
  });
});
