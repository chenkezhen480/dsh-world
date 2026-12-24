// src/ecosystem/computer/cua.ts
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Message } from '@deepseek-ai/dsh-llm';
import { SessionSeq, type Session } from '@deepseek-ai/dsh-session';
import { isPtcModeReminder } from '../../compaction.ts';
import { errorText } from 'dsh-world-core/internal/faults';
import { isTimeContextSource } from 'dsh-world-core/internal/timeContext';

/** Prompt section registered by DSH's official Computer Use provider (`@deepseek-ai/dsh-cua`). */
export const CUA_PROMPT_SECTION = 'computer-use:dsh-cua';
/** Tool names exposed by DSH's official Computer Use provider (standalone program mode and raw mode). */
export const CUA_TOOL_NAMES: ReadonlySet<string> = new Set(['cua_run_code', 'cua']);
/** Approval question IDs asked through `ctx.userQuestions` by `@deepseek-ai/dsh-cua` (0.2.2 and 0.3.x). */
export const CUA_APPROVAL_IDS: ReadonlySet<string> = new Set(['cua-app-access', 'cua-system-input', 'cua-mouse-control']);

/**
 * Live state of DSH's built-in Computer Use (`ui-cua` + platform provider):
 * - `absent`: host has no official CUA services (e.g. DSH 0.2.x without cua or 0.3.0-rc.1)
 * - `off`: host supports official CUA, but it is switched off (or has no provider on this OS)
 * - `starting`: `cuaEnabled` is on and the platform provider is still preparing its native helper
 * - `ready`: official `dsh-cua` provider is registered and ready to serve tool calls
 */
export type OfficialCuaState = 'absent' | 'off' | 'starting' | 'ready';

/** The exact official CUA tool exposed to a given Agent (`cua_run_code` in standalone program mode, `cua` in raw mode). */
export type OfficialCuaToolName = 'cua_run_code' | 'cua';

/** One audited official CUA operation for the console's recent list (never carries typed text). */
export interface OfficialCuaAction {
  at: string;
  action: string;
  app?: string;
  ok: boolean;
}

/** Optional runtime shapes read from DSH without hard-importing optional CUA packages. */
interface HostComputerUse { providerName?: string }
interface HostCuaPrograms { release?(agent: Agent): Promise<void>; releaseInputs?(agent: Agent): Promise<void> }
interface CuaOperationSubmitPayload {
  sessionId?: string;
  method?: string;
  target?: { appId?: string; appName?: string; windowId?: string };
}
interface UserQuestionOption { label: string }
interface UserQuestionItem {
  id: string;
  question?: string;
  options?: readonly UserQuestionOption[];
  intent?: { kind?: string; subject?: { name?: string } };
}
interface UserQuestionRequestPayload {
  agent?: Agent;
  questions?: readonly UserQuestionItem[];
}

const RECENT_LIMIT = 20;
const OFFICIAL_CUA_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(['win32', 'darwin']);
const INJECTED_TURN_NOISE: ReadonlySet<string> = new Set([
  'time-context', 'dsh-world-history', 'dsh-world-history-delta', 'dsh-world-mood', 'dsh-world-elsewhere', 'dsh-world-look-back',
  'dsh-world-auto-recall', 'dsh-world-turn-prompt', 'dsh-world-alarm-state',
  'cua-activity', 'cua-held-inputs', 'cua-inputs-released',
]);

/**
 * Narrowly identifies the English `<system-reminder>` emitted by `PtcToolRegistry` for `cua_run_code`
 * on resumed sessions. Preserves all `ptc-mode` messages carrying images, tool spill output, or generic
 * `run_code` environment notices.
 */
export const isCuaPtcModeReminder = isPtcModeReminder;

/**
 * Inspects which official CUA tool (if any) is actually registered on this specific Agent.
 * Distinguishes global provider readiness from per-Agent tool availability (e.g. preset-gated raw `cua` vs `cua_run_code`).
 */
export function officialCuaToolFor(agent: Agent | undefined): OfficialCuaToolName | undefined {
  const tools = (agent?.ctx as { tools?: { get?(name: string, scope?: unknown): unknown } } | undefined)?.tools;
  if (!tools?.get) return undefined;
  try {
    if (tools.get('cua_run_code', agent)) return 'cua_run_code';
    if (tools.get('cua', agent)) return 'cua';
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Creates a `UserQuestionError`-shaped error with `NO_PROVIDER`.
 * Both DSH 0.2.2 and 0.3.0-rc.2 rethrow `NO_PROVIDER` without writing a session-scoped or persistent
 * application/system-input denial (unlike `ASK_CANCELLED`, which 0.2.2 persisted as a session denial),
 * so the partner can still approve normally on the next interactive turn.
 */
export function unattendedApprovalError(message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.name = 'UserQuestionError';
  error.code = 'NO_PROVIDER';
  return error;
}

/**
 * Whether the session's current open turn includes an admitted direct interactive message from the partner
 * (`source.kind === 'user'`). Pure alarm wakes, reviews, inbox alerts and remote channel messages have none,
 * so blocking indefinitely on a desktop approval dialog would deadlock her home session.
 */
export function isInteractiveTurn(session: Session): boolean {
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(SessionSeq(seq));
    if (!event) continue;
    if (event.type === 'turn/start' || event.type === 'turn/end') return false;
    if (event.type !== 'user/message') continue;
    const { source } = event.data;
    if (source.kind === 'user') return true;
    if (INJECTED_TURN_NOISE.has(source.kind) || isTimeContextSource(source) || isCuaPtcModeReminder(event.data)) continue;
  }
  return false;
}

/**
 * Whether the current open turn contains an inbound message originating from an external channel
 * (QQ, WeChat, Balcony, etc.) carrying a structured `identity`.
 */
export function isExternalChannelTurn(session: Session): boolean {
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(SessionSeq(seq));
    if (!event) continue;
    if (event.type === 'turn/start' || event.type === 'turn/end') return false;
    if (event.type !== 'user/message') continue;
    const { source } = event.data;
    if (source.kind === 'user' && 'identity' in source && source.identity != null) return true;
  }
  return false;
}

