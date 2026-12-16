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
  e.onEvent({ ts: nowTs, type: 'partner_reply', pulse_v: -0.6, pulse_a: 0.7 });
  e.onEvent({ ts: '2026-12-16T10:02:00+08:00', type: 'self_emotional_hook' });
  const oneHourLater = '2026-12-16T11:00:00+08:00';
  const highFollowup = e.probe(oneHourLater);
  assert.equal(highFollowup.followup_urge > 0.45 && highFollowup.followup_urge < 0.95, true);
  assert.equal(highFollowup.action, 'none');
  e.setThresholds({ followup: 0.45 });
  assert.equal(e.probe(oneHourLater).action, 'followup');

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

test('worldSwitch persists VA-CfC switch, audited flag, and thresholds while honoring legacy config.cfc as initial default', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-switch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { createWorldSwitch } = await import('../src/worldSwitch.ts');

  const fresh = createWorldSwitch(dir);
  assert.deepEqual(fresh.cfcSettings(), {
    enabled: false, audited: false, followupThreshold: 0.45, recallThreshold: 0.45, configuredOverride: false,
  });

  fresh.setCfcSettings({ audited: true, enabled: true, followupThreshold: 0.62, recallThreshold: 0.38 });
  assert.deepEqual(createWorldSwitch(dir).cfcSettings(), {
    enabled: true, audited: true, followupThreshold: 0.62, recallThreshold: 0.38, configuredOverride: true,
  });

  fresh.setCfcSettings({ followupThreshold: null, recallThreshold: null, enabled: false });
  const reset = createWorldSwitch(dir).cfcSettings();
  assert.equal(reset.followupThreshold, 0.45);
  assert.equal(reset.recallThreshold, 0.45);
  assert.equal(reset.enabled, false);
  assert.equal(reset.audited, true);

  // Hand-edited out-of-range values fall back safely to 0.45 without throwing.
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'world.json'), JSON.stringify({
    running: false, cfc: { enabled: true, audited: true, followupThreshold: 2.5, recallThreshold: 0.001 },
  }));
  assert.deepEqual(createWorldSwitch(dir).cfcSettings(), {
    enabled: true, audited: true, followupThreshold: 0.45, recallThreshold: 0.45, configuredOverride: true,
  });

  // Legacy config.cfc acts as initial default when world.json has no cfc block yet.
  const legacyDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-legacy-'));
  t.after(() => rmSync(legacyDir, { recursive: true, force: true }));
  const legacy = createWorldSwitch(legacyDir, 'workspace', '09:00', {
    cfc: { enabled: true, observeOnly: false, moodPrompt: true, innerVoice: true, privateRoute: { provider: 'p', model: 'm', audited: true, finalOnly: true } },
  });
  assert.deepEqual(legacy.cfcSettings(), {
    enabled: true, audited: true, followupThreshold: 0.45, recallThreshold: 0.45, configuredOverride: false,
  });
  legacy.setCfcSettings({ enabled: false });
  assert.equal(createWorldSwitch(legacyDir, 'workspace', '09:00', { cfc: { enabled: true } }).cfcSettings().enabled, false);
});

test('createWorldCfcController supports hot toggle on/off preserving state.json and dynamic home route matching', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-ctrl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { createWorldSwitch } = await import('../src/worldSwitch.ts');
  const { createWorldCfcController } = await import('../src/senses/cfc/controller.ts');
  const { Faults } = await import('../src/faults.ts');
  const { existsSync, readFileSync } = await import('node:fs');
  const power = createWorldSwitch(dir);
  let envReady = false;
  const fakeInstaller = {
    snapshot: () => envReady
      ? { status: 'ready' as const, sharedDir: dir, source: 'shared' as const, modelPath: join(dir, 'missing-model'), pythonPath: 'python' }
      : { status: 'missing' as const, sharedDir: dir },
    recheck: async () => fakeInstaller.snapshot(),
    install: async () => fakeInstaller.snapshot(),
    cancel: () => {},
    subscribe: () => () => {},
    dispose: () => {},
  };
  const faults = new Faults();
  const fakeLlm = Object.create(LlmRuntime.prototype);
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true, bridge: false,
    llm: fakeLlm, power, installer: fakeInstaller, faults,
    homeRoute: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    alarm: () => ({}),
  });
  assert.match(ctrl.toggle({ enabled: true, audited: false }, true) ?? '', /隐私/);
  assert.match(ctrl.toggle({ enabled: true, audited: true }, true) ?? '', /环境/);
  envReady = true;
  assert.equal(ctrl.toggle({ enabled: true, audited: true }, true), undefined);
  assert.equal(ctrl.hostActive(), true);
  assert.equal(ctrl.host?.supports('deepseek', 'deepseek-chat'), true);
  assert.equal(ctrl.host?.supports('other', 'm'), false);
  ctrl.cfc.partnerArrived();
  const liveSnap = ctrl.snapshot(true);
  assert.ok(liveSnap.state);
  assert.equal(typeof liveSnap.state.valence, 'number');
  assert.equal(typeof liveSnap.state.arousal, 'number');
  assert.equal(typeof liveSnap.state.followupUrge, 'number');
  assert.equal(typeof liveSnap.state.recallUrge, 'number');
  assert.ok(liveSnap.state.moodLabel.length > 0 && liveSnap.state.ts.length > 0);
  const file = join(dir, 'cfc', 'state.json');
  assert.equal(existsSync(file), true);
  assert.equal(ctrl.toggle({ enabled: false }, true), undefined);
  assert.equal(ctrl.snapshot(true).state, undefined);
  assert.equal(ctrl.hostActive(), false);
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).checkpoint.stoppedAt);
  assert.equal(ctrl.toggle({ enabled: true }, true), undefined);
  assert.equal(ctrl.hostActive(), true);
  ctrl.dispose();
});

