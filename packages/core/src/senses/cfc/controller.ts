import { createInlineAffectScorer, type InlineScoringScale } from '../../cfc/inlineScorer.ts';
import { moodLabelZh } from '../../cfc/mood.ts';
import { tryResolveCfcWeightFile } from '../../cfc/sdk.ts';
import { createLockedDshPrivateHost, type CfcPrivateHost, type ReasoningPreset } from '../../cfc/privateOutput.ts';
import { createWorldCfc, type CfcFaultSlot, type WorldCfc } from '../../cfc/world.ts';
import type { TrailKind } from '../../cfc/trail.ts';
import { VA_CFC_WEIGHTS_REVISION } from '../../cfc/weights.ts';
import type { Faults } from '../../faults.ts';
import type { WorldConfig } from '../../types.ts';
import { cfcRouteKey, type createWorldSwitch } from '../../worldSwitch.ts';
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
  replyExpectation?: number;
  ts: string;
}

export interface CfcSnapshotView {
  experimental: boolean;
  enabled: boolean;
  running: boolean;
  audited: boolean;
  routeAudited: boolean;
  available: boolean;
  reason?: string;
  recallThreshold: number;
  expressionThreshold: number;
  envReady?: boolean;
  route?: { provider?: string; model?: string };
  backend?: {
    scorer: 'llm-inline';
    engine: 'va-cfc-v4';
    weightsRevision: string;
    preview: boolean;
    diagnosticLog: boolean;
    calibration?: InlineScoringScale;
    reasoning?: { observe?: string; reflect?: string; proactive?: string };
    legacyVectorRemoved?: true;
  };
  health?: Partial<Record<CfcFaultSlot, string>>;
  quarantined?: number;
  dream?: {
    active: boolean;
    targets: number;
    trainedNights?: number;
    experienceCount?: number;
    divergenceNorm?: number;
    stageLabel?: string;
    canRollback?: boolean;
    canReset?: boolean;
    adapterDim?: number;
    lastTrainedNight?: string;
  };
  state?: CfcLiveStateView;
  env: CfcEnvSnapshot;
}

export function resolveCfcBackend(cfg?: WorldConfig['cfc']) {
  const legacyVectorRemoved = cfg?.scorer?.type === 'local-qwen'
    || Boolean(cfg?.embedding?.modelPath?.trim() || cfg?.scorer?.localQwen?.modelPath?.trim());
  const scorerType = 'llm-inline' as const;
  const engineType: 'va-cfc-v4' = cfg?.engine?.type ?? 'va-cfc-v4';
  const calibration: InlineScoringScale = cfg?.scorer?.calibration === 'numeric' ? 'numeric' : 'levels';
  const reasoning: { observe?: ReasoningPreset; reflect?: ReasoningPreset; proactive?: ReasoningPreset } = {
    observe: cfg?.llm?.reasoning?.observe ?? 'least',
    reflect: cfg?.llm?.reasoning?.reflect ?? 'low',
    proactive: cfg?.llm?.reasoning?.proactive ?? 'inherit',
  };
  return { scorerType, engineType, calibration, reasoning, legacyVectorRemoved };
}