/**
 * Decides whether a world session may invoke DSH's official CUA tool (`cua_run_code` / `cua`).
 * Ordinary local non-home DSH sessions are left alone so official Computer Use keeps working (#204);
 * external channel sessions remain blocked so remote chats cannot drive the partner's desktop.
 */
export function cuaToolRefusal(input: {
  name: string;
  isHome: boolean;
  externalChannel?: boolean;
  desktopEnabled: boolean;
  officialState: OfficialCuaState;
  foregroundActive: boolean;
}): string | undefined {
  if (!CUA_TOOL_NAMES.has(input.name)) return undefined;
  if (!input.isHome) {
    return input.externalChannel
      ? '电脑控制不对外来渠道会话开放，这里不能操作伙伴的电脑。'
      : undefined;
  }
  if (!input.desktopEnabled) return '世界控制台里的「我用电脑」开关目前是关着的，不能操作伙伴的电脑；请伙伴在世界控制台开启后再用。';
  if (input.foregroundActive) return '当前正在使用内置「前台模式」接管屏幕，请用 desktop 工具操作；想切回 DSH 官方电脑控制，请先在世界控制台退出前台模式。';
  if (input.officialState === 'starting') return 'DSH 官方「电脑使用」正在启动准备中，请稍后再试。';
  if (input.officialState !== 'ready') return 'DSH 官方「电脑使用」当前未开启；请改用 desktop 工具（或请伙伴在 DSH 设置中开启「电脑使用」）。';
  return undefined;
}

/**
 * Observes DSH's official Computer Use lifecycle (`cuaEnabled`, `cuaInputPreference`, `computerUse`, `cuaAccess`, `cuaPrograms`),
 * audits home-session operations for the world console, releases active CUA programs on halt/switch,
 * and prevents unattended background turns from deadlocking on interactive approval prompts.
 */
