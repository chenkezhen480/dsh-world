import type { AffectEngineBackend, AffectPolicyConfig, AffectPolicyState } from './backends.ts';
import type { AffectEventV3, AffectProbeResultV3, CfcState } from './engine.ts';

export type LifecycleEngine = Pick<
  AffectEngineBackend,
  'dumpState' | 'loadState' | 'partnerArrived' | 'onEvent' | 'probe' | 'setDreamBiases'
>;

export type Point = Readonly<AffectProbeResultV3 & { ts: string }>;
export type ActivePoint = Point & { action: 'followup' | 'recall' | 'expression' };
export interface ThoughtSummary {
  createdAt: string;
  summary: string;
  memoryRefs: string[];
  valence: number;
  arousal: number;
  consumed?: true;
}
const recentLimit = 3;
export interface Checkpoint {
  worldId: string;
  weightsId: string;
  anchor: CfcState;
  afterEvent?: Point;
  stoppedAt?: Point;
  considered?: string;
  reflectionSince?: string;
  lastReflectionAt?: string;
  recentThoughts?: ThoughtSummary[];
}
interface Options {
  worldId: string;
  weightsId: string;
  compatibleWeightsIds?: ReadonlySet<string>;
  engine: LifecycleEngine;
  tickMs: number;
  now(): string; // World local ISO with offset
  alarm(): { running?: boolean };
  load(): Checkpoint | undefined;
  save(checkpoint: Checkpoint): void; // sync atomic commit; throw on failure
  timers: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };
  // Return true only when the host durably claimed this action. False defers it.
  claim(point: ActivePoint, signal: AbortSignal): boolean;
  fault(error: unknown): void;
  observe?(point: Point, signal: AbortSignal): void;
  policy?: Readonly<AffectPolicyConfig>;
  policyState?: () => Readonly<AffectPolicyState> | undefined;
  reflection?: {
    expressed(): string | undefined;
    waiting(): boolean;
    canRead(ref: string): boolean;
    ready(): boolean;
    start(point: Point, signal: AbortSignal): void;
  };
}

function epoch(ts: string) {
  const value = Date.parse(ts);
  if (!Number.isFinite(value) || !/(Z|[+-]\d\d:\d\d)$/.test(ts)) throw new RangeError('需要带时区的世界时间');
  return value;
}