export function createWorldCfcController(deps: {
  worldId: string;
  worldDir: string;
  timeZone: string;
  hasLifeStore: boolean;
  experimental?: boolean;
  bridge?: boolean;
  legacyConfig?: WorldConfig['cfc'];
  llm: unknown;
  power: WorldSwitch;
  installer: CfcInstaller;
  faults: Faults;
  homeRoute(): { provider?: string; model?: string } | undefined;
  sleepWindow?: () => [string, string] | undefined;
  alarm: CfcOptions['alarm'];
  proactive?: CfcOptions['proactive'];
  reflection?: CfcOptions['reflection'];
  dreamIdle?: CfcOptions['dreamIdle'];
  clue?: CfcOptions['clue'];
  lastChannel?: CfcOptions['lastChannel'];
  proof?: CfcOptions['proof'];
  onStateChange?(): void;
}) {
  const experimental = deps.experimental ?? (deps.legacyConfig?.experimental !== false);
  let active: WorldCfc | undefined;
  let activeHasRole = false;
  let activeSignature = '';
  let activeStarted = false;
  let lifeRunning = false;
  const slotFaults = new Map<CfcFaultSlot, string>();

  const syncFaults = () => {
    const msgs = [...slotFaults.values()];
    if (msgs.length) deps.faults.set('cfc', msgs.join('；'));
    else deps.faults.clear('cfc');
  };
  const setSlotFault = (slot: CfcFaultSlot, message: string) => {
    slotFaults.set(slot, message);
    syncFaults();
    deps.onStateChange?.();
  };
  const clearSlotFault = (slot?: CfcFaultSlot) => {
    if (!slot) {
      if (!slotFaults.size) return;
      slotFaults.clear();
    } else if (!slotFaults.delete(slot)) {
      return;
    }
    syncFaults();
    deps.onStateChange?.();
  };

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
    const cfg = deps.legacyConfig;
    const resolved = resolveCfcBackend(cfg);
    return {
      experimental,
      enabled: experimental && sw.enabled,
      requestedEnabled: sw.enabled,
      audited: sw.audited,
      auditedRoutes: sw.auditedRoutes,
      ...resolved,
      observeContextTurns: cfg?.llm?.observeContextTurns,
      observeOnly: leg ? leg.observeOnly !== false : (cfg?.observeOnly === true),
      moodPrompt: leg ? leg.moodPrompt === true : (cfg?.moodPrompt !== false),
      innerVoice: leg ? leg.innerVoice === true : (cfg?.innerVoice !== false),
      diagnosticLog: cfg?.diagnosticLog !== false,
      finalOnly: leg?.privateRoute ? leg.privateRoute.finalOnly === true : true,
      proactive: leg ? leg.proactive === true : (cfg?.proactive !== false),
      dream: leg ? leg.dream?.enabled === true : (cfg?.dream?.enabled !== false),
      privateRoute: leg?.privateRoute,
      weightsDir: cfg?.engine?.weightsDir,
      unknownAckTimeoutMs: cfg?.policy?.unknownAckTimeoutMinutes ? cfg.policy.unknownAckTimeoutMinutes * 60_000 : undefined,
      recallThreshold: sw.recallThreshold,
      expressionThreshold: sw.expressionThreshold,
    };
  };

  const activeRoute = (p = effectivePolicy()): { provider?: string; model?: string } | undefined => {
    if (p.privateRoute?.provider && p.privateRoute.model) {
      return { provider: p.privateRoute.provider, model: p.privateRoute.model };
    }
    return deps.homeRoute();
  };

  const isRouteAudited = (route: { provider?: string; model?: string } | undefined, p = effectivePolicy()): boolean => {
    if (!p.audited) return false;
    const key = cfcRouteKey(route?.provider, route?.model);
    if (!key) return false;
    if (p.auditedRoutes.includes(key)) return true;
    // Legacy single-route config (`privateRoute.audited: true`) authorizes ONLY its own explicit route.
    const legacyKey = p.privateRoute?.audited ? cfcRouteKey(p.privateRoute.provider, p.privateRoute.model) : undefined;
    if (legacyKey && legacyKey === key) return true;
    // If world.json predates auditedRoutes (bare boolean only), require explicit route confirmation once route is known.
    return false;
  };

  const envReadyFor = (env: CfcEnvSnapshot): boolean =>
    env.weightsReady !== undefined ? env.weightsReady : env.status === 'ready';

  const baseHost = createLockedDshPrivateHost(deps.llm, (provider, model) => {
    if (!hostActive()) return false;
    const p = effectivePolicy();
    if (p.privateRoute?.provider && p.privateRoute.model) {
      return provider === p.privateRoute.provider && model === p.privateRoute.model && isRouteAudited({ provider, model }, p);
    }
    const route = deps.homeRoute();
    return Boolean(route?.provider && route.model && provider === route.provider && model === route.model && isRouteAudited(route, p));
  }, { finalOnly: () => effectivePolicy().finalOnly });

  const disabledReason = '配置已禁用 VA-CfC，移除 cfc.experimental 的 false 设置后即可在控制台管理';
  const availability = (): { available: boolean; reason?: string } => {
    if (!experimental) return { available: false, reason: disabledReason };
    if (!deps.hasLifeStore) return { available: false, reason: 'CfC 需要已启用的生活线' };
    if (!baseHost) return { available: false, reason: '当前宿主不支持 CfC 私有输出边界' };
    return { available: true };
  };

  const legacyBypassEnv = () => isLegacyCustom() && !deps.legacyConfig?.scorer?.type;

  function hostActive(): boolean {
    const p = effectivePolicy();
    if (!p.experimental || !activeStarted) return false;
    const env = deps.installer.snapshot();
    const avail = availability();
    const route = activeRoute(p);
    const routeOk = isRouteAudited(route, p);
    const checkingRunning = Boolean(active && activeHasRole && env.status === 'checking');
    const envOk = envReadyFor(env) || legacyBypassEnv();
    return Boolean(active && baseHost && avail.available && !p.observeOnly && p.innerVoice && routeOk && (checkingRunning || envOk));
  }

  function reconcile(running = lifeRunning): void {
    lifeRunning = running;
    deps.faults.clear('cfc-private');
    deps.faults.clear('cfc-proactive');
    if (!experimental) {
      active?.stop();
      active = undefined;
      activeHasRole = false;
      activeStarted = false;
      activeSignature = '';
      clearSlotFault();
      deps.onStateChange?.();
      return;
    }
    const p = effectivePolicy();
    const env = deps.installer.snapshot();
    const avail = availability();
    const route = activeRoute(p);
    const routeOk = isRouteAudited(route, p);
    const legacy = isLegacyCustom();
    const bypassEnv = legacyBypassEnv();
    const envReady = envReadyFor(env);
    // Keep already-active WorldCfc alive while recheck runs; only stop if verification finishes non-ready.
    const checkingAlive = Boolean(active && activeStarted && env.status === 'checking');
    const canStart = lifeRunning && p.enabled && deps.hasLifeStore
      && (p.observeOnly || bypassEnv || checkingAlive || (envReady && (!p.innerVoice || (routeOk && avail.available))));
    if (!canStart) {
      active?.stop();
      active = undefined;
      activeHasRole = false;
      activeStarted = false;
      activeSignature = '';
      clearSlotFault();
      if (p.enabled && !avail.available && avail.reason) setSlotFault('start', avail.reason);
      else if (p.enabled && !p.observeOnly && p.innerVoice && !routeOk && route?.provider && route?.model) {
        setSlotFault('start', `模型路由已变更为 ${route.provider}/${route.model}，请在控制台重新勾选确认私有独白告知`);
      } else if (!bypassEnv && p.enabled && lifeRunning && !p.observeOnly && env.status !== 'checking' && env.status !== 'installing' && env.status !== 'uninstalling' && !envReady) {
        setSlotFault('start', env.error ? `VA-CfC 动力学权重未就绪：${env.error}` : 'VA-CfC 动力学权重未就绪');
      }
      deps.onStateChange?.();
      return;
    }
    const legacyHostOk = Boolean(!p.observeOnly && p.innerVoice && routeOk && avail.available && (envReady || bypassEnv));
    if (legacy && p.innerVoice && !legacyHostOk) {
      deps.faults.set('cfc-private', 'CfC 内心 OS 需要已审核的精确模型路由、就绪打分后端和支持的 DSH 版本。');
    }
    if (legacy && p.proactive && !(legacyHostOk && p.finalOnly)) {
      deps.faults.set('cfc-proactive', 'CfC 主动接话需要已审核的无工具模型出口。');
    }
    const weightsDir = p.weightsDir || env.weightsDir;
    const sleepWindow = deps.sleepWindow?.();
    if (checkingAlive && active && activeStarted) {
      active.setThresholds({ recall: p.recallThreshold, expression: p.expressionThreshold });
      if (sleepWindow) active.setSleepWindow(sleepWindow);
      deps.onStateChange?.();
      return;
    }
    // Observe-only can start before the installer's async check names the same SDK fallback.
    // Restarting it on confirmation would persist a spurious stoppedAt during a live turn.
    const engineFile = tryResolveCfcWeightFile('engine', weightsDir);
    const nextSignature = JSON.stringify([
      p.scorerType, p.engineType, p.calibration,
      engineFile ?? weightsDir ?? '',
      p.observeOnly, p.moodPrompt, p.diagnosticLog, p.finalOnly, p.proactive, p.dream,
      p.reasoning.proactive ?? '', p.unknownAckTimeoutMs,
    ]);
    if (active && activeStarted && activeSignature === nextSignature) {
      active.setThresholds({ recall: p.recallThreshold, expression: p.expressionThreshold });
      if (sleepWindow) active.setSleepWindow(sleepWindow);
      deps.onStateChange?.();
      return;
    }
    if (active) {
      active.stop();
      active = undefined;
      activeStarted = false;
    }
    clearSlotFault('start');
    const useScorer = !p.observeOnly && p.innerVoice && (!legacy || legacyHostOk);
    const inlineScorer = useScorer ? createInlineAffectScorer({ scale: p.calibration }) : undefined;
    const instance = createWorldCfc({
      worldId: deps.worldId, worldDir: deps.worldDir, weightsDir, timeZone: deps.timeZone,
      observeOnly: p.observeOnly, moodPrompt: p.moodPrompt, diagnosticLog: p.diagnosticLog,
      previewEnabled: deps.legacyConfig?.llm?.preview === true,
      inlineScorer, observeContextTurns: p.observeContextTurns,
      sleepWindow, unknownAckTimeoutMs: p.unknownAckTimeoutMs,
      thresholds: { recall: p.recallThreshold, expression: p.expressionThreshold },
      alarm: deps.alarm,
      proactive: p.proactive && (!legacy || legacyHostOk) ? deps.proactive : undefined,
      reflection: p.finalOnly && routeOk && inlineScorer ? deps.reflection : undefined,
      dreamIdle: p.dream ? deps.dreamIdle : undefined,
      clue: deps.clue, lastChannel: deps.lastChannel, proof: deps.proof,
      fault: op => setSlotFault(op, op === 'voiceArchive' ? '内心 OS 本地存档写入失败，请检查磁盘空间与目录权限。' : `CfC 心境时钟异常（${op}），不影响生活线。`),
      healthy: slot => clearSlotFault(slot),
    });
    const started = instance.start();
    if (!started) {
      instance.stop();
      active = undefined;
      activeHasRole = false;
      activeStarted = false;
      activeSignature = '';
      deps.onStateChange?.();
      return;
    }
    active = instance;
    activeHasRole = Boolean(inlineScorer);
    activeStarted = true;
    activeSignature = nextSignature;
    deps.onStateChange?.();
  }

  const unsub = deps.installer.subscribe(() => { reconcile(lifeRunning); });

  const cfc: WorldCfc = {
    start() { reconcile(true); return undefined; },
    stop() { reconcile(false); },
    partnerArrived: busy => active?.partnerArrived(busy) ?? false,
    event: (owner, event) => active?.event(owner, event) ?? false,
    moodNotice: kind => active?.moodNotice(kind),
    previewInput: async input => active?.previewInput(input),
    observeOutput: input => active?.observeOutput(input) ?? false,
    startTrigger: id => active?.startTrigger(id) ?? false,
    settleTrigger: (id, outcome) => active?.settleTrigger(id, outcome),
    cancelTrigger: id => active?.cancelTrigger(id),
    seedClue: (id, minutes) => active?.seedClue(id, minutes) ?? false,
    requestDream: () => active?.requestDream(),
    rollbackDream: () => active?.rollbackDream() ?? false,
    resetDream: () => active?.resetDream() ?? false,
    dreamStatus: () => active?.dreamStatus(),
    dreamTargets: () => active?.dreamTargets() ?? [],
    recordDreamFeedback: (id, val) => active?.recordDreamFeedback(id, val) ?? false,
    setThresholds: next => active?.setThresholds(next),
    setSleepWindow: win => active?.setSleepWindow(win),
    quarantinedCount: () => active?.quarantinedCount() ?? 0,
    clearQuarantined: id => active?.clearQuarantined(id) ?? 0,
    // A stopped world keeps its path in memory, but the console only shows a running one.
    trail: () => (active && activeStarted ? active.trail() : []),
    voice: (ts: string, kind: TrailKind) => (active && activeStarted ? active.voice(ts, kind) : undefined),
    snapshot: () => active?.snapshot() ?? { running: false },
  };

  return {
    cfc,
    host: baseHost as CfcPrivateHost | undefined,
    hostActive,
    toggle(input: { enabled: boolean; audited?: boolean; route?: string; routes?: readonly string[] }, running = lifeRunning): string | undefined {
      if (!experimental) return disabledReason;
      const current = deps.power.cfcSettings();
      const confirmedSet = new Set<string>();
      const hasExplicitRoutes = input.route !== undefined || input.routes !== undefined;
      if (typeof input.route === 'string' && input.route.trim()) confirmedSet.add(input.route.trim());
      for (const r of input.routes ?? []) {
        if (typeof r === 'string' && r.trim()) confirmedSet.add(r.trim());
      }
      if (!input.enabled) {
        // Turning VA-CfC off must NEVER transfer or add privacy consent to any route.
        if (input.audited === false) {
          if (confirmedSet.size) {
            for (const r of confirmedSet) deps.power.setCfcSettings({ enabled: false, audited: false, auditedRoute: r });
          } else {
            deps.power.setCfcSettings({ enabled: false, audited: false });
          }
        } else {
          deps.power.setCfcSettings({ enabled: false });
        }
        reconcile(running);
        return undefined;
      }
      const p = effectivePolicy();
      const env = deps.installer.snapshot();
      const avail = availability();
      if (!avail.available) return avail.reason;
      const targetRoute = deps.homeRoute() ?? activeRoute();
      const targetKey = cfcRouteKey(targetRoute?.provider, targetRoute?.model);
      if (!current.audited || (targetKey && !deps.power.isCfcRouteAudited(targetRoute?.provider, targetRoute?.model))) {
        if (input.audited !== true) return '请先勾选确认私有独白隐私告知';
        if (targetKey && hasExplicitRoutes && !confirmedSet.has(targetKey)) {
          return '模型路由已变更为 ' + targetKey + '，请刷新页面后重新勾选确认私有独白告知';
        }
        const oldRoute = deps.legacyConfig?.privateRoute;
        const previous = cfcRouteKey(oldRoute?.provider, oldRoute?.model);
        if (targetKey && !hasExplicitRoutes && previous && previous !== targetKey) {
          return '当前目标模型路由（' + targetKey + '）与旧配置路由（' + previous + '）不一致，请重新确认目标路由私有独白告知';
        }
      }
      if (!envReadyFor(env)) {
        return '请先完成 VA-CfC 动力学权重（无需 Python）下载';
      }
      deps.power.setCfcSettings({
        enabled: true,
        ...(input.audited === true ? { audited: true } : {}),
        ...(targetKey && input.audited === true ? { auditedRoute: targetKey } : {}),
      });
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
    setSleepWindow(win: [string, string]) {
      active?.setSleepWindow(win);
    },
    clearQuarantined(id?: string) {
      const cleared = active?.clearQuarantined(id) ?? 0;
      deps.onStateChange?.();
      return cleared;
    },
    reconcile,
    features() {
      const p = effectivePolicy();
      return { proactive: Boolean(active && activeStarted && p.proactive && hostActive()), dream: Boolean(active && activeStarted && p.dream) };
    },
    snapshot(running = lifeRunning): CfcSnapshotView {
      const sw = deps.power.cfcSettings();
      const p = effectivePolicy();
      const env = deps.installer.snapshot();
      const avail = availability();
      const route = p.enabled ? activeRoute(p) : (deps.homeRoute() ?? activeRoute(p));
      const routeAudited = isRouteAudited(route, p);
      const envReady = envReadyFor(env);
      const clockSnap = running && active && activeStarted ? active.snapshot() : undefined;
      const point = clockSnap && 'current' in clockSnap ? clockSnap.current : undefined;
      const healthEntries = Object.fromEntries(slotFaults.entries()) as Partial<Record<CfcFaultSlot, string>>;
      return {
        experimental,
        enabled: p.enabled,
        running: Boolean(running && active && activeStarted),
        audited: routeAudited,
        routeAudited,
        available: avail.available,
        envReady,
        ...(avail.reason ? { reason: avail.reason } : {}),
        recallThreshold: sw.recallThreshold,
        expressionThreshold: sw.expressionThreshold,
        ...(route?.provider || route?.model ? { route } : {}),
        backend: {
          scorer: p.scorerType,
          engine: p.engineType,
          weightsRevision: VA_CFC_WEIGHTS_REVISION,
          diagnosticLog: p.diagnosticLog,
          preview: deps.legacyConfig?.llm?.preview === true,
          calibration: p.calibration,
          reasoning: p.reasoning,
          ...(p.legacyVectorRemoved ? { legacyVectorRemoved: true as const } : {}),
        },
        ...(Object.keys(healthEntries).length ? { health: healthEntries } : {}),
        quarantined: active?.quarantinedCount() ?? 0,
        dream: (() => {
          const st = active?.dreamStatus();
          return {
            active: Boolean(active && activeStarted && p.dream),
            targets: active?.dreamTargets().length ?? 0,
            trainedNights: st?.trainedNights ?? 0,
            experienceCount: st?.experienceCount ?? 0,
            divergenceNorm: st?.divergenceNorm ?? 0,
            stageLabel: st?.stageLabel ?? '出厂基线',
            canRollback: st?.canRollback ?? false,
            canReset: st?.canReset ?? false,
            ...(st?.adapterDim ? { adapterDim: st.adapterDim } : {}),
            ...(st?.lastTrainedNight ? { lastTrainedNight: st.lastTrainedNight } : {}),
          };
        })(),
        ...(point ? {
          state: {
            moodLabel: moodLabelZh(point.mood_label),
            valence: point.valence,
            arousal: point.arousal,
            followupUrge: point.followup_urge,
            recallUrge: point.recall_urge,
            reflectionUrge: point.reflection_urge,
            expressionUrge: point.expression_urge,
            ...(typeof point.reply_expectation === 'number' ? { replyExpectation: point.reply_expectation } : {}),
            ts: point.ts,
          },
        } : {}),
        env,
      };
    },
    dispose() { unsub(); active?.stop(); active = undefined; activeStarted = false; clearSlotFault(); },
  };
}