export function createOfficialCua(deps: {
  ctx: Context;
  isHome(sessionId: string): boolean;
  inWorld(session: Session): boolean;
  /** Whether this world is currently running; when false, unattended-approval interception stays inactive. */
  worldActive?(): boolean;
  platform?: NodeJS.Platform;
  isInteractive?(agent: Agent): boolean;
  onChange?(next: OfficialCuaState, previous: OfficialCuaState): void;
  onActivity?(): void;
  onBlockedApproval?(info: { agentId: string; kind: 'app' | 'system-input'; appName?: string }): void;
}) {
  const { ctx } = deps;
  const platform = deps.platform ?? process.platform;
  const interactive = deps.isInteractive ?? ((agent: Agent) => isInteractiveTurn(agent.session));
  const activeWorld = deps.worldActive ?? (() => true);
  const recentActions: OfficialCuaAction[] = [];
  const disposers: (() => void)[] = [];
  let started = false;
  let stopped = false;
  let cuaEnabledInjected = false;

  const getService = <T>(name: string): T | undefined => (ctx as unknown as { get(key: string): T | undefined }).get(name);
  const hasProvider = (): boolean => {
    const cu = getService<HostComputerUse>('computerUse');
    if (cu?.providerName !== 'dsh-cua') return false;
    return getService('cuaAccess') !== undefined || getService('cuaPrograms') !== undefined;
  };
  const hostAware = (): boolean =>
    cuaEnabledInjected
    || getService('cuaEnabled') !== undefined
    || getService('cuaInputPreference') !== undefined
    || getService('computerUse') !== undefined
    || getService('cuaAccess') !== undefined
    || getService('cuaPrograms') !== undefined;

  function computeState(): OfficialCuaState {
    if (hasProvider()) return 'ready';
    // `ui-cua` registers `ctx.reflect.provide('cuaEnabled', true, () => config.enabled.get())`.
    // In Cordis, `ctx.get('cuaEnabled')` ignores the availability predicate, whereas `ctx.inject(['cuaEnabled'])`
    // honors it accurately on every toggle.
    if (cuaEnabledInjected) {
      // Only platforms with an official DSH native CUA provider transition through `starting`;
      // other OSes (e.g. Linux without a native provider) stay `off` so built-in fallback works cleanly.
      return OFFICIAL_CUA_PLATFORMS.has(platform) ? 'starting' : 'off';
    }
    return hostAware() ? 'off' : 'absent';
  }

  let currentState: OfficialCuaState = computeState();

  function syncState(): void {
    if (stopped) return;
    const next = computeState();
    if (next === currentState) return;
    const previous = currentState;
    currentState = next;
    deps.onChange?.(next, previous);
  }

  function watchService(serviceName: string): void {
    const fiber = (ctx as unknown as { inject(deps: string[], callback: (scope: Context) => void): { dispose(): void } }).inject([serviceName], scope => {
      if (serviceName === 'cuaEnabled') cuaEnabledInjected = true;
      syncState();
      scope.effect(() => () => {
        if (serviceName === 'cuaEnabled') cuaEnabledInjected = false;
        // Defer one microtask so the withdrawing service has cleared before recomputing state.
        queueMicrotask(syncState);
      }, `dsh-world.cua.${serviceName}`);
    });
    disposers.push(() => fiber.dispose());
  }

  function start(): void {
    if (started || stopped) return;
    started = true;
    for (const service of ['cuaEnabled', 'cuaInputPreference', 'computerUse', 'cuaAccess', 'cuaPrograms']) watchService(service);
    // Audit official CUA operations in the home session only; text payloads are never recorded.
    const onUntyped = (ctx as unknown as {
      on(event: string, listener: (...args: unknown[]) => unknown, options?: { prepend?: boolean }): () => void;
    }).on.bind(ctx);
    disposers.push(onUntyped('cua/operation-submit', raw => {
      if (stopped || !activeWorld() || !raw || typeof raw !== 'object') return;
      const payload = raw as CuaOperationSubmitPayload;
      if (typeof payload.sessionId !== 'string' || typeof payload.method !== 'string') return;
      if (!deps.isHome(payload.sessionId)) return;
      const app = payload.target?.appName?.trim();
      recentActions.unshift({ at: new Date().toISOString(), action: payload.method, ...(app ? { app } : {}), ok: true });
      if (recentActions.length > RECENT_LIMIT) recentActions.length = RECENT_LIMIT;
      deps.onActivity?.();
    }));
    // Prevent unattended background turns (alarms, inbox alerts, remote chat) from blocking forever on a desktop approval card.
    disposers.push(onUntyped('user-questions/request', async (raw, next) => {
      const proceed = next as () => Promise<unknown>;
      if (stopped || !activeWorld() || !raw || typeof raw !== 'object') return proceed();
      const request = raw as UserQuestionRequestPayload;
      const agent = request.agent;
      if (!agent || !deps.inWorld(agent.session)) return proceed();
      const questions = request.questions;
      if (!Array.isArray(questions) || questions.length !== 1) return proceed();
      const question = questions[0];
      if (!question || !CUA_APPROVAL_IDS.has(question.id)) return proceed();
      if (interactive(agent)) return proceed();
      const kind = question.id === 'cua-app-access' ? 'app' : 'system-input';
      const appName = question.intent?.subject?.name;
      deps.onBlockedApproval?.({ agentId: agent.id, kind, ...(appName ? { appName } : {}) });
      const detail = kind === 'app'
        ? `当前处于无人值守回合（闹钟或外部消息），无法弹出「${appName ?? '应用'}」的桌面访问授权弹窗。请等伙伴在 DSH 界面内交互时再请求授权，或在 DSH 设置中提前将该应用设为始终允许。`
        : '当前处于无人值守回合（闹钟或外部消息），无法弹出系统键鼠输入授权弹窗。请改用后台窗口操作，或等伙伴回到 DSH 界面后再试。';
      throw unattendedApprovalError(detail);
    }, { prepend: true }));
    syncState();
  }

  /** Releases active CUA program runtime and held inputs; returns a failure description when cleanup fails. */
  async function release(agent: Agent | undefined): Promise<string | undefined> {
    if (!agent) return undefined;
    const programs = getService<HostCuaPrograms>('cuaPrograms');
    if (!programs?.release) return undefined;
    try {
      await programs.release(agent);
      return undefined;
    } catch (error) {
      const message = `官方电脑控制停止清理失败：${errorText(error)}`;
      ctx.logger.warn(`dsh-world: ${message}`);
      return message;
    }
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose(); } catch { /* scope already disposed */ }
    }
  }

  return {
    start,
    stop,
    /** Refresh state immediately (detects internal providerName mutations on an already-mounted computerUse service). */
    refresh(): OfficialCuaState { syncState(); return currentState; },
    state(): OfficialCuaState { syncState(); return currentState; },
    ready(): boolean { syncState(); return currentState === 'ready'; },
    recent: (): readonly OfficialCuaAction[] => recentActions,
    clearRecent(): void { recentActions.length = 0; },
    release,
  };
}

export type OfficialCuaBridge = ReturnType<typeof createOfficialCua>;
