import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { adapterDimFor, adapterNorm } from './dreamAdapter.ts';
import {
  factoryEngineId,
  factoryWeights,
  resolveAdapterDelta,
  validDreamVersion,
  type DreamExample,
  type DreamTarget,
  type DreamTrainRequest,
  type DreamVersion,
} from './dreamTrainer.ts';
import { VACfCEngineV3TS, type CfcState } from './engine.ts';

interface Binding { worldId: string; conversationId: string; deliveryId: string }
/** Trusted authenticated input only. Do not construct from model or free text inference. */
export interface DreamFeedback extends Binding {
  source: 'partner' | 'human-correction'; outcome: 'welcomed' | 'rejected' | 'correction'; at: string;
  valence?: number; arousal?: number;
}
/** Derived from the host's actual confirmed delivery record, not from the attempted send. */
export interface DreamEvidence extends Binding {
  status: 'delivered' | 'failed' | 'unknown'; ambiguous?: boolean; action: 'followup' | 'recall' | 'expression'; deliveredAt: string;
  origin: { ts: string; anchor: CfcState };
}

export type DreamExperienceSource = 'reflection' | 'proactive-sent' | 'proactive-silent' | 'rhythm-warm';

export interface DreamExperienceTarget {
  valence?: number;
  arousal?: number;
  expect?: number;
  expression?: number;
  reflection?: number;
}

export interface DreamExperienceInput {
  source: DreamExperienceSource;
  recordedAt: string;
  origin: { ts: string; anchor: CfcState };
  target: DreamExperienceTarget;
  weight?: number;
}

export interface DreamExperience {
  key: string;
  recordedAt: string;
  source: DreamExperienceSource;
  weight: number;
  origin: { ts: string; anchor: CfcState };
  target: DreamExperienceTarget;
}

export interface DreamStatus {
  trainedNights: number;
  experienceCount: number;
  divergenceNorm: number;
  stageLabel: '出厂基线' | '轻微演化' | '明显个性';
  canRollback: boolean;
  canReset: boolean;
  adapterDim?: number;
  lastTrainedNight?: string;
}

interface Queued extends DreamExample { key: string; failures?: number }
export interface DreamState {
  active: DreamVersion | null;
  snapshots: (DreamVersion | null)[];
  pending: Queued[];
  quarantined?: Queued[];
  seen: string[];
  attemptedNight?: string;
  experiences?: DreamExperience[];
  lastTrainedExperienceKey?: string;
}

interface Options {
  worldId: string;
  weightsDir?: string;
  engineWeightsId?: string;
  timeZone?: string;
  /** Local wake time (HH:MM). When set, aligns night IDs across midnight and enables missed-night catch-up. */
  wakeTime?: string | (() => string | undefined);
  load(): DreamState | undefined;
  /** One synchronous, atomic host checkpoint, including active pointer, h, cursor and snapshots. */
  save(next: DreamState): void;
  idle(): boolean;
  fault(): void;
  train?: typeof trainDream;
}

const MAX_ITEM_FAILURES = 3;
const EXPERIENCE_TTL_MS = 14 * 86_400_000;
const MAX_EXPERIENCES = 128;
const RECENCY_DECAY_PER_DAY = 0.92;
const VALID_SOURCES = new Set<DreamExperienceSource>(['reflection', 'proactive-sent', 'proactive-silent', 'rhythm-warm']);

const empty = (): DreamState => ({ active: null, snapshots: [], pending: [], seen: [], experiences: [] });
const validAxis = (x: number | undefined): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1;
const validProb = (x: number | undefined): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const validTs = (x: string): boolean => typeof x === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(x) && Number.isFinite(Date.parse(x));
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

function shiftDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + deltaDays)).toISOString().slice(0, 10);
}

function parseClockMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h! : 0) * 60 + (Number.isFinite(m) ? m! : 0);
}

/** Maps a local ISO timestamp to the evening date of its sleep night so 23:40 and 00:30 share one night id. */
export function nightIdFor(localIso: string, wakeTime: string): string {
  const ymd = localIso.slice(0, 10);
  const hour = Number(localIso.slice(11, 13));
  const minute = Number(localIso.slice(14, 16));
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return ymd;
  return hour * 60 + minute < parseClockMinutes(wakeTime) ? shiftDate(ymd, -1) : ymd;
}

