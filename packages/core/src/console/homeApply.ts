import { abortable } from '../abortable.ts';
import { symbols, type Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-llm';
import { ManualCompactionError, type CompactionEngine } from '@deepseek-ai/dsh-compaction';
import type { Session } from '@deepseek-ai/dsh-session';
import { errorText } from '../faults.ts';

export type HomeAction = 'apply' | 'compact';

export interface HomeApplyState {
  status: 'idle' | 'waiting' | 'compacting' | 'done' | 'failed' | 'cancelled';
  action?: HomeAction;
  sessionId?: string;
  message?: string;
}
type Compaction = Pick<CompactionEngine, 'compactNow'>;
interface AutomaticTarget { agent: Agent; engine: Compaction }
interface HomeApplyDeps {
  ctx: Context;
  home(): Promise<Agent>;
  isHome(agent: Agent): boolean;
  /** The engine her home actually compacts with; on the Web host it sits inside the session's preset, not on the host. */
  compaction(agent: Agent): Compaction | undefined;
  refresh(session: Session): void;
  changed(): void;
  /** The console health entry for a failed request; undefined clears it. */
  fault(action: HomeAction, message: string | undefined): void;
}
/** The Web host's preset registry; `serviceFor` reads a service from a session's isolated preset group (0.2.1-rc.2 on). */
interface AgentPresets { serviceFor?(agent: Agent, name: string): unknown }
/**
 * DSH's Web host composes compaction inside each session's preset, an isolated realm the host plane cannot see; the
 * host-plane service is what the TUI, or a profile that inserts one at the top level, provides.
 */
export function compactionFor(ctx: Pick<Context, 'get'>, agent: Agent): Pick<CompactionEngine, 'compactNow'> | undefined {
  const preset = (ctx.get('agentPresets') as AgentPresets | undefined)?.serviceFor?.(agent, 'compaction') as CompactionEngine | undefined;
  return preset ?? ctx.get('compaction') as CompactionEngine | undefined;
}
/** Cordis may wrap the same service in a fresh tracing proxy on every lookup. */
function engineIdentity(engine: Compaction | undefined): unknown {
  return engine && (Reflect.get(engine, symbols.original) ?? engine);
}
const unavailable = '未加载压缩服务：家会话所用的预设里和宿主上都没有压缩插件';
/** The manual compaction error says only which stage failed; what actually went wrong is in its cause. */
function failureText(error: unknown): string {
  const parts: string[] = [];
  for (let current = error; current !== undefined && parts.length < 4; current = current instanceof Error ? current.cause : undefined) parts.push(errorText(current));
  return parts.join('：');
}
/** One explicit request, held behind existing turns and cancelled with the life line. */
export function createHomeApply(deps: HomeApplyDeps) {
  let state: HomeApplyState = { status: 'idle' };
  let controller: AbortController | undefined;
  let pending: Promise<void> | undefined;
  const stopped = new Error('世界已停止');
  const homeChanged = new Error('家会话已变化，请重新提交');
  const staleAutomaticTarget = new Error('夜间压缩目标已变化');
  function update(next: HomeApplyState & { action: HomeAction }): void {
    state = next; deps.changed();
    // The state only lives in memory, and the nightly request after the review has no one watching it.
    if (next.status === 'failed') { deps.ctx.logger.warn(`dsh-world: ${next.message ?? ''}`); deps.fault(next.action, next.message); }
    else if (next.status === 'done') { deps.ctx.logger.info(`dsh-world: ${next.message ?? ''}`); deps.fault(next.action, undefined); }
  }
  async function run(action: HomeAction, operation: AbortController, target?: AutomaticTarget): Promise<void> {
    const { signal } = operation;
    const agent = target?.agent ?? await abortable(deps.home(), signal);
    const engine = target?.engine ?? (action === 'compact' ? deps.compaction(agent) : undefined);
    if (action === 'compact' && !engine) throw new Error(unavailable);
    const check = (checkEngine = false) => {
      signal.throwIfAborted();
      if (!deps.isHome(agent)) operation.abort(target ? staleAutomaticTarget : homeChanged);
      else if (target && checkEngine && engineIdentity(deps.compaction(agent)) !== engineIdentity(target.engine)) operation.abort(staleAutomaticTarget);
      signal.throwIfAborted();
    };
    for (;;) {
      if (target) check();
      await abortable(agent.whenIdle(), signal);
      check(true);
      let entered = false;
      function maintain<T>(task: (agentSignal: AbortSignal) => Promise<T>): Promise<T> {
        try {
          return agent.runMaintenance(async agentSignal => {
            entered = true;
            check(true);
            agentSignal.throwIfAborted();
            return task(agentSignal);
          });
        } catch (error) {
          throw new ManualCompactionError('busy', '家会话正在执行其他任务', { cause: error });
        }
      }
      try {
        if (!engine) {
          await maintain(async () => deps.refresh(agent.session));
          update({ action, status: 'done', sessionId: agent.id, message: '已应用保存的设置，下轮生效。' });
          return;
        }
        const result = await engine.compactNow({ session: agent.session, options: agent.options,
          runMaintenance: task => maintain(async agentSignal => {
            update({ action, status: 'compacting', sessionId: agent.id });
            const dispose = deps.ctx.on('llm/stream', async function* (request, next) {
              if (request.purpose !== 'compaction' || request.sessionId !== agent.id) { yield* next(); return; }
              check();
              for await (const chunk of next()) { check(); yield chunk; }
              // Both stock and tool-free compactNow check this signal before committing their summary.
              check();
            });
            try {
              const result = await task(agentSignal);
              check(); agentSignal.throwIfAborted();
              return result;
            } finally { dispose(); }
          }),
        }, signal);
        update({ action, status: 'done', sessionId: agent.id, message: result ? '家会话已压缩。' : '家会话暂无内容，无需压缩。' });
        return;
      } catch (error) {
        // Queued input can take the idle slot before either action enters maintenance.
        if (!entered && error instanceof ManualCompactionError && error.code === 'busy') { update({ action, status: 'waiting', sessionId: agent.id }); continue; }
        throw error;
      }
    }
  }
  /** Failures, including a missing engine, arrive later as the `failed` state. */
  function enqueue(action: HomeAction, target?: AutomaticTarget): string | undefined {
    if (pending) return state.action === action ? undefined : '家会话已有操作在排队或执行，请稍候';
    controller = new AbortController();
    const { signal } = controller;
    update({ action, status: 'waiting' });
    const description = action === 'apply' ? '应用设置' : '压缩家会话';
    pending = run(action, controller, target).catch(error => {
      if (signal.reason === staleAutomaticTarget) {
        update({ ...state, action, status: 'cancelled' });
        return;
      }
      const cancelled = signal.reason === stopped;
      update({ ...state, action, status: cancelled ? 'cancelled' : 'failed', message: cancelled ? `已取消${description}。` : `${description}失败：${failureText(signal.aborted ? signal.reason : error)}` });
    }).finally(() => { controller = undefined; pending = undefined; });
    return undefined;
  }
  /**
   * 夜间回顾之后的自动压缩没有人在看。家会话在这台机器上没有可用引擎时（Web 宿主把压缩组合进预设 realm，
   * 预设里的引擎又被第三方插件接管），这条路本来就没开通，直接跳过：不请求、不写故障红字、不动用户保存的开关。
   * 手动请求走 `request`，仍然如实报「未加载压缩服务」。
   */
  function auto(agent: Agent): void {
    // 只压缩收到这次回顾的家；不为这次回顾重新打开当前的家。
    if (!deps.isHome(agent)) return;
    const engine = deps.compaction(agent);
    if (engine) enqueue('compact', { agent, engine });
  }
  return {
    snapshot: () => state,
    request: (action: HomeAction) => enqueue(action),
    auto,
    async cancel(): Promise<void> { controller?.abort(stopped); await pending; },
  };
}
