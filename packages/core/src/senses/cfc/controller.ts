import { moodLabelZh } from '../../cfc/mood.ts';
import { createLockedDshPrivateHost, type CfcPrivateHost } from '../../cfc/privateOutput.ts';
import { createWorldCfc, type WorldCfc } from '../../cfc/world.ts';
import type { Faults } from '../../faults.ts';
import type { WorldConfig } from '../../types.ts';
import type { createWorldSwitch } from '../../worldSwitch.ts';
import type { CfcEnvSnapshot, CfcInstaller } from './installer.ts';

type WorldSwitch = ReturnType<typeof createWorldSwitch>;
type CfcOptions = Parameters<typeof createWorldCfc>[0];

export interface CfcLiveStateView {
  moodLabel: string;
  valence: number;
  arousal: number;
  followupUrge: number;
  recallUrge: number;
  reflectionUrge?: number;
  expressionUrge?: number;
  ts: string;
}

export interface CfcSnapshotView {
  enabled: boolean;
  running: boolean;
  audited: boolean;
  available: boolean;
  reason?: string;
  recallThreshold: number;
  expressionThreshold: number;
  route?: { provider?: string; model?: string };
  state?: CfcLiveStateView;
  env: CfcEnvSnapshot;
}

export function createWorldCfcController(deps: {
  worldId: string;
  worldDir: string;
  timeZone: string;
  hasLifeStore: boolean;
  bridge: boolean;
  legacyConfig?: WorldConfig['cfc'];
  llm: unknown;
  power: WorldSwitch;
  installer: CfcInstaller;
  faults: Faults;
  homeRoute(): { provider?: string; model?: string } | undefined;
  alarm: CfcOptions['alarm'];
  proactive?: CfcOptions['proactive'];
  reflection?: CfcOptions['reflection'];
  dreamIdle?: CfcOptions['dreamIdle'];
  clue?: CfcOptions['clue'];
  proof?: CfcOptions['proof'];
  onStateChange?(): void;
}) {
  let active: WorldCfc | undefined;
  let activeHasRole = false;
  let lifeRunning = false;

  const hasCustomLegacy = Boolean(
    deps.legacyConfig && (deps.legacyConfig.enabled === true || deps.legacyConfig.observeOnly === false
      || deps.legacyConfig.moodPrompt === true || deps.legacyConfig.innerVoice === true
      || deps.legacyConfig.proactive === true || deps.legacyConfig.dream?.enabled === true
      || deps.legacyConfig.privateRoute?.audited === true),
  );
  const isLegacyCustom = () => !deps.power.cfcSettings().configuredOverride && hasCustomLegacy;
  const effectivePolicy = () => {
    const sw = deps.power.cfcSettings();
    const leg = isLegacyCustom() ? deps.legacyConfig : undefined;
    return {
      enabled: sw.enabled,
      audited: sw.audited,
      observeOnly: leg ? leg.observeOnly !== false : false,
      moodPrompt: leg ? leg.moodPrompt === true : true,
      innerVoice: leg ? leg.innerVoice === true : true,
      finalOnly: leg?.privateRoute ? leg.privateRoute.finalOnly === true : true,
      proactive: leg ? leg.proactive === true : true,
      proactiveChannel: leg?.proactiveChannel ?? 'room',
      dream: leg ? leg.dream?.enabled === true : true,
      privateRoute: leg?.privateRoute,
      legacyEmbedding: leg?.embedding,
      recallThreshold: sw.recallThreshold,
      expressionThreshold: sw.expressionThreshold,
    };
  };

  const baseHost = !deps.bridge
    ? createLockedDshPrivateHost(deps.llm, (provider, model) => {
        if (!hostActive()) return false;
        const p = effectivePolicy();
        if (p.privateRoute?.provider && p.privateRoute.model) {
          return provider === p.privateRoute.provider && model === p.privateRoute.model;
        }
        const route = deps.homeRoute();
        return Boolean(route?.provider && route.model && provider === route.provider && model === route.model);
      }, { finalOnly: () => effectivePolicy().finalOnly })
    : undefined;

  const availability = (): { available: boolean; reason?: string } => {
    if (!deps.hasLifeStore) return { available: false, reason: 'CfC 需要已启用的生活线' };
    if (deps.bridge) return { available: false, reason: '启用旧阳台 bridge 时不支持 VA-CfC 私有输出' };
    if (!baseHost) return { available: false, reason: '当前宿主不支持 CfC 私有输出边界' };
    return { available: true };
  };

  function resolvedRole(p: ReturnType<typeof effectivePolicy>, env: CfcEnvSnapshot) {
    if (env.status === 'ready' && env.modelPath) return { modelPath: env.modelPath, pythonPath: env.pythonPath };
    if (isLegacyCustom() && p.legacyEmbedding?.modelPath) return p.legacyEmbedding;
    return undefined;
  }

  function hostActive(): boolean {
    const p = effectivePolicy();
    const env = deps.installer.snapshot();
    const avail = availability();
    const checkingRunning = Boolean(active && activeHasRole && env.status === 'checking');
    return Boolean(active && baseHost && avail.available && !p.observeOnly && p.innerVoice && p.audited && (checkingRunning || resolvedRole(p, env)));
  }

  function reconcile(running = lifeRunning): void {
    lifeRunning = running;
    deps.faults.clear('cfc');
    deps.faults.clear('cfc-private');
    deps.faults.clear('cfc-proactive');
    const p = effectivePolicy();
    const env = deps.installer.snapshot();
    const avail = availability();
    const role = resolvedRole(p, env);
    const legacy = isLegacyCustom();
    // Keep already-active WorldCfc alive while recheck runs; only stop if verification finishes non-ready.
    const checkingAlive = Boolean(active && env.status === 'checking');
    const canStart = lifeRunning && p.enabled && deps.hasLifeStore
      && (p.observeOnly || legacy || checkingAlive || (env.status === 'ready' && (!p.innerVoice || (p.audited && avail.available && Boolean(role)))));
    if (!canStart) {
      active?.stop();
      active = undefined;
      activeHasRole = false;
      if (p.enabled && !avail.available && avail.reason) deps.faults.set('cfc', avail.reason);
      else if (!legacy && p.enabled && lifeRunning && !p.observeOnly && env.status !== 'checking' && env.status !== 'installing' && env.status !== 'uninstalling' && env.status !== 'ready') {
        deps.faults.set('cfc', env.error ? `VA-CfC 本地环境未就绪：${env.error}` : 'VA-CfC 本地环境未就绪');
      }
      deps.onStateChange?.();
      return;
    }
    const legacyHostOk = Boolean(!p.observeOnly && p.innerVoice && p.audited && avail.available && role);
    if (legacy && p.innerVoice && !legacyHostOk) {
      deps.faults.set('cfc-private', 'CfC 内心 OS 需要已审核的精确模型路由、本地向量模型和支持的 DSH 版本；启用旧阳台时不接管。');
    }
    if (legacy && p.proactive && !(legacyHostOk && p.finalOnly)) {
      deps.faults.set('cfc-proactive', 'CfC 主动接话需要已审核的无工具模型出口。');
    }
    if (active) {
      active.setThresholds({ recall: p.recallThreshold, expression: p.expressionThreshold });
      deps.onStateChange?.();
      return;
    }
    const startRole = !p.observeOnly && p.innerVoice && (!legacy || legacyHostOk) ? role : undefined;
    active = createWorldCfc({
      worldId: deps.worldId, worldDir: deps.worldDir, weightsDir: env.weightsDir, timeZone: deps.timeZone,
      observeOnly: p.observeOnly, moodPrompt: p.moodPrompt,
      thresholds: { recall: p.recallThreshold, expression: p.expressionThreshold },
      alarm: deps.alarm,
      role: startRole,
      proactive: p.proactive && p.finalOnly && (!legacy || legacyHostOk) ? deps.proactive : undefined,
      reflection: p.finalOnly && p.audited && startRole ? deps.reflection : undefined,
      dreamIdle: p.dream ? deps.dreamIdle : undefined,
      clue: deps.clue, proof: deps.proof,
      fault: op => deps.faults.set('cfc', `CfC 心境时钟异常（${op}），不影响生活线。`),
      healthy: () => deps.faults.clear('cfc'),
    });
    activeHasRole = Boolean(startRole);
    active.start();
    deps.onStateChange?.();
  }

  const unsub = deps.installer.subscribe(() => { reconcile(lifeRunning); });

  const cfc: WorldCfc = {
    start() { reconcile(true); return undefined; },
    stop() { reconcile(false); },
    partnerArrived: busy => active?.partnerArrived(busy) ?? false,
    event: (owner, event) => active?.event(owner, event) ?? false,
    chatMood: () => active?.chatMood(),
    moodNotice: kind => active?.moodNotice(kind),
    thoughtContext: kind => active?.thoughtContext(kind),
    roomEvent: (session, event) => active?.roomEvent(session, event),
    observeOutput: input => active?.observeOutput(input) ?? false,
    reserveRoom: input => active?.reserveRoom(input),
    channelMayQueue: (ch, id, target) => active?.channelMayQueue(ch, id, target) ?? false,
    channelReceipt: (ch, id, target, status) => active?.channelReceipt(ch, id, target, status) ?? false,
    cancelTrigger: id => active?.cancelTrigger(id),
    seedClue: (id, minutes) => active?.seedClue(id, minutes) ?? false,
    rollbackDream: () => active?.rollbackDream() ?? false,
    dreamTargets: () => active?.dreamTargets() ?? [],
    recordDreamFeedback: (id, val) => active?.recordDreamFeedback(id, val) ?? false,
    setThresholds: next => active?.setThresholds(next),
    snapshot: () => active?.snapshot() ?? { running: false },
  };

  return {
    cfc,
    host: baseHost as CfcPrivateHost | undefined,
    hostActive,
    toggle(input: { enabled: boolean; audited?: boolean }, running = lifeRunning): string | undefined {
      const current = deps.power.cfcSettings();
      const nextAudited = input.audited ?? current.audited;
      if (input.enabled) {
        const avail = availability();
        if (!avail.available) return avail.reason;
        if (!nextAudited) return '请先勾选确认私有独白隐私告知';
        if (deps.installer.snapshot().status !== 'ready') return '请先完成 VA-CfC 本地环境安装';
      }
      deps.power.setCfcSettings({ enabled: input.enabled, ...(input.audited !== undefined ? { audited: input.audited } : {}) });
      reconcile(running);
      return undefined;
    },
    setThresholds(patch: { recall?: number | null; expression?: number | null }) {
      const updated = deps.power.setCfcSettings({
        ...(patch.recall !== undefined ? { recallThreshold: patch.recall } : {}),
        ...(patch.expression !== undefined ? { expressionThreshold: patch.expression } : {}),
      });
      active?.setThresholds({ recall: updated.recallThreshold, expression: updated.expressionThreshold });
      deps.onStateChange?.();
    },
    reconcile,
    proactiveChannel: () => effectivePolicy().proactiveChannel,
    features() {
      const p = effectivePolicy();
      return { proactive: Boolean(active && p.proactive && p.finalOnly && hostActive()), dream: Boolean(active && p.dream) };
    },
    snapshot(running = lifeRunning): CfcSnapshotView {
      const sw = deps.power.cfcSettings();
      const env = deps.installer.snapshot();
      const avail = availability();
      const legRoute = isLegacyCustom() ? deps.legacyConfig?.privateRoute : undefined;
      const route = legRoute?.provider && legRoute.model ? { provider: legRoute.provider, model: legRoute.model } : deps.homeRoute();
      const clockSnap = running && active ? active.snapshot() : undefined;
      const point = clockSnap && 'current' in clockSnap ? clockSnap.current : undefined;
      return {
        enabled: sw.enabled,
        running: Boolean(running && active),
        audited: sw.audited,
        available: avail.available,
        ...(avail.reason ? { reason: avail.reason } : {}),
        recallThreshold: sw.recallThreshold,
        expressionThreshold: sw.expressionThreshold,
        ...(route?.provider || route?.model ? { route } : {}),
        ...(point ? {
          state: {
            moodLabel: moodLabelZh(point.mood_label),
            valence: point.valence,
            arousal: point.arousal,
            followupUrge: point.followup_urge,
            recallUrge: point.recall_urge,
            reflectionUrge: point.reflection_urge,
            expressionUrge: point.expression_urge,
            ts: point.ts,
          },
        } : {}),
        env,
      };
    },
    dispose() { unsub(); active?.stop(); active = undefined; },
  };
}