function sanitizeAnchor(anchor: CfcState, weightsDir?: string): CfcState | undefined {
  const base = factoryWeights(weightsDir);
  if (!Array.isArray(anchor?.h) || anchor.h.length !== base.hidden_dim) return;
  const verifier = new VACfCEngineV3TS(base);
  try { verifier.loadState(anchor); } catch { return; }
  const result = verifier.dumpState();
  const delivered = result.activeClueId !== null && result.deliveredClueIds.includes(result.activeClueId);
  return {
    ...result,
    ...(result.thought && { thought: { ...result.thought, ref: result.thought.ref ? 'clue' : null } }),
    reflectedRefs: undefined,
    activeClueId: result.activeClueId ? 'clue' : null,
    deliveredClueIds: delivered ? ['clue'] : [],
  };
}

function isValidAnchorShape(anchor: unknown): anchor is CfcState {
  if (!anchor || typeof anchor !== 'object') return false;
  const a = anchor as Record<string, unknown>;
  return Array.isArray(a.h) && a.h.length > 0 && a.h.length <= 256 && a.h.every(x => typeof x === 'number' && Number.isFinite(x))
    && typeof a.lastEventTs === 'string' && validTs(a.lastEventTs);
}

function isValidTargetShape(target: unknown): target is DreamExperienceTarget {
  if (!target || typeof target !== 'object') return false;
  const t = target as Record<string, unknown>;
  return validAxis(t.valence as number | undefined) || validAxis(t.arousal as number | undefined)
    || validProb(t.expect as number | undefined) || validProb(t.expression as number | undefined)
    || validProb(t.reflection as number | undefined);
}

function isValidExperience(item: unknown): item is DreamExperience {
  if (!item || typeof item !== 'object') return false;
  const e = item as Record<string, unknown>;
  const origin = e.origin as Record<string, unknown> | undefined;
  return typeof e.key === 'string' && e.key.length > 0
    && typeof e.recordedAt === 'string' && validTs(e.recordedAt)
    && VALID_SOURCES.has(e.source as DreamExperienceSource)
    && typeof e.weight === 'number' && Number.isFinite(e.weight) && e.weight > 0
    && Boolean(origin && typeof origin === 'object' && typeof origin.ts === 'string' && validTs(origin.ts) && isValidAnchorShape(origin.anchor))
    && isValidTargetShape(e.target);
}

function isValidQueued(item: unknown): item is Queued {
  if (!item || typeof item !== 'object') return false;
  const q = item as Record<string, unknown>;
  const origin = q.origin as Record<string, unknown> | undefined;
  return typeof q.key === 'string' && q.key.length > 0
    && Boolean(origin && typeof origin === 'object' && typeof origin.ts === 'string' && validTs(origin.ts) && isValidAnchorShape(origin.anchor))
    && Boolean(q.target && typeof q.target === 'object');
}

export function normalizeDreamState(raw: DreamState | undefined): DreamState {
  if (!raw || typeof raw !== 'object') return empty();
  const r = raw as unknown as Record<string, unknown>;
  const snapshots = Array.isArray(r.snapshots)
    ? r.snapshots.filter((s): s is DreamVersion | null => s === null || (Boolean(s) && typeof s === 'object' && typeof (s as Record<string, unknown>).id === 'string'))
    : [];
  const pending = Array.isArray(r.pending) ? r.pending.filter(isValidQueued) : [];
  const quarantined = Array.isArray(r.quarantined) ? r.quarantined.filter(isValidQueued) : undefined;
  const seen = Array.isArray(r.seen) ? r.seen.filter((s): s is string => typeof s === 'string') : [];
  const experiences = Array.isArray(r.experiences) ? r.experiences.filter(isValidExperience) : [];
  const active = r.active && typeof r.active === 'object' && typeof (r.active as Record<string, unknown>).id === 'string'
    ? (r.active as DreamVersion) : null;
  return {
    active,
    snapshots,
    pending,
    ...(quarantined?.length ? { quarantined } : {}),
    seen,
    ...(typeof r.attemptedNight === 'string' ? { attemptedNight: r.attemptedNight } : {}),
    experiences,
    ...(typeof r.lastTrainedExperienceKey === 'string' ? { lastTrainedExperienceKey: r.lastTrainedExperienceKey } : {}),
  };
}