test('legacy config.cfc takeover updates host.finalOnly dynamically, preserves active CfC during recheck, and matches legacy moodPrompt faults', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cfc-legacy-takeover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { createWorldSwitch } = await import('../src/worldSwitch.ts');
  const { createWorldCfcController } = await import('../src/senses/cfc/controller.ts');
  const { Faults } = await import('../src/faults.ts');

  let snap: { status: 'missing' | 'checking' | 'ready'; sharedDir: string; source?: 'shared'; modelPath?: string; pythonPath?: string } = {
    status: 'ready', sharedDir: dir, source: 'shared', modelPath: join(dir, 'm'), pythonPath: 'py',
  };
  const subs = new Set<() => void>();
  const fakeInstaller = {
    snapshot: () => snap,
    recheck: async () => snap,
    install: async () => snap,
    cancel: () => {},
    subscribe: (fn: () => void) => { subs.add(fn); return () => subs.delete(fn); },
    dispose: () => {},
  };
  const faults = new Faults();
  const legacyCfg = {
    enabled: true, observeOnly: false, moodPrompt: true, innerVoice: true, proactive: true,
    privateRoute: { provider: 'test', model: 'test', audited: true, finalOnly: false },
    embedding: { modelPath: join(dir, 'm') },
  };
  const power = createWorldSwitch(dir, 'workspace', '09:00', { cfc: legacyCfg });
  const ctrl = createWorldCfcController({
    worldId: 'fish', worldDir: dir, timeZone: 'Asia/Shanghai', hasLifeStore: true, bridge: false,
    legacyConfig: legacyCfg,
    llm: Object.create(LlmRuntime.prototype), power, installer: fakeInstaller, faults,
    homeRoute: () => ({ provider: 'deepseek', model: 'chat' }),
    alarm: () => ({}),
  });
  ctrl.reconcile(true);
  assert.equal(ctrl.snapshot(true).running, true);
  assert.equal(ctrl.hostActive(), true);
  assert.equal(ctrl.host?.finalOnly, false);
  assert.equal(ctrl.features().proactive, false);

  // Toggling via console immediately flips host.finalOnly = true without restart.
  assert.equal(ctrl.toggle({ enabled: true, audited: true }, true), undefined);
  assert.equal(ctrl.host?.finalOnly, true);
  assert.equal(ctrl.features().proactive, true);
  assert.equal(ctrl.snapshot(true).running, true);

  // Switching installer into 'checking' must NOT stop the running WorldCfc.
  snap = { status: 'checking', sharedDir: dir };
  for (const fn of subs) fn();
  assert.equal(ctrl.snapshot(true).running, true);
  assert.equal(ctrl.hostActive(), true);
  ctrl.dispose();

  // Partial legacy config (innerVoice without audited/embedding) still starts moodPrompt and surfaces cfc-private fault.
  const partialDir = mkdtempSync(join(tmpdir(), 'dsh-cfc-legacy-partial-'));
  t.after(() => rmSync(partialDir, { recursive: true, force: true }));
  const partialFaults = new Faults();
  const partialLegacy = { enabled: true, observeOnly: false, moodPrompt: true, innerVoice: true };
  const partialCtrl = createWorldCfcController({
    worldId: 'fish', worldDir: partialDir, timeZone: 'Asia/Shanghai', hasLifeStore: true, bridge: false,
    legacyConfig: partialLegacy,
    llm: Object.create(LlmRuntime.prototype), power: createWorldSwitch(partialDir, 'workspace', '09:00', { cfc: partialLegacy }),
    installer: { snapshot: () => ({ status: 'missing', sharedDir: partialDir }), recheck: async () => ({ status: 'missing', sharedDir: partialDir }), install: async () => ({ status: 'missing', sharedDir: partialDir }), cancel: () => {}, subscribe: () => () => {}, dispose: () => {} },
    faults: partialFaults, homeRoute: () => undefined, alarm: () => ({}),
  });
  partialCtrl.reconcile(true);
  assert.equal(partialCtrl.snapshot(true).running, true);
  assert.equal(partialCtrl.hostActive(), false);
  assert.ok(partialFaults.list().some(f => /内心 OS/.test(f)));
  partialCtrl.dispose();
});