export function createWorldClock(options: Options) {
  if (!Number.isFinite(options.tickMs) || options.tickMs <= 0) throw new RangeError('无效探测间隔');
  const { engine, now, timers, worldId, weightsId } = options;
  let run: AbortController | undefined;
  let timer: unknown;
  let afterEvent: Point | undefined;
  let considered: string | undefined;
  let current: Point | undefined;
  let offlineMs: number | undefined;
  let lastTs: string | null = null;
  let lastReflectionAt: string | undefined;
  let recentThoughts: ThoughtSummary[] = [];
  let deferred = false;
  let reflectionBackoffUntil = 0;

  function effectivePolicyState(): Readonly<AffectPolicyState> | undefined {
    const ext = options.policyState?.();
    if (!ext && !lastReflectionAt) return undefined;
    return {
      unansweredProactiveCount: ext?.unansweredProactiveCount ?? 0,
      ...(ext?.lastPartnerArrivalAt ? { lastPartnerArrivalAt: ext.lastPartnerArrivalAt } : {}),
      ...(ext?.lastConfirmedExpressionAt ? { lastConfirmedExpressionAt: ext.lastConfirmedExpressionAt } : {}),
      ...((ext?.lastReflectionAt ?? lastReflectionAt) ? { lastReflectionAt: ext?.lastReflectionAt ?? lastReflectionAt } : {}),
    };
  }

  function read(ts: string, clampRollback = false): Point {
    const time = epoch(ts);
    let effectiveTs = ts;
    if (lastTs && time < epoch(lastTs)) {
      if (!clampRollback) throw new RangeError('事件时间不能倒退');
      options.fault(new RangeError('系统时钟回拨，已钳位当前推演时间'));
      effectiveTs = lastTs;
    }
    const { running } = options.alarm();
    const policy = options.reflection;
    const policyState = effectivePolicyState();
    const probeCtx = (policy || options.policy?.enabled) ? {
      ...(policy ? {
        expressed: policy.expressed(), waiting: policy.waiting(),
        considered: !!considered, deferred, canRead: policy.canRead,
      } : {}),
      ...(options.policy?.enabled ? { policy: options.policy, policyState } : {}),
    } : undefined;
    return Object.freeze({ ts: effectiveTs, ...engine.probe(effectiveTs, undefined, undefined, running, probeCtx) });
  }

  function save(stoppedAt?: Point) {
    options.save({ worldId, weightsId, anchor: engine.dumpState(), afterEvent, considered, stoppedAt,
      ...(lastReflectionAt && { lastReflectionAt }),
      ...(recentThoughts.length && { recentThoughts }) });
  }

  function schedule(owner: AbortController) {
    if (run !== owner) return;
    timer = timers.set(() => {
      if (run !== owner) return;
      try {
        const point = current = read(now(), true);
        options.observe?.(point, owner.signal);
        if (point !== current) return; // Receipt reconciliation may have replaced the anchor.
        if (point.blocked_by) deferred = !!point.defer_reflection;
        if (point.action === 'reflection') {
          if (epoch(point.ts) >= reflectionBackoffUntil && options.reflection?.ready()) {
            reflectionBackoffUntil = epoch(point.ts) + 30 * 60_000;
            deferred = false;
            options.reflection.start(point, owner.signal);
          }
        } else if (point.action === 'none') {
          if (considered && !point.blocked_by) {
            considered = undefined;
            save();
          }
        } else {
          // A change in which score leads does not create another opportunity to speak.
          const key = options.reflection ? 'expression' : JSON.stringify([point.action, point.clue_id]);
          if (considered !== key && options.claim(point as ActivePoint, owner.signal) && run === owner) {
            considered = key;
            save();
          }
        }
      } catch (error) { options.fault(error); }
      finally { schedule(owner); }
    }, options.tickMs);
  }

  // The caller serializes writes, including pending receipts, per world.
  function commit(signal: AbortSignal, ts: string, change: () => void, realStep: boolean,
    thought?: Pick<ThoughtSummary, 'summary' | 'memoryRefs'>) {
    if (!run || run.signal !== signal || signal.aborted) return false;
    if (lastTs && epoch(ts) < epoch(lastTs)) throw new RangeError('收到过期事件');
    const previous = engine.dumpState();
    const reference = afterEvent;
    const claim = considered;
    const queued = deferred;
    const previousThoughts = recentThoughts;
    const previousReflectionAt = lastReflectionAt;
    try {
      deferred = false; // A new stimulus supersedes the pre-alarm thought.
      change();
      if (thought) lastReflectionAt = ts;
      const sample = read(ts);
      if (thought) {
        const entry = { createdAt: ts, summary: thought.summary, memoryRefs: [...thought.memoryRefs],
          valence: sample.valence, arousal: sample.arousal };
        recentThoughts = [...recentThoughts, entry].slice(-recentLimit);
      }
      if (realStep) afterEvent = sample;
      considered = undefined;
      // Preserve reflection failure backoff when a reflection just succeeded; clear it only on non-reflection events.
      if (!thought) reflectionBackoffUntil = 0;
      save();
      lastTs = ts;
      current = sample;
      return true;
    } catch (error) {
      engine.loadState(previous);
      afterEvent = reference;
      considered = claim;
      deferred = queued;
      recentThoughts = previousThoughts;
      lastReflectionAt = previousReflectionAt;
      throw error;
    }
  }

  return {
    start() {
      if (run) return run.signal;
      const saved = options.load();
      deferred = false;
      reflectionBackoffUntil = 0;
      if (saved) {
        if (saved.worldId !== worldId) throw new Error('世界版本不匹配');
        const losslessCompatible = saved.weightsId !== weightsId && options.compatibleWeightsIds?.has(saved.weightsId) === true;
        if (saved.weightsId !== weightsId && !losslessCompatible) {
          const delivered = Array.isArray(saved.anchor?.deliveredClueIds)
            ? saved.anchor.deliveredClueIds.filter(id => typeof id === 'string') : [];
          const reflected = Array.isArray(saved.anchor?.reflectedRefs)
            ? saved.anchor.reflectedRefs.filter(id => typeof id === 'string') : [];
          engine.loadState({
            h: null,
            lastEventTs: null,
            activeClueId: null,
            activeClueExpiresTs: null,
            activeClueValence: 0.25,
            activeClueUrgency: 0.35,
            deliveredClueIds: delivered,
            ...(reflected.length ? { reflectedRefs: reflected } : {}),
            alarmInProgress: false,
            unansweredHookActive: false,
            partnerBusyActive: false,
          });
          afterEvent = undefined;
          lastReflectionAt = saved.lastReflectionAt;
          recentThoughts = saved.recentThoughts?.slice(-recentLimit) ?? [];
          considered = undefined;
          offlineMs = undefined;
          const ts = now();
          const legacyTs = typeof saved.anchor?.lastEventTs === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(saved.anchor.lastEventTs)
            && Number.isFinite(Date.parse(saved.anchor.lastEventTs))
            ? (Date.parse(saved.anchor.lastEventTs) <= epoch(ts) ? saved.anchor.lastEventTs : ts)
            : undefined;
          if (legacyTs) {
            const ref = saved.stoppedAt ?? saved.afterEvent ?? recentThoughts.at(-1);
            const clampAxis = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
            engine.onEvent({
              type: saved.anchor?.partnerBusyActive ? 'partner_declared_busy' : 'calm_chat_closed',
              ts: legacyTs,
              pulse_v: clampAxis(ref?.valence),
              pulse_a: clampAxis(ref?.arousal),
            });
          }
          lastTs = engine.dumpState().lastEventTs;
          current = read(ts, true);
          save();
          run = new AbortController();
          schedule(run);
          return run.signal;
        }
        engine.loadState(saved.anchor);
        afterEvent = saved.afterEvent;
        lastReflectionAt = saved.lastReflectionAt;
        recentThoughts = saved.recentThoughts?.slice(-recentLimit) ?? [];
        considered = options.reflection && saved.considered ? 'expression' : saved.considered;
        lastTs = saved.anchor.lastEventTs ?? null;
        if (losslessCompatible) save();
      } else {
        afterEvent = undefined;
        lastReflectionAt = undefined;
        recentThoughts = [];
        considered = undefined;
        lastTs = null;
      }
      const ts = now();
      const point = read(ts, true);
      offlineMs = saved?.stoppedAt ? epoch(ts) - epoch(saved.stoppedAt.ts) : undefined;
      if (offlineMs !== undefined && offlineMs < 0) {
        options.fault(new RangeError('启动时间早于停止时间，已按 0 离线间隔恢复'));
        offlineMs = 0;
      }
      // probe already uses now - lastEventTs. Adding offlineMs here would double count it.
      current = point;
      run = new AbortController();
      schedule(run);
      return run.signal;
    },
    stop() {
      if (!run) return;
      const ts = now();
      const owner = run;
      run = undefined;
      timers.clear(timer);
      owner.abort();
      current = read(ts, true);
      save(current);
    },
    partnerArrived(signal: AbortSignal, busy = false) {
      const ts = now();
      const effectiveTs = lastTs && epoch(ts) < epoch(lastTs) ? (options.fault(new RangeError('系统时钟回拨，已钳位到达时间')), lastTs) : ts;
      return commit(signal, effectiveTs, () => engine.partnerArrived(busy), false);
    },
    event(signal: AbortSignal, event: AffectEventV3) {
      return commit(signal, event.ts, () => engine.onEvent(event), true);
    },
    reflect(signal: AbortSignal, event: AffectEventV3 & { type: 'reflected' }, thought: Pick<ThoughtSummary, 'summary' | 'memoryRefs'>) {
      return commit(signal, event.ts, () => engine.onEvent(event), true, thought);
    },
    recentThoughts: () => structuredClone(recentThoughts),
    pendingThoughts: () => structuredClone(recentThoughts.filter(entry => !entry.consumed)),
    consumeThoughts(createdAts: readonly string[]) {
      if (!run || !createdAts.length) return false;
      const ids = new Set(createdAts);
      let changed = false;
      const next = recentThoughts.map(entry => !entry.consumed && ids.has(entry.createdAt)
        ? (changed = true, { ...entry, consumed: true as const }) : entry);
      if (!changed) return false;
      const previous = recentThoughts;
      recentThoughts = next;
      try { save(); return true; }
      catch (error) { recentThoughts = previous; throw error; }
    },
    // Candidate parameters and the unchanged recurrent anchor publish in one host save.
    rebaseReadout(signal: AbortSignal, activate: () => void, rollback: () => void) {
      if (!run || run.signal !== signal || signal.aborted) return false;
      const reference = afterEvent;
      try {
        activate();
        const point = read(now(), true);
        afterEvent = undefined;
        save();
        current = point;
        return true;
      } catch (error) {
        afterEvent = reference;
        rollback();
        throw error;
      }
    },
    snapshot: () => ({ running: !!run, current, afterEvent, offlineMs }),
    // A fresh passive sample, never a new wake. Use this at pre-step.
    sample() {
      if (!run) throw new Error('世界已停止');
      return current = read(now(), true);
    },
  };
}