function pruneExperiences(list: readonly DreamExperience[] | undefined, nowMs: number): DreamExperience[] {
  if (!Array.isArray(list) || !list.length) return [];
  return list
    .filter((item): item is DreamExperience => {
      if (!isValidExperience(item)) return false;
      const t = Date.parse(item.recordedAt);
      return Number.isFinite(t) && (nowMs - t) <= EXPERIENCE_TTL_MS && (t - nowMs) <= 86_400_000;
    })
    .slice(-MAX_EXPERIENCES);
}

/** Worker computes and gates a candidate, with no storage handles or publication permissions. */
export function trainDream(request: DreamTrainRequest, signal: AbortSignal): Promise<DreamVersion | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    // Use source extension under test; packaged TypeScript emits a sibling .js worker.
    const source = import.meta.url.endsWith('.ts');
    const worker = new Worker(new URL(source ? './dreamWorker.ts' : './dreamWorker.js', import.meta.url), {
      workerData: request, execArgv: source ? ['--experimental-strip-types'] : [],
    });
    let done = false;
    const finish = (candidate: DreamVersion | null, error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      void worker.terminate();
      if (error) reject(error); else resolve(candidate);
    };
    const abort = () => finish(null);
    const deadline = setTimeout(() => finish(null, new Error('CfC dream timed out')), 30_000).unref();
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', result => finish(result as DreamVersion | null));
    worker.once('error', error => finish(null, error));
    worker.once('exit', () => finish(null, new Error('CfC dream worker exited without a result')));
  });
}

