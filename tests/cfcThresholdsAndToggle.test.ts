import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LlmRuntime } from '@deepseek-ai/dsh-llm';
import { createLockedDshPrivateHost } from '../src/cfc/privateOutput.ts';
import { VACfCEngineV3TS, validCfcThreshold } from '../src/cfc/engine.ts';
import { createCfcSdk } from '../src/cfc/sdk.ts';
import { createWorldCfc } from '../src/cfc/world.ts';
import { fitDream } from '../src/cfc/dreamTrainer.ts';

test('createLockedDshPrivateHost checks LlmRuntime capability without pinning dsh-llm package version', () => {
  const pkgRequire = createRequire(import.meta.url);
  const pkg = pkgRequire('@deepseek-ai/dsh-llm/package.json') as { version: string };
  const savedVersion = pkg.version;
  pkg.version = '0.3.0-rc.2';
  try {
    const fake = Object.create(LlmRuntime.prototype) as LlmRuntime;
    const host = createLockedDshPrivateHost(fake, (p, m) => p === 'p' && m === 'm', { finalOnly: true });
    assert.ok(host);
    assert.equal(host.supports('p', 'm'), true);
    assert.equal(createLockedDshPrivateHost({} as unknown, () => true), undefined);
  } finally {
    pkg.version = savedVersion;
  }
});

test('VACfCEngineV3TS and createWorldCfc support configurable followup and recall thresholds without changing weightsId', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-thr-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const weights = JSON.parse(readFileSync(new URL('../assets/cfc/va_cfc_v3_2_weights.json', import.meta.url), 'utf8'));
  const engine = new VACfCEngineV3TS(weights, undefined, { followup: 0.9, recall: 0.2 });
  assert.deepEqual(engine.thresholds(), { followup: 0.9, recall: 0.2 });
  assert.equal(validCfcThreshold(0.45), true);
  assert.equal(validCfcThreshold(0.04), false);
  assert.equal(validCfcThreshold(0.96), false);
  assert.equal(validCfcThreshold(Number.NaN), false);
  assert.throws(() => engine.setThresholds({ followup: 0.01 }), RangeError);
  assert.throws(() => engine.setThresholds({ recall: 1.0 }), RangeError);

  const sdkDefault = createCfcSdk(undefined);
  const sdkCustom = createCfcSdk(undefined, { followup: 0.85, recall: 0.15 });
  assert.equal(sdkCustom.weightsId, sdkDefault.weightsId);

  const nowTs = '2026-12-16T10:00:00+08:00';
  const laterTs = '2026-12-16T10:05:00+08:00';
  const world = createWorldCfc({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai',
    observeOnly: false, moodPrompt: true, now: () => new Date(nowTs),
    alarm: () => ({}), thresholds: { followup: 0.95, recall: 0.95 }, fault: () => {},
  });
  const owner = world.start()!;
  assert.equal(world.event(owner, { ts: nowTs, type: 'self_emotional_hook' }), true);
  const e = new VACfCEngineV3TS(weights, undefined, { followup: 0.95, recall: 0.95 });
  e.onEvent({ ts: nowTs, type: 'user_message', semantic_valence: -0.6, semantic_arousal: 0.7 });
  e.onEvent({ ts: '2026-12-16T10:02:00+08:00', type: 'self_emotional_hook' });
  const twoHoursLater = '2026-12-16T12:00:00+08:00';
  const highFollowup = e.probe(twoHoursLater);
  assert.equal(highFollowup.followup_urge > 0.45 && highFollowup.followup_urge < 0.95, true);
  assert.equal(highFollowup.action, 'none');
  e.setThresholds({ followup: 0.45 });
  assert.equal(e.probe(twoHoursLater).action, 'followup');

  const r = new VACfCEngineV3TS(weights, undefined, { followup: 0.95, recall: 0.45 });
  r.onEvent({ ts: nowTs, type: 'memory_fragment_spark', clue_id: 'c1', clue_valence: -0.2, clue_urgency: 0.2 });
  const highRecall = r.probe(laterTs);
  assert.equal(highRecall.recall_urge > 0.2 && highRecall.recall_urge < 0.45, true);
  assert.equal(highRecall.action, 'none');
  r.setThresholds({ recall: 0.2 });
  assert.equal(r.probe(laterTs).action, 'recall');
  world.setThresholds({ followup: 0.2, recall: 0.3 });
  world.stop();

  const candidate = fitDream({
    examples: [{ origin: { ts: '2026-12-14T15:15:00+08:00', anchor: e.dumpState() }, target: { valence: 0.2 } }],
  });
  assert.ok(candidate === null || Array.isArray(candidate.biases));
});
