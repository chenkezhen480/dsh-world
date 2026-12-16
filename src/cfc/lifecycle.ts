import type { AffectEventV3, AffectProbeResultV3, CfcState, VACfCEngineV3TS } from './engine.ts';

export type Point = Readonly<AffectProbeResultV3 & { ts: string }>;
export type ActivePoint = Point & { action: 'followup' | 'recall' };
export interface Checkpoint {
  worldId: string;
  weightsId: string;
  anchor: CfcState;
  afterEvent?: Point;
  stoppedAt?: Point;
  considered?: string;
}
interface Options {
  worldId: string;
  weightsId: string;
  engine: VACfCEngineV3TS;
  tickMs: number;
  now(): string; // World local ISO with offset
  alarm(ts: string): { minutesToAlarm?: number; running?: boolean };
  load(): Checkpoint | undefined;
  save(checkpoint: Checkpoint): void; // sync atomic commit; throw on failure
  timers: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };
  // Return true only when the host durably claimed this action. False defers it.
  claim(point: ActivePoint, signal: AbortSignal): boolean;
  fault(error: unknown): void;
  observe?(point: Point, signal: AbortSignal): void;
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

  function read(ts: string): Point {
    const time = epoch(ts);
    if (lastTs && time < epoch(lastTs)) throw new RangeError('事件时间不能倒退');
    const { minutesToAlarm, running } = options.alarm(ts);
    return Object.freeze({ ts, ...engine.probe(ts, minutesToAlarm, undefined, running) });
  }

  function save(stoppedAt?: Point) {
    options.save({ worldId, weightsId, anchor: engine.dumpState(), afterEvent, considered, stoppedAt });
  }

  function schedule(owner: AbortController) {
    if (run !== owner) return;
    timer = timers.set(() => {
      if (run !== owner) return;
      try {
        const point = current = read(now());
        options.observe?.(point, owner.signal);
        if (point.action === 'none') {
          if (considered && !point.blocked_by) {
            considered = undefined;
            save();
          }
        } else {
          const key = JSON.stringify([point.action, point.clue_id]);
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
  function commit(signal: AbortSignal, ts: string, change: () => void, realStep: boolean) {
    if (!run || run.signal !== signal || signal.aborted) return false;
    if (lastTs && epoch(ts) < epoch(lastTs)) throw new RangeError('收到过期事件');
    const previous = engine.dumpState();
    const reference = afterEvent;
    const claim = considered;
    try {
      change();
      const sample = read(ts);
      if (realStep) afterEvent = sample;
      considered = undefined;
      save();
      lastTs = ts;
      current = sample;
      return true;
    } catch (error) {
      engine.loadState(previous);
      afterEvent = reference;
      considered = claim;
      throw error;
    }
  }

  return {
    start() {
      if (run) return run.signal;
      const saved = options.load();
      if (saved) {
        if (saved.worldId !== worldId || saved.weightsId !== weightsId) throw new Error('世界或权重版本不匹配');
        engine.loadState(saved.anchor);
      }
      afterEvent = saved?.afterEvent;
      considered = saved?.considered;
      lastTs = saved?.anchor.lastEventTs ?? null;
      const ts = now();
      const point = read(ts);
      offlineMs = saved?.stoppedAt ? epoch(ts) - epoch(saved.stoppedAt.ts) : undefined;
      if (offlineMs !== undefined && offlineMs < 0) throw new RangeError('启动时间早于停止时间');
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
      current = read(ts);
      save(current);
    },
    partnerArrived(signal: AbortSignal, busy = false) {
      return commit(signal, now(), () => engine.partnerArrived(busy), false);
    },
    event(signal: AbortSignal, event: AffectEventV3) {
      return commit(signal, event.ts, () => engine.onEvent(event), true);
    },
    // Candidate parameters and the unchanged recurrent anchor publish in one host save.
    rebaseReadout(signal: AbortSignal, activate: () => void, rollback: () => void) {
      if (!run || run.signal !== signal || signal.aborted) return false;
      const reference = afterEvent;
      try {
        activate();
        const point = read(now());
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
      return current = read(now());
    },
  };
}