export function createCfcDream(options: Options) {
  const read = () => normalizeDreamState(options.load());
  const readWakeTime = (): string | undefined => {
    const raw = typeof options.wakeTime === 'function' ? options.wakeTime() : options.wakeTime;
    return raw && /^\d{2}:\d{2}$/.test(raw) ? raw : undefined;
  };
  const resolveNightId = (localIso: string): string => {
    const wake = readWakeTime();
    return wake ? nightIdFor(localIso, wake) : localIso.slice(0, 10);
  };
  let running: Promise<string> | undefined;
  let trainEligible = false;
  let requestedNight: string | undefined;
  let work: AbortController | undefined;

  return {
    /** Arms local night training to run on the next idle tick after daily review finishes. */
    requestAfterReview(localIso: string): void {
      if (!validTs(localIso)) return;
      requestedNight = resolveNightId(localIso);
    },
    recordExperience(input: DreamExperienceInput): boolean {
      if (!input || !VALID_SOURCES.has(input.source) || !validTs(input.recordedAt) || !validTs(input.origin?.ts)) return false;
      const target: DreamExperienceTarget = {};
      if (validAxis(input.target.valence)) target.valence = Math.round(clamp(input.target.valence, -0.85, 0.85) * 1e4) / 1e4;
      if (validAxis(input.target.arousal)) target.arousal = Math.round(clamp(input.target.arousal, -0.85, 0.85) * 1e4) / 1e4;
      if (validProb(input.target.expect)) target.expect = Math.round(clamp(input.target.expect, 0.02, 0.98) * 1e4) / 1e4;
      if (validProb(input.target.expression)) target.expression = Math.round(clamp(input.target.expression, 0.02, 0.98) * 1e4) / 1e4;
      if (validProb(input.target.reflection)) target.reflection = Math.round(clamp(input.target.reflection, 0.02, 0.98) * 1e4) / 1e4;
      if (!Object.keys(target).length) return false;

      const anchor = sanitizeAnchor(input.origin.anchor, options.weightsDir);
      if (!anchor || !anchor.h || !anchor.lastEventTs || Date.parse(anchor.lastEventTs) > Date.parse(input.origin.ts)) return false;

      const weight = typeof input.weight === 'number' && Number.isFinite(input.weight) && input.weight > 0
        ? Math.min(2.0, Math.max(0.25, input.weight)) : 1.0;
      const key = createHash('sha256')
        .update(JSON.stringify([options.worldId, input.source, input.recordedAt, input.origin.ts, target]))
        .digest('hex');

      const state = read();
      const nowMs = Date.parse(input.recordedAt);
      const existing = pruneExperiences(state.experiences, nowMs);
      if (state.seen.includes(key) || existing.some(item => item.key === key)) return false;

      const entry: DreamExperience = {
        key,
        recordedAt: input.recordedAt,
        source: input.source,
        weight,
        origin: { ts: input.origin.ts, anchor },
        target,
      };
      const nextExperiences = [...existing, entry].slice(-MAX_EXPERIENCES);
      options.save({
        ...state,
        experiences: nextExperiences,
        seen: [...state.seen, key].slice(-1024),
      });
      return true;
    },

    recordFeedback(feedback: DreamFeedback, evidence: DreamEvidence): boolean {
      if (feedback.worldId !== options.worldId || evidence.worldId !== options.worldId ||
        !feedback.conversationId || !feedback.deliveryId || feedback.deliveryId !== evidence.deliveryId ||
        feedback.conversationId !== evidence.conversationId || evidence.status !== 'delivered' || evidence.ambiguous ||
        (evidence.action !== 'followup' && evidence.action !== 'recall' && evidence.action !== 'expression') || !validTs(evidence.origin.ts) ||
        !validTs(evidence.deliveredAt) || !validTs(feedback.at) || Date.parse(evidence.origin.ts) > Date.parse(evidence.deliveredAt) ||
        Date.parse(evidence.deliveredAt) > Date.parse(feedback.at)) return false;
      const target: DreamTarget = {};
      if (feedback.source === 'partner' && (feedback.outcome === 'welcomed' || feedback.outcome === 'rejected')) {
        target[evidence.action] = Number(feedback.outcome === 'welcomed');
      } else if (feedback.source === 'human-correction' && feedback.outcome === 'correction') {
        if (validAxis(feedback.valence)) target.valence = feedback.valence;
        if (validAxis(feedback.arousal)) target.arousal = feedback.arousal;
        if (target.valence === undefined && target.arousal === undefined) return false;
      } else return false;
      const key = createHash('sha256').update(JSON.stringify([options.worldId, evidence.conversationId, evidence.deliveryId])).digest('hex');
      const state = read();
      if (state.seen.includes(key) || state.pending.some(item => item.key === key) || state.pending.length >= 128) return false;
      const anchor = sanitizeAnchor(evidence.origin.anchor, options.weightsDir);
      if (!anchor || !anchor.lastEventTs || Date.parse(anchor.lastEventTs) > Date.parse(evidence.origin.ts)) return false;
      options.save({ ...state, pending: [...state.pending, { key, target, origin: { ts: evidence.origin.ts, anchor } }], seen: [...state.seen, key].slice(-1024) });
      return true;
    },

    async tick(owner: AbortSignal, localIso: string, sleeping: boolean, nightId?: string): Promise<string> {
      const validIso = validTs(localIso);
      const wakeTime = validIso ? readWakeTime() : undefined;
      const currentNightId = validIso ? (nightId ?? resolveNightId(localIso)) : '';
      const idle = options.idle();
      if (owner.aborted || !idle || !validIso || !/^\d{4}-\d{2}-\d{2}$/.test(currentNightId)) {
        trainEligible = false;
        work?.abort();
        return 'skip';
      }
      if (running) {
        trainEligible = true;
        return 'busy';
      }
      const state = read();
      const baseHiddenDim = factoryWeights(options.weightsDir).hidden_dim;
      const nowMs = Date.parse(localIso);
      const activeExps = pruneExperiences(state.experiences, nowMs).filter(exp => exp.origin.anchor.h?.length === baseHiddenDim);
      const compatPending = state.pending.filter(item => item.origin.anchor.h?.length === baseHiddenDim);
      const hasStaleDim = compatPending.length !== state.pending.length || activeExps.length !== (state.experiences?.length ?? 0);

      // Select tonight's id from sleep window, post-review request, or a single missed-night catch-up before wakeTime.
      let targetNightId: string | undefined;
      let consumingRequest = false;
      if (sleeping) {
        targetNightId = currentNightId;
      } else if (requestedNight !== undefined) {
        targetNightId = requestedNight;
        consumingRequest = true;
      } else if (wakeTime !== undefined) {
        const lastNightId = shiftDate(currentNightId, -1);
        const alreadyAttempted = state.attemptedNight !== undefined && state.attemptedNight >= lastNightId;
        if (!alreadyAttempted) {
          const offset = localIso.match(/(Z|[+-]\d{2}:\d{2})$/)?.[1] ?? 'Z';
          const cutoffMs = Date.parse(`${shiftDate(lastNightId, 1)}T${wakeTime}:00${offset}`);
          const trainedIdx = state.lastTrainedExperienceKey
            ? activeExps.findIndex(exp => exp.key === state.lastTrainedExperienceKey)
            : -1;
          const hasMissedExp = activeExps.some((exp, idx) => idx > trainedIdx && Date.parse(exp.recordedAt) < cutoffMs);
          const hasMissedPending = compatPending.some(item => Date.parse(item.origin.ts) < cutoffMs);
          if (hasMissedExp || hasMissedPending) targetNightId = lastNightId;
        }
      }

      if (!targetNightId || state.attemptedNight === targetNightId) {
        if (consumingRequest) requestedNight = undefined;
        trainEligible = false;
        if (hasStaleDim) {
          try { options.save({ ...state, pending: compatPending, experiences: activeExps }); } catch { /* ignore when checkpoint absent */ }
        }
        return 'skip';
      }

      const latestExpKey = activeExps.at(-1)?.key;
      const hasNewExperience = Boolean(latestExpKey && latestExpKey !== state.lastTrainedExperienceKey);
      const hasPending = compatPending.length > 0;
      if (!hasNewExperience && !hasPending) {
        if (consumingRequest) requestedNight = undefined;
        trainEligible = false;
        if (hasStaleDim) {
          try { options.save({ ...state, pending: compatPending, experiences: activeExps }); } catch { /* ignore when checkpoint absent */ }
        }
        return 'skip';
      }

      trainEligible = true;
      if (consumingRequest) requestedNight = undefined;
      const ownerWork = new AbortController();
      work = ownerWork;
      const signal = AbortSignal.any([owner, ownerWork.signal]);
      const selectedPending = compatPending.slice(0, 32);
      const selectedPendingKeys = new Set(selectedPending.map(item => item.key));
      const expectedEngineId = options.engineWeightsId ?? factoryEngineId(options.weightsDir);

      const expExamples: DreamExample[] = activeExps.map(exp => {
        const ageDays = Math.max(0, (nowMs - Date.parse(exp.recordedAt)) / 86_400_000);
        return {
          origin: exp.origin,
          target: exp.target,
          weight: exp.weight * Math.pow(RECENCY_DECAY_PER_DAY, ageDays),
        };
      });
      const pendingExamples: DreamExample[] = selectedPending.map(({ origin, target }) => ({ origin, target, weight: 1.0 }));
      const examples = [...expExamples, ...pendingExamples];

      const rotateRejected = (cur: DreamState) => {
        const rest = cur.pending.filter(item => !selectedPendingKeys.has(item.key) && item.origin.anchor.h?.length === baseHiddenDim);
        const requeued: Queued[] = [];
        const newlyQuarantined: Queued[] = [];
        for (const item of cur.pending) {
          if (!selectedPendingKeys.has(item.key)) continue;
          const nextFailures = (item.failures ?? 0) + 1;
          if (nextFailures >= MAX_ITEM_FAILURES) newlyQuarantined.push({ ...item, failures: nextFailures });
          else requeued.push({ ...item, failures: nextFailures });
        }
        const quarantined = [...(cur.quarantined ?? []), ...newlyQuarantined].slice(-64);
        options.save({
          ...cur,
          pending: [...rest, ...requeued],
          ...(quarantined.length ? { quarantined } : {}),
        });
      };

      running = (async () => {
        try {
          options.save({ ...state, attemptedNight: targetNightId, pending: compatPending, experiences: activeExps });
          const activeDelta = resolveAdapterDelta(state.active, options.weightsDir);
          const candidate = await (options.train ?? trainDream)({
            active: state.active?.biases,
            ...(activeDelta ? { activeDelta } : {}),
            trainedNights: state.active?.trainedNights ?? 0,
            ...(options.weightsDir ? { weightsDir: options.weightsDir } : {}),
            ...(options.timeZone ? { timeZone: options.timeZone } : {}),
            expectedEngineId,
            examples,
          }, signal);
          if (signal.aborted || !trainEligible || !options.idle()) return 'cancelled';
          if (!candidate || !validDreamVersion(candidate, options.weightsDir, expectedEngineId)) {
            const latest = read();
            if (latest.attemptedNight === targetNightId) rotateRejected(latest);
            return 'rejected';
          }
          const next = read();
          if (next.active?.id !== state.active?.id || next.attemptedNight !== targetNightId || candidate.id === next.active?.id) return 'cancelled';
          options.save({
            ...next,
            active: candidate,
            snapshots: [...next.snapshots, next.active].slice(-7),
            pending: next.pending.filter(item => !selectedPendingKeys.has(item.key) && item.origin.anchor.h?.length === baseHiddenDim),
            experiences: pruneExperiences(next.experiences, nowMs).filter(exp => exp.origin.anchor.h?.length === baseHiddenDim),
            ...(latestExpKey ? { lastTrainedExperienceKey: latestExpKey } : {}),
          });
          return 'published';
        } catch {
          if (signal.aborted) return 'cancelled';
          try {
            const latest = read();
            if (latest.attemptedNight === targetNightId) rotateRejected(latest);
          } catch { /* ignore secondary persistence error */ }
          options.fault();
          return 'failed';
        }
      })();
      try { return await running; }
      finally { running = undefined; work = undefined; }
    },

    rollback(owner: AbortSignal): boolean {
      if (owner.aborted || running) return false;
      const next = read();
      if (!next.snapshots.length) return false;
      const previous = next.snapshots[next.snapshots.length - 1] ?? null;
      if (previous && !validDreamVersion(previous, options.weightsDir)) return false;
      options.save({ ...next, active: previous, snapshots: next.snapshots.slice(0, -1) });
      return true;
    },

    reset(owner: AbortSignal): boolean {
      if (owner.aborted || running || !options.idle()) return false;
      const cur = read();
      const hasAny = Boolean(cur.active || cur.experiences?.length || cur.pending.length);
      if (!hasAny) return false;
      const snapshots = cur.active ? [...cur.snapshots, cur.active].slice(-7) : cur.snapshots;
      options.save({
        ...cur,
        active: null,
        snapshots,
        experiences: [],
        pending: [],
        lastTrainedExperienceKey: undefined,
      });
      return true;
    },

    status(nowIso?: string): DreamStatus {
      const state = read();
      const refMs = nowIso && Number.isFinite(Date.parse(nowIso)) ? Date.parse(nowIso) : Date.now();
      let base: ReturnType<typeof factoryWeights> | undefined;
      try { base = factoryWeights(options.weightsDir); } catch { /* weights not installed yet */ }
      const pruned = pruneExperiences(state.experiences, refMs);
      const exps = base ? pruned.filter(exp => exp.origin.anchor.h?.length === base.hidden_dim) : pruned;
      const delta = resolveAdapterDelta(state.active, options.weightsDir);
      const divergenceNorm = Math.round(adapterNorm(delta) * 1000) / 1000;
      const stageLabel: DreamStatus['stageLabel'] = divergenceNorm === 0 ? '出厂基线'
        : divergenceNorm < 0.6 ? '轻微演化' : '明显个性';
      const trainedNights = state.active?.trainedNights ?? (state.active ? 1 : 0);
      return {
        trainedNights,
        experienceCount: exps.length,
        divergenceNorm,
        stageLabel,
        canRollback: state.snapshots.length > 0,
        canReset: Boolean(state.active || exps.length > 0 || state.pending.length > 0),
        ...(base ? { adapterDim: adapterDimFor(base) } : {}),
        ...(state.attemptedNight ? { lastTrainedNight: state.attemptedNight } : {}),
      };
    },
  };
}
