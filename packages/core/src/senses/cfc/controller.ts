import type { AffectPolicyConfig } from '../../cfc/backends.ts';
import { createInlineAffectScorer, type InlineScoringScale } from '../../cfc/inlineScorer.ts';
import { moodLabelZh } from '../../cfc/mood.ts';
import { createLockedDshPrivateHost, type CfcPrivateHost, type ReasoningPreset } from '../../cfc/privateOutput.ts';
import { createWorldCfc, type CfcFaultSlot, type WorldCfc } from '../../cfc/world.ts';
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
  dedicatedRoute?: { provider: string; model: string };
  backend?: {
    scorer: 'llm-inline' | 'local-qwen';
    engine: 'va-cfc-v4';
    llmMode: 'follow-home' | 'dedicated';
    calibration?: InlineScoringScale;
    reasoning?: { observe?: string; reflect?: string; proactive?: string };
  };
  health?: Partial<Record<CfcFaultSlot, string>>;
  quarantined?: number;
  dream?: { active: boolean; targets: number };
  state?: CfcLiveStateView;
  env: CfcEnvSnapshot;
}

export function resolveCfcBackend(cfg?: WorldConfig['cfc']) {
  const hasExplicitLocalQwen = Boolean(cfg?.embedding?.modelPath || cfg?.scorer?.localQwen?.modelPath);
  const scorerType: 'llm-inline' | 'local-qwen' = cfg?.scorer?.type ?? (hasExplicitLocalQwen ? 'local-qwen' : 'llm-inline');
  const engineType: 'va-cfc-v4' = cfg?.engine?.type ?? 'va-cfc-v4';
  const llmMode: 'follow-home' | 'dedicated' = cfg?.llm?.mode === 'dedicated' && cfg.llm.provider && cfg.llm.model ? 'dedicated' : 'follow-home';
  const dedicatedRoute = llmMode === 'dedicated' && cfg?.llm?.provider && cfg.llm.model
    ? { provider: cfg.llm.provider, model: cfg.llm.model } : undefined;
  const calibration: InlineScoringScale = cfg?.scorer?.calibration === 'numeric' ? 'numeric' : 'levels';
  const reasoning: { observe?: ReasoningPreset; reflect?: ReasoningPreset; proactive?: ReasoningPreset } = {
    observe: cfg?.llm?.reasoning?.observe ?? (scorerType === 'llm-inline' ? 'least' : undefined),
    reflect: cfg?.llm?.reasoning?.reflect ?? (scorerType === 'llm-inline' ? 'low' : undefined),
    proactive: cfg?.llm?.reasoning?.proactive ?? 'inherit',
  };
  const installerMode: 'full' | 'weights-only' = scorerType === 'local-qwen' ? 'full' : 'weights-only';
  return { scorerType, engineType, llmMode, dedicatedRoute, calibration, reasoning, installerMode };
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
    const rawPolicy = cfg?.policy;
    const policyEnabled = rawPolicy?.enabled !== undefined ? rawPolicy.enabled : experimental;
    const policy: AffectPolicyConfig | undefined = policyEnabled ? {
      enabled: true,
      ...(rawPolicy?.reflectionMinCooldownMinutes !== undefined ? { reflectionMinCooldownMinutes: rawPolicy.reflectionMinCooldownMinutes } : {}),
      ...(rawPolicy?.reflectionRecoveryMinutes !== undefined ? { reflectionRecoveryMinutes: rawPolicy.reflectionRecoveryMinutes } : {}),
      ...(rawPolicy?.unansweredDecay !== undefined ? { unansweredDecay: rawPolicy.unansweredDecay } : {}),
      ...(rawPolicy?.maxUnanswered !== undefined ? { maxUnanswered: rawPolicy.maxUnanswered } : {}),
    } : undefined;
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
      diagnosticLog: cfg?.diagnosticLog === true,
      finalOnly: leg?.privateRoute ? leg.privateRoute.finalOnly === true : true,
      proactive: leg ? leg.proactive === true : (cfg?.proactive !== false),
      proactiveChannel: cfg?.proactiveChannel ?? leg?.proactiveChannel ?? 'room',
      dream: leg ? leg.dream?.enabled === true : (cfg?.dream?.enabled !== false),
      privateRoute: leg?.privateRoute,
      legacyEmbedding: leg?.embedding ?? (cfg?.scorer?.localQwen?.modelPath ? {
        modelPath: cfg.scorer.localQwen.modelPath,
        ...(cfg.scorer.localQwen.pythonPath ? { pythonPath: cfg.scorer.localQwen.pythonPath } : {}),
      } : undefined),
      localQwen: cfg?.scorer?.localQwen,
      weightsDir: cfg?.engine?.weightsDir,
      policy,
      unknownAckTimeoutMs: rawPolicy?.unknownAckTimeoutMinutes ? rawPolicy.unknownAckTimeoutMinutes * 60_000 : undefined,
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

  const isAllRoutesAudited = (route: { provider?: string; model?: string } | undefined, p = effectivePolicy()): boolean => {
    if (!isRouteAudited(route, p)) return false;
    if (p.dedicatedRoute && !isRouteAudited(p.dedicatedRoute, p)) return false;
    return true;
  };

  const envReadyFor = (p: ReturnType<typeof effectivePolicy>, env: CfcEnvSnapshot): boolean => {
    if (p.scorerType === 'local-qwen') {
      if (env.fullReady !== undefined) return env.fullReady;
      return env.status === 'ready' && env.mode !== 'weights-only';
    }
    if (env.weightsReady !== undefined) return env.weightsReady;
    return env.status === 'ready';
  };

  const baseHost = createLockedDshPrivateHost(deps.llm, (provider, model) => {
    if (!hostActive()) return false;
    const p = effectivePolicy();
    if (p.dedicatedRoute && provider === p.dedicatedRoute.provider && model === p.dedicatedRoute.model) {
      return isRouteAudited(p.dedicatedRoute, p);
    }
    if (p.privateRoute?.provider && p.privateRoute.model) {
      return provider === p.privateRoute.provider && model === p.privateRoute.model && isRouteAudited({ provider, model }, p);
    }
    const route = deps.homeRoute();
    return Boolean(route?.provider && route.model && provider === route.provider && model === route.model && isRouteAudited(route, p));
  }, { finalOnly: () => effectivePolicy().finalOnly });

  const availability = (): { available: boolean; reason?: string } => {
    if (!experimental) return { available: false, reason: 'VA-CfC 属于实验性功能，仅可在配置文件中显式设置 cfc.experimental: true 启用' };
    if (!deps.hasLifeStore) return { available: false, reason: 'CfC 需要已启用的生活线' };
    if (!baseHost) return { available: false, reason: '当前宿主不支持 CfC 私有输出边界' };
    return { available: true };
  };

  const legacyBypassEnv = (p: ReturnType<typeof effectivePolicy>): boolean =>
    isLegacyCustom() && !deps.legacyConfig?.scorer?.type;

  function resolvedRole(p: ReturnType<typeof effectivePolicy>, env: CfcEnvSnapshot) {
    if (envReadyFor(p, env) && env.modelPath) {
      return {
        modelPath: env.modelPath,
        pythonPath: env.pythonPath,
        ...(p.localQwen?.device ? { device: p.localQwen.device } : {}),
        ...(p.localQwen?.cpuDtype ? { cpuDtype: p.localQwen.cpuDtype } : {}),
        ...(p.localQwen?.maxTokens ? { maxTokens: p.localQwen.maxTokens } : {}),
        ...(p.localQwen?.idleTimeoutMinutes ? { idleTimeoutMinutes: p.localQwen.idleTimeoutMinutes } : {}),
      };
    }
    if ((legacyBypassEnv(p) || envReadyFor(p, env)) && p.legacyEmbedding?.modelPath) {
      return {
        ...p.legacyEmbedding,
        ...(p.localQwen?.device ? { device: p.localQwen.device } : {}),
        ...(p.localQwen?.cpuDtype ? { cpuDtype: p.localQwen.cpuDtype } : {}),
        ...(p.localQwen?.maxTokens ? { maxTokens: p.localQwen.maxTokens } : {}),
        ...(p.localQwen?.idleTimeoutMinutes ? { idleTimeoutMinutes: p.localQwen.idleTimeoutMinutes } : {}),
      };
    }
    return undefined;
  }

  function hostActive(): boolean {
    const p = effectivePolicy();
    if (!p.experimental || !activeStarted) return false;
    const env = deps.installer.snapshot();
    const avail = availability();
    const route = activeRoute(p);
    const routeOk = isAllRoutesAudited(route, p);
    const checkingRunning = Boolean(active && activeHasRole && env.status === 'checking');
    const envOk = envReadyFor(p, env) || legacyBypassEnv(p);
    const scorerReady = p.scorerType === 'llm-inline' ? envReadyFor(p, env) : Boolean(envOk && resolvedRole(p, env));
    return Boolean(active && baseHost && avail.available && !p.observeOnly && p.innerVoice && routeOk && (checkingRunning || scorerReady));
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
    const role = p.scorerType === 'local-qwen' ? resolvedRole(p, env) : undefined;
    const route = activeRoute(p);
    const routeOk = isAllRoutesAudited(route, p);
    const legacy = isLegacyCustom();
    const bypassEnv = legacyBypassEnv(p);
    const envReady = envReadyFor(p, env);
    // Keep already-active WorldCfc alive while recheck runs; only stop if verification finishes non-ready.
    const checkingAlive = Boolean(active && activeStarted && env.status === 'checking');
    const scorerAvailable = p.scorerType === 'llm-inline' ? envReady : Boolean((envReady || bypassEnv) && role);
    const canStart = lifeRunning && p.enabled && deps.hasLifeStore
      && (p.observeOnly || bypassEnv || checkingAlive || (envReady && (!p.innerVoice || (routeOk && avail.available && scorerAvailable))));
    if (!canStart) {
      active?.stop();
      active = undefined;
      activeHasRole = false;
      activeStarted = false;
      activeSignature = '';
      clearSlotFault();
      if (p.enabled && !avail.available && avail.reason) setSlotFault('start', avail.reason);
      else if (p.enabled && !p.observeOnly && p.innerVoice && !routeOk && route?.provider && route?.model) {
        const extra = p.dedicatedRoute ? ` / 专用路由 ${p.dedicatedRoute.provider}/${p.dedicatedRoute.model}` : '';
        setSlotFault('start', `模型路由已变更为 ${route.provider}/${route.model}${extra}，请在控制台重新勾选确认私有独白告知`);
      } else if (!bypassEnv && p.enabled && lifeRunning && !p.observeOnly && env.status !== 'checking' && env.status !== 'installing' && env.status !== 'uninstalling' && !envReady) {
        const label = p.scorerType === 'llm-inline' ? 'VA-CfC 动力学权重' : 'VA-CfC 本地环境';
        setSlotFault('start', env.error ? `${label}未就绪：${env.error}` : `${label}未就绪`);
      }
      deps.onStateChange?.();
      return;
    }
    const legacyHostOk = Boolean(!p.observeOnly && p.innerVoice && routeOk && avail.available && scorerAvailable);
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
    const routeKey = cfcRouteKey(route?.provider, route?.model);
    const routeCalKey = p.scorerType === 'llm-inline' && routeKey && deps.legacyConfig?.scorer?.calibrationByRoute?.[routeKey]
      ? routeKey : '';
    const sigWeightsDir = p.weightsDir ?? (bypassEnv ? '' : (env.weightsDir ?? ''));
    const sigPythonPath = p.scorerType === 'llm-inline' ? '' : (bypassEnv ? (p.legacyEmbedding?.pythonPath ?? '') : (role?.pythonPath ?? ''));
    const sigModelPath = p.scorerType === 'llm-inline' ? '' : (role?.modelPath ?? '');
    const nextSignature = JSON.stringify([
      p.scorerType, p.engineType, p.calibration, routeCalKey,
      sigWeightsDir, sigModelPath, sigPythonPath,
      p.observeOnly, p.moodPrompt, p.diagnosticLog, p.finalOnly, p.proactive, p.dream,
      p.reasoning.proactive ?? '',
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
    const startRole = useScorer && p.scorerType === 'local-qwen' ? role : undefined;
    const inlineScorer = useScorer && p.scorerType === 'llm-inline'
      ? createInlineAffectScorer({
          scale: p.calibration,
          routeKey,
          calibration: deps.legacyConfig?.scorer?.calibrationParams,
          calibrationByRoute: deps.legacyConfig?.scorer?.calibrationByRoute,
        })
      : undefined;
    const instance = createWorldCfc({
      worldId: deps.worldId, worldDir: deps.worldDir, weightsDir, timeZone: deps.timeZone,
      observeOnly: p.observeOnly, moodPrompt: p.moodPrompt, diagnosticLog: p.diagnosticLog,
      inlineScorer, observeContextTurns: p.observeContextTurns,
      proactiveReasoningPreset: p.reasoning.proactive,
      sleepWindow, policy: p.policy, unknownAckTimeoutMs: p.unknownAckTimeoutMs,
      thresholds: { recall: p.recallThreshold, expression: p.expressionThreshold },
      alarm: deps.alarm,
      role: startRole,
      proactive: p.proactive && p.finalOnly && (!legacy || legacyHostOk) ? deps.proactive : undefined,
      reflection: p.finalOnly && routeOk && (startRole || inlineScorer) ? deps.reflection : undefined,
      dreamIdle: p.dream ? deps.dreamIdle : undefined,
      clue: deps.clue, proof: deps.proof,
      fault: op => setSlotFault(op, `CfC 心境时钟异常（${op}），不影响生活线。`),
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
    activeHasRole = Boolean(startRole || inlineScorer);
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
    setSleepWindow: win => active?.setSleepWindow(win),
    quarantinedCount: () => active?.quarantinedCount() ?? 0,
    clearQuarantined: id => active?.clearQuarantined(id) ?? 0,
    roleContract: () => active?.roleContract?.(),
    proactiveReasoningPreset: () => active?.proactiveReasoningPreset?.(),
    snapshot: () => active?.snapshot() ?? { running: false },
  };

  return {
    cfc,
    host: baseHost as CfcPrivateHost | undefined,
    hostActive,
    toggle(input: { enabled: boolean; audited?: boolean; route?: string; routes?: readonly string[] }, running = lifeRunning): string | undefined {
      if (!experimental) return 'VA-CfC 属于实验性功能，请先在配置文件中设置 cfc.experimental: true';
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
      // Console enable switches into console-managed mode (binding homeRoute + optional dedicatedRoute).
      const targetRoute = deps.homeRoute() ?? activeRoute();
      const targetKey = cfcRouteKey(targetRoute?.provider, targetRoute?.model);
      const dedicatedKey = p.dedicatedRoute ? cfcRouteKey(p.dedicatedRoute.provider, p.dedicatedRoute.model) : undefined;
      const requiredKeys: string[] = [];
      if (targetKey) requiredKeys.push(targetKey);
      if (dedicatedKey && !requiredKeys.includes(dedicatedKey)) requiredKeys.push(dedicatedKey);
      const missingKeys: string[] = [];
      if (targetKey && !(current.audited && deps.power.isCfcRouteAudited(targetRoute?.provider, targetRoute?.model))) {
        missingKeys.push(targetKey);
      }
      if (dedicatedKey && p.dedicatedRoute && !(current.audited && deps.power.isCfcRouteAudited(p.dedicatedRoute.provider, p.dedicatedRoute.model))) {
        if (!missingKeys.includes(dedicatedKey)) missingKeys.push(dedicatedKey);
      }
      const needsConsent = requiredKeys.length > 0 ? missingKeys.length > 0 : !current.audited;
      if (needsConsent) {
        if (input.audited !== true) return '请先勾选确认私有独白隐私告知';
        if (missingKeys.length > 0) {
          if (hasExplicitRoutes) {
            const unconfirmed = requiredKeys.find(k => !confirmedSet.has(k));
            if (unconfirmed) {
              return `模型路由已变更为 ${unconfirmed}，请刷新页面后重新勾选确认私有独白告知`;
            }
          } else {
            if (dedicatedKey && missingKeys.includes(dedicatedKey)) {
              return `存在尚未确认的专用路由（${dedicatedKey}），请显式确认包含专用路由的目标路由集合`;
            }
            const legacyPrivateKey = cfcRouteKey(deps.legacyConfig?.privateRoute?.provider, deps.legacyConfig?.privateRoute?.model);
            const prevActiveKey = legacyPrivateKey ?? cfcRouteKey(activeRoute()?.provider, activeRoute()?.model);
            if (targetKey && prevActiveKey && prevActiveKey !== targetKey) {
              return `当前目标模型路由（${targetKey}）与旧配置路由（${prevActiveKey}）不一致，请重新确认目标路由私有独白告知`;
            }
          }
        }
      }
      if (!envReadyFor(p, env)) {
        return p.scorerType === 'llm-inline'
          ? '请先完成 VA-CfC 本地环境（动力学权重，约 513 KB，无需 Python）安装'
          : '请先完成 VA-CfC 本地环境安装';
      }
      deps.power.setCfcSettings({
        enabled: true,
        ...(input.audited === true ? { audited: true } : {}),
        ...(targetKey && input.audited === true ? { auditedRoute: targetKey } : {}),
      });
      if (dedicatedKey && input.audited === true) {
        deps.power.setCfcSettings({ audited: true, auditedRoute: dedicatedKey });
      }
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
    proactiveChannel: () => effectivePolicy().proactiveChannel,
    features() {
      const p = effectivePolicy();
      return { proactive: Boolean(active && activeStarted && p.proactive && p.finalOnly && hostActive()), dream: Boolean(active && activeStarted && p.dream) };
    },
    snapshot(running = lifeRunning): CfcSnapshotView {
      const sw = deps.power.cfcSettings();
      const p = effectivePolicy();
      const env = deps.installer.snapshot();
      const avail = availability();
      const route = p.enabled ? activeRoute(p) : (deps.homeRoute() ?? activeRoute(p));
      const routeAudited = isAllRoutesAudited(route, p);
      const envReady = envReadyFor(p, env);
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
        ...(p.dedicatedRoute ? { dedicatedRoute: p.dedicatedRoute } : {}),
        backend: {
          scorer: p.scorerType,
          engine: p.engineType,
          llmMode: p.llmMode,
          calibration: p.calibration,
          reasoning: p.reasoning,
        },
        ...(Object.keys(healthEntries).length ? { health: healthEntries } : {}),
        quarantined: active?.quarantinedCount() ?? 0,
        dream: { active: Boolean(active && activeStarted && p.dream), targets: active?.dreamTargets().length ?? 0 },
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
    dispose() { unsub(); active?.stop(); active = undefined; activeStarted = false; clearSlotFault(); },
  };
}
