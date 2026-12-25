import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { VACfCEngineV3TS } from 'dsh-world-core/internal/cfc/engine';
import { createCfcSdk, resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';

const weightsPath = resolveCfcWeightFile('engine');
const replayPath = resolveCfcWeightFile('replay');
const legacyMotivationPath = new URL('../assets/cfc/motivation-v1.json', import.meta.url);
const pyRefCsvPath = process.env.DSH_CFC_REFERENCE_CSV?.trim() || '';

test('VA-CfC v4 TypeScript engine matches Python/PyTorch reference predictions on held-out test split', () => {
  assert.equal(existsSync(legacyMotivationPath), false, 'motivation-v1.json must be removed in v4');
  const weights = JSON.parse(readFileSync(weightsPath, 'utf8'));
  assert.equal(weights.input_dim, 12);
  assert.ok(['va_cfc_v4_unified_reflection', 'va_cfc_v4_2_learned_expectation', 'va_cfc_v4_3_unified_expression'].includes(weights.version));

  const sdk = createCfcSdk();
  assert.ok(sdk.engine instanceof VACfCEngineV3TS);
  assert.equal('motivation' in sdk, false, 'SDK should no longer export logistic motivation weights');

  const rows = readFileSync(replayPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((row) => row.split_hint === 'test' || row.split_hint === 'val');
  assert.ok(rows.length >= 60);

  const refMap = new Map();
  if (existsSync(pyRefCsvPath)) {
    const lines = readFileSync(pyRefCsvPath, 'utf8').trim().split('\n');
    for (let i = 1; i < lines.length; i++) {
      const [trajId, ts, v, a, uExpr, uRefl, action, blockedBy, clueId] = lines[i].trim().split(',');
      refMap.set(`${trajId}|${ts}`, {
        v: Number(v),
        a: Number(a),
        uExpr: Number(uExpr),
        uRefl: Number(uRefl),
        action,
        blockedBy: blockedBy || null,
        clueId: clueId || null,
      });
    }
    assert.ok(refMap.size > 0);
  }

  let maxErr = 0;
  let actionMismatches = 0;
  let checkedRef = 0;
  let vaAbsSum = 0;
  let vaCount = 0;

  for (const row of rows) {
    const engine = new VACfCEngineV3TS(weights, row.sleep_window_local);
    for (const ev of row.events) {
      if (ev.type !== 'probe') {
        engine.onEvent(ev);
        continue;
      }
      const res = engine.probe(ev.ts, undefined, ev.clue_expires_ts, !!ev.alarm_running, {
        ...(ev.expressed !== undefined ? { expressed: ev.expressed } : {}),
        ...(ev.waiting !== undefined ? { waiting: ev.waiting } : {}),
      });
      assert.equal(res.followup_urge, res.expression_urge);
      assert.equal(res.recall_urge, res.reflection_urge);

      const expectedTarget = row.targets?.[ev.ts];
      if (expectedTarget) {
        vaAbsSum += Math.abs(res.valence - expectedTarget[0]) + Math.abs(res.arousal - expectedTarget[1]);
        vaCount += 2;
      }

      const ref = refMap.get(`${row.traj_id}|${ev.ts}`);
      if (ref) {
        checkedRef++;
        maxErr = Math.max(
          maxErr,
          Math.abs(res.valence - ref.v),
          Math.abs(res.arousal - ref.a),
          Math.abs(res.expression_urge - ref.uExpr),
          Math.abs(res.reflection_urge - ref.uRefl),
        );
        if (res.action !== ref.action || res.blocked_by !== ref.blockedBy || res.clue_id !== ref.clueId) {
          actionMismatches++;
        }
      }
    }
  }

  assert.ok(vaAbsSum / vaCount < 0.035, `Expected held-out VA MAE < 0.035, got ${vaAbsSum / vaCount}`);
  if (refMap.size > 0) {
    assert.equal(checkedRef, refMap.size);
    assert.ok(maxErr < 5e-5, `Expected TS vs Python maxErr < 5e-5, got ${maxErr}`);
    assert.equal(actionMismatches, 0, `Expected 0 action/blocked_by/clue_id mismatches, got ${actionMismatches}`);
  }
});

test('VA-CfC v4 cold-start (h=null) returns neutral calm baseline instead of untrained affect_head(0) bias', () => {
  const { engine } = createCfcSdk();
  const cold = engine.probe('2026-12-17T11:00:00+08:00');
  assert.equal(cold.valence, 0);
  assert.equal(cold.arousal, 0);
  assert.equal(cold.mood_label, 'calm');
  assert.equal(cold.expression_urge, 0);
  assert.equal(cold.reflection_urge, 0);
  assert.equal(cold.action, 'none');
  assert.equal(cold.blocked_by, null);
  assert.equal(engine.probe('2026-12-17T03:00:00+08:00').blocked_by, 'sleep_window');
  assert.equal(engine.probe('2026-12-17T11:00:00+08:00', undefined, undefined, true).blocked_by, 'alarm_in_progress');
});

test('VA-CfC v4 natively drives zero-clue reflection, post-reflection cooldown, and revoked thought ref hiding', () => {
  const { engine } = createCfcSdk();
  engine.onEvent({ type: 'partner_reply', ts: '2026-12-15T12:00:00+08:00' });
  const quiet = engine.probe('2026-12-15T15:00:00+08:00');
  assert.equal(quiet.action, 'reflection');
  assert.equal(quiet.clue_id, null);

  engine.onEvent({ type: 'reflected', ts: '2026-12-15T15:00:00+08:00', pulse_v: -0.75, pulse_a: 0.45, clue_id: 'mem-1', clue_urgency: 0.72 });
  const afterRefl = engine.probe('2026-12-15T15:15:00+08:00');
  assert.equal(afterRefl.action, 'expression');
  assert.equal(afterRefl.clue_id, 'mem-1');
  assert.ok(afterRefl.reflection_urge < 0.45, `Expected post-reflection cooldown, got ${afterRefl.reflection_urge}`);

  const revoked = engine.probe('2026-12-15T15:15:00+08:00', undefined, undefined, false, { canRead: () => false });
  assert.equal(revoked.action, 'none');
  assert.equal(revoked.clue_id, null);
  assert.ok(revoked.expression_urge <= afterRefl.expression_urge);
});
