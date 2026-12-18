import { randomUUID } from 'node:crypto';
import type { AffectPolicyState } from './backends.ts';
import type { CfcState, AffectEventV3 } from './engine.ts';
import type { ActivePoint, Checkpoint } from './lifecycle.ts';
import { bindDelivery, settle, type Pending, type Prepared, type Receipt, type Turn } from './turn.ts';

export type DeliveryBinding = Pick<Turn, 'homeSessionId' | 'conversationId' | 'turnId'>;
export type DeliveryRoute = { channel: 'room' | 'qq' | 'wechat'; target: string; transportId: string; bodyDigest?: string };
type ChannelStatus = Exclude<Receipt['status'], 'silent'>;
export type DeliveryAck = DeliveryRoute & { id: string; status: ChannelStatus; ts: string };
export type DeliveryOutcome = 'ignored' | 'hold' | 'committed' | 'stale';
type Scope = Readonly<DeliveryBinding & { id: string; worldId: string; revision: number; weightsId: string }>;
export type Reservation = Scope & Readonly<{ triggerId: string; origin: ActivePoint; originAnchor?: CfcState }>;
type Entry = { scope: Scope; attempt?: Reservation; pending?: Pending; route?: DeliveryRoute; phase: 'reserved' | 'prepared' | 'dispatching' | 'unknown'; evidence?: DeliveryAck; quarantinedAt?: string; recoveredAt?: string };
type TerminalStatus = Receipt['status'] | 'expired_unknown';
type Terminal = { id: string; status: TerminalStatus; ts: string; stale?: true; route?: DeliveryRoute; feedback?: { conversationId: string; action: 'followup' | 'recall' | 'expression'; origin: { ts: string; anchor: CfcState } } };
export interface CfcDeliveryState {
  version: 1;
  worldId: string;
  weightsId: string;
  checkpoint?: Checkpoint;
  revision: number;
  waitingSince?: string;
  deliveredClues?: string[];
  expressed?: string;
  policyState?: AffectPolicyState;
  pending: Entry[];
  quarantined?: Entry[];
  terminal: Terminal[];
}

interface Options {
  worldId: string;
  weightsId: string;
  compatibleWeightsIds?: ReadonlySet<string>;
  unknownAckTimeoutMs?: number;
  load(): CfcDeliveryState | Checkpoint | undefined;
  /** Synchronously replace one private file (or transact one DB row); throw before publishing on failure. */
  save(value: CfcDeliveryState): void;
  now(): string;
  id?(): string;
  canWake(attempt: Reservation, stage: 'claim' | 'dispatch'): boolean;
  authorizeClue(clueId: string, at: string, binding: DeliveryBinding): boolean;
  authorizeExpression?(point: ActivePoint): boolean;
  authorizeRoute(route: DeliveryRoute, binding: DeliveryBinding): boolean;
}

function date(ts: string) {
  const value = Date.parse(ts);
  if (!Number.isFinite(value) || !/(Z|[+-]\d\d:\d\d)$/.test(ts)) throw new RangeError('CfC delivery time requires an offset');
  return value;
}

function sameBinding(a: DeliveryBinding, b: DeliveryBinding) {
  return a.homeSessionId === b.homeSessionId && a.conversationId === b.conversationId && a.turnId === b.turnId;
}

function sameRoute(a: DeliveryRoute, b: DeliveryRoute) {
  return a.channel === b.channel && a.target === b.target && a.transportId === b.transportId;
}

function routeFrom(value: DeliveryRoute): DeliveryRoute {
  return { channel: value.channel, target: value.target, transportId: value.transportId, ...(value.bodyDigest && { bodyDigest: value.bodyDigest }) };
}

function terminal(entry: Entry, status: TerminalStatus, ts: string, stale = false): Terminal {
  const { attempt } = entry;
  return { id: entry.scope.id, status, ts, ...(stale && { stale: true }), ...(entry.route && { route: entry.route }),
    ...(!stale && status === 'sent' && attempt?.originAnchor && { feedback: { conversationId: entry.scope.conversationId,
      action: attempt.origin.action, origin: { ts: attempt.origin.ts, anchor: attempt.originAnchor } } }),
  };
}

function appendTerminal(values: Terminal[], ...next: Terminal[]) {
  // Missing entries never accept receipts, so bounding diagnostic history does not reopen an ID.
  return [...values, ...next].slice(-256);
}

const channelStatuses = new Set<string>(['sent', 'failed', 'cancelled', 'unknown']);
const channels = new Set<string>(['room', 'qq', 'wechat']);
type ApplyEvent = (event: AffectEventV3) => boolean;

/** Per-world durable delivery journal. Never generates, sends, logs text, or assumes queue/steer success means delivery. */
export function createCfcDeliveryLedger(options: Options) {
  const { worldId, weightsId } = options;
  const unknownTimeoutMs = Math.max(60_000, options.unknownAckTimeoutMs ?? 30 * 60_000);
  const old = options.load();
  if (old && old.worldId !== worldId) throw new Error('CfC delivery world mismatch');
  let state: CfcDeliveryState;
  if (old && 'version' in old) {
    const losslessCompatible = old.weightsId !== weightsId && options.compatibleWeightsIds?.has(old.weightsId) === true;
    if (old.weightsId !== weightsId && !losslessCompatible) {
      const staleCancelled = [...(old.pending ?? []), ...(old.quarantined ?? [])].map(entry => terminal(entry, 'cancelled', options.now(), true));
      const cleanTerminal = (old.terminal ?? []).map(({ feedback: _drop, ...entry }) => entry);
      state = {
        version: 1,
        worldId,
        weightsId,
        ...(old.checkpoint && { checkpoint: structuredClone(old.checkpoint) }),
        revision: old.revision,
        ...(old.deliveredClues && { deliveredClues: [...old.deliveredClues] }),
        ...(old.expressed && { expressed: old.expressed }),
        ...(old.policyState && { policyState: structuredClone(old.policyState) }),
        pending: [],
        quarantined: [],
        terminal: appendTerminal(cleanTerminal, ...staleCancelled),
      };
    } else if (losslessCompatible) {
      const migrated = structuredClone(old);
      const retag = (entry: Entry): Entry => ({
        ...entry,
        scope: Object.freeze({ ...entry.scope, weightsId }),
        ...(entry.attempt && { attempt: Object.freeze({ ...entry.attempt, weightsId }) }),
      });
      state = {
        ...migrated,
        weightsId,
        ...(migrated.checkpoint && { checkpoint: { ...migrated.checkpoint, weightsId } }),
        pending: (migrated.pending ?? []).map(retag),
        quarantined: (migrated.quarantined ?? []).map(retag),
      };
    } else {
      state = structuredClone(old);
      state.quarantined ??= [];
    }
  } else {
    state = { version: 1, worldId, weightsId, ...(old && { checkpoint: structuredClone(old) }), revision: 0, pending: [], quarantined: [], terminal: [] };
  }
  if (state.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Array.isArray(state.pending) || !Array.isArray(state.terminal)) throw new Error('Invalid CfC delivery ledger');
  state.quarantined ??= [];
  let transaction: { next: CfcDeliveryState; committed: boolean } | undefined;

  function persist(next: CfcDeliveryState) {
    options.save(next);
    state = next;
  }

  function atomically(next: CfcDeliveryState, apply: () => boolean) {
    if (transaction) throw new Error('Nested CfC delivery transaction');
    const stage = transaction = { next, committed: false };
    try {
      const accepted = apply();
      if (accepted !== stage.committed) throw new Error('CfC clock must save exactly once on successful event');
      return accepted;
    } finally {
      transaction = undefined;
    }
  }

  function lookup(id: string) { return state.pending.find(entry => entry.scope.id === id); }
  function lookupAny(id: string) {
    const p = lookup(id);
    if (p) return { entry: p, bucket: 'pending' as const };
    const q = (state.quarantined ?? []).find(entry => entry.scope.id === id);
    if (q) return { entry: q, bucket: 'quarantined' as const };
    return undefined;
  }
  function replace(entry: Entry, bucket: 'pending' | 'quarantined' = 'pending') {
    if (bucket === 'quarantined') {
      persist({ ...state, quarantined: (state.quarantined ?? []).map(value => value.scope.id === entry.scope.id ? entry : value) });
      return;
    }
    persist({ ...state, pending: state.pending.map(value => value.scope.id === entry.scope.id ? entry : value) });
  }
  function currentPolicyState(): AffectPolicyState {
    return state.policyState ? { ...state.policyState } : { unansweredProactiveCount: 0 };
  }

  function makeScope(binding: DeliveryBinding): Scope | undefined {
    if (![binding.homeSessionId, binding.conversationId, binding.turnId].every(value => value.trim()) ||
        state.pending.some(entry => sameBinding(entry.scope, binding)) ||
        (state.quarantined ?? []).some(entry => sameBinding(entry.scope, binding))) return undefined;
    for (let index = 0; index < 8; index++) {
      const id = (options.id ?? randomUUID)();
      if (id.trim() && !lookupAny(id) && !state.terminal.some(value => value.id === id)) {
        return Object.freeze({ id, worldId, weightsId, revision: state.revision,
          homeSessionId: binding.homeSessionId, conversationId: binding.conversationId, turnId: binding.turnId });
      }
    }
    throw new Error('Could not reserve a unique CfC delivery ID');
  }

  function authorize(attempt: Reservation, stage: 'claim' | 'dispatch') {
    const { origin } = attempt;
    return attempt.revision === state.revision && attempt.weightsId === weightsId &&
      !origin.blocked_by && options.canWake(attempt, stage) &&
      (origin.action === 'expression' ? options.authorizeExpression?.(origin) === true
        : origin.action === 'followup' ? !!state.waitingSince
        : !!origin.clue_id && !state.deliveredClues?.includes(origin.clue_id) && options.authorizeClue(origin.clue_id, options.now(), attempt));
  }

  function close(entry: Entry, status: Receipt['status'], receiptTs: string, signal?: AbortSignal, apply?: ApplyEvent) {
    const { pending, attempt } = entry;
    const stale = entry.scope.revision !== state.revision ||
      (status === 'sent' && attempt?.origin.action === 'expression' && !options.authorizeExpression?.(attempt.origin)) ||
      (status === 'sent' && attempt?.origin.action === 'recall' &&
        (!attempt.origin.clue_id || !options.authorizeClue(attempt.origin.clue_id, options.now(), attempt)));
    const clue = status === 'sent' && attempt && attempt.origin.action !== 'followup' ? attempt.origin.clue_id : undefined;
    const nextPolicy = currentPolicyState();
    if (!stale && status === 'sent' && pending && pending.kind !== 'chat') {
      nextPolicy.unansweredProactiveCount += 1;
      nextPolicy.lastConfirmedExpressionAt = receiptTs;
    }
    const next: CfcDeliveryState = {
      ...state,
      ...(clue && { deliveredClues: [...new Set([...(state.deliveredClues ?? []), clue])] }),
      policyState: nextPolicy,
      pending: state.pending.filter(value => value !== entry),
      quarantined: (state.quarantined ?? []).filter(value => value !== entry),
      terminal: appendTerminal(state.terminal, terminal(entry, status, receiptTs, stale)),
    };
    if (stale) { persist(next); return 'stale'; }
    if (!pending) { persist(next); return 'committed'; }
    const now = options.now();
    const last = state.checkpoint?.anchor.lastEventTs;
    const eventTs = last && date(last) > date(now) ? last : now;
    const reduced = settle(pending, { ...pending, status, ts: eventTs }, state.revision);
    if (reduced.kind !== 'close') return 'ignored';
    if (!reduced.event) { persist(next); return 'committed'; }
    if (!signal || signal.aborted || !apply) return 'hold';
    if (status === 'sent' && (reduced.event.type === 'self_emotional_hook' ||
        (pending.kind !== 'chat' && pending.expectsReply))) {
      next.waitingSince = date(receiptTs) <= date(now) ? receiptTs : now;
    }
    if (status === 'sent' && !pending.expectsReply && pending.kind !== 'chat') next.waitingSince = undefined;
    const event = reduced.event;
    return atomically(next, () => apply(event)) ? 'committed' : 'hold';
  }

  return {
    revision: () => state.revision,
    pending: () => state.pending.length > 0,
    quarantinedCount: () => (state.quarantined ?? []).length + state.pending.filter(e => Boolean(e.recoveredAt && !e.evidence)).length,
    quarantinedEntries: () => (state.quarantined ?? []).map(e => ({
      id: e.scope.id, route: e.route ? { ...e.route } : undefined, quarantinedAt: e.quarantinedAt,
    })),
    policyState: () => currentPolicyState(),
    expressed: () => state.expressed,
    waitingSince: () => state.waitingSince,
    clueDelivered: (id: string) => state.deliveredClues?.includes(id) === true,
    mayQueue(channel: DeliveryRoute['channel'], transportId: string, target: string) {
      return state.pending.some(entry => entry.scope.revision === state.revision && entry.route?.channel === channel
        && entry.route.transportId === transportId && entry.route.target === target);
    },
    routeForTransport(channel: DeliveryRoute['channel'], transportId: string) {
      const found = [...state.pending, ...(state.quarantined ?? [])].find(entry => entry.route?.channel === channel && entry.route.transportId === transportId);
      return found?.route && { id: found.scope.id, ...found.route };
    },
    feedbackTargets: () => state.terminal.flatMap(e => e.feedback ? [{ id: e.id, action: e.feedback.action, deliveredAt: e.ts }] : []).slice(-20).reverse(),
    feedbackEvidence(id: string) {
      const e = state.terminal.find(item => item.id === id);
      return e?.feedback && { ...structuredClone(e.feedback), worldId, deliveryId: id, status: 'delivered' as const, deliveredAt: e.ts };
    },
    loadCheckpoint: () => state.checkpoint && structuredClone(state.checkpoint),
    saveCheckpoint(checkpoint: Checkpoint) {
      if (checkpoint.worldId !== worldId || checkpoint.weightsId !== weightsId) throw new Error('CfC checkpoint mismatch');
      if (transaction?.committed) throw new Error('Duplicate CfC transaction save');
      persist({ ...(transaction?.next ?? state), checkpoint });
      if (transaction) transaction.committed = true;
    },
    /** Incoming authorized, deduplicated user input: invalidate any older unsubmitted work at the same clock save. */
    partnerArrived(signal: AbortSignal, apply: () => boolean) {
      if (signal.aborted) return false;
      const now = options.now();
      const dropped = state.pending.filter(entry => !entry.route);
      const routedUnknown = state.pending.filter(entry => !!entry.route && entry.phase === 'unknown')
        .map(entry => ({ ...entry, quarantinedAt: entry.quarantinedAt ?? now }));
      const stillDispatching = state.pending.filter(entry => !!entry.route && entry.phase !== 'unknown');
      const nextPolicy = currentPolicyState();
      nextPolicy.unansweredProactiveCount = 0;
      nextPolicy.lastPartnerArrivalAt = now;
      const next: CfcDeliveryState = {
        ...state, revision: state.revision + 1, waitingSince: undefined,
        policyState: nextPolicy,
        pending: stillDispatching,
        quarantined: [...(state.quarantined ?? []), ...routedUnknown],
        terminal: appendTerminal(state.terminal, ...dropped.map(entry => terminal(entry, 'cancelled', now, true))),
      };
      return atomically(next, apply);
    },
    /** Commit a post-turn observed chat event together with its waitingSince flag in one save. */
    recordObservation(signal: AbortSignal, waitingSince: string | undefined, apply: () => boolean) {
      if (signal.aborted) return false;
      const next: CfcDeliveryState = { ...state };
      if (waitingSince) next.waitingSince = waitingSince;
      else delete next.waitingSince;
      return atomically(next, apply);
    },
    /** Claim durably before queueing model work. A frozen origin is never replaced by a newer tick. */
    claim(origin: ActivePoint, binding: DeliveryBinding, signal: AbortSignal): Reservation | undefined {
      if (signal.aborted || state.pending.length || (state.quarantined ?? []).some(e => e.scope.revision === state.revision)
          || !['followup', 'recall', 'expression'].includes(origin.action)) return;
      if (origin.action === 'expression' && (!origin.reflection_ts || origin.reflection_ts === state.expressed)) return;
      const scope = makeScope(binding);
      if (!scope) return;
      const attempt = Object.freeze({ ...scope, triggerId: scope.id, origin: Object.freeze({ ...origin }), originAnchor: state.checkpoint?.anchor && structuredClone(state.checkpoint.anchor) });
      if (!authorize(attempt, 'claim')) return;
      persist({ ...state, ...(origin.action === 'expression' && { expressed: origin.reflection_ts }),
        pending: [...state.pending, { scope, attempt, phase: 'reserved' }] });
      return attempt;
    },
    reserveChat(binding: DeliveryBinding, signal: AbortSignal): Scope | undefined {
      if (signal.aborted) return;
      const scope = makeScope(binding);
      if (!scope) return;
      persist({ ...state, pending: [...state.pending, { scope, phase: 'reserved' }] });
      return scope;
    },
    stillCurrent(id: string, signal: AbortSignal) {
      const entry = lookup(id);
      return !signal.aborted && !!entry && entry.scope.revision === state.revision && !entry.route &&
        (!entry.attempt || authorize(entry.attempt, 'dispatch'));
    },
    prepare(turn: Turn, prepared: Pick<Prepared, 'visible' | 'expectsReply' | 'pulse'>, id?: string): string | undefined {
      // Normal flow reserves an ID before generation. No implicit reservation for active turns.
      const scope = id === undefined && turn.kind === 'chat' ? makeScope(turn) : undefined;
      const entry = id === undefined ? (scope && { scope, phase: 'reserved' as const }) : lookup(id);
      if (!entry || entry.phase !== 'reserved' || turn.worldId !== worldId ||
          turn.revision !== state.revision || entry.scope.revision !== turn.revision || !sameBinding(turn, entry.scope)) return;
      if (turn.kind === 'chat' ? !!entry.attempt : !entry.attempt || entry.attempt.triggerId !== turn.triggerId ||
          entry.attempt.origin.action !== turn.kind || entry.attempt.origin.ts !== turn.origin.ts ||
          (turn.kind === 'recall' && entry.attempt.origin.clue_id !== turn.clueId) ||
          (turn.kind === 'expression' && (entry.attempt.origin.reflection_ts !== turn.origin.reflection_ts ||
            entry.attempt.origin.clue_id !== turn.origin.clue_id))) return;
      const bound = bindDelivery(turn, prepared, prepared.visible === null ? null : entry.scope.id);
      const pulse = bound.pulse;
      const cleanPulse = pulse && Number.isFinite(pulse.pulse_v) && Number.isFinite(pulse.pulse_a) &&
        Math.abs(pulse.pulse_v) <= 1 && Math.abs(pulse.pulse_a) <= 1
        ? { pulse_v: pulse.pulse_v, pulse_a: pulse.pulse_a } : undefined;
      const next: Entry = { ...entry, pending: { ...bound, pulse: cleanPulse }, phase: 'prepared' };
      if (id === undefined) persist({ ...state, pending: [...state.pending, next] });
      else replace(next);
      return entry.scope.id;
    },
    /** Before external I/O, bind the trusted host's exact room message/QQ echo/WeChat queue ID. */
    beginDispatch(id: string, route: DeliveryRoute, signal: AbortSignal) {
      const entry = lookup(id);
      if (!entry || entry.phase !== 'prepared' || !entry.pending?.messageId || signal.aborted ||
          entry.scope.revision !== state.revision || !channels.has(route.channel) || !route.target.trim() ||
          !route.transportId.trim() || !options.authorizeRoute(route, entry.scope) ||
          (entry.attempt && !authorize(entry.attempt, 'dispatch')) ||
          state.pending.some(other => other.route && sameRoute(other.route, route)) ||
          (state.quarantined ?? []).some(other => other.route && sameRoute(other.route, route))) return false;
      replace({ ...entry, route: routeFrom(route), phase: 'dispatching' });
      return true;
    },
    /** For authenticated transport callbacks only. Queue admission/steer completion must not call this with sent. */
    receive(value: DeliveryAck, signal?: AbortSignal, apply?: ApplyEvent): DeliveryOutcome {
      const found = lookupAny(value.id);
      if (!found) return 'ignored';
      const { entry, bucket } = found;
      if (!entry.route || !sameRoute(entry.route, value) || !channelStatuses.has(value.status)) return 'ignored';
      date(value.ts);
      const receipt = entry.evidence ?? { id: value.id, ...routeFrom(value), status: value.status, ts: value.ts };
      if (receipt.status !== 'unknown') {
        const result = close(entry, receipt.status, receipt.ts, signal, apply);
        if (result !== 'hold') return result;
      }
      const quarantinedAt = entry.quarantinedAt ?? options.now();
      const updated: Entry = {
        ...entry, phase: 'unknown', quarantinedAt,
        ...(receipt.status === 'unknown' ? {} : { evidence: receipt }),
      };
      if (bucket === 'pending') {
        // Move unknown deliveries out of blocking pending into quarantine so observations and new turns are not permanently wedged.
        persist({
          ...state,
          pending: state.pending.filter(v => v !== entry),
          quarantined: [...(state.quarantined ?? []), updated],
        });
      } else if (entry.phase !== 'unknown' || (!entry.evidence && receipt.status !== 'unknown')) {
        replace(updated, 'quarantined');
      }
      return 'hold';
    },
    /** Transition timed-out unknown or crashed-dispatching deliveries to `expired_unknown` without fabricating sent/failed or retrying. */
    expireQuarantined(nowTs = options.now()): number {
      const qList = state.quarantined ?? [];
      const curMs = date(nowTs);
      const expired: Entry[] = [];
      const keptQuarantined: Entry[] = [];
      for (const entry of qList) {
        const sinceMs = entry.quarantinedAt ? Date.parse(entry.quarantinedAt) : curMs;
        if (!entry.evidence && Number.isFinite(sinceMs) && curMs - sinceMs >= unknownTimeoutMs) expired.push(entry);
        else keptQuarantined.push(entry);
      }
      const keptPending: Entry[] = [];
      for (const entry of state.pending) {
        const sinceMs = entry.recoveredAt ? Date.parse(entry.recoveredAt) : NaN;
        if (!entry.evidence && entry.route && Number.isFinite(sinceMs) && curMs - sinceMs >= unknownTimeoutMs) expired.push(entry);
        else keptPending.push(entry);
      }
      if (!expired.length) return 0;
      persist({
        ...state,
        pending: keptPending,
        quarantined: keptQuarantined,
        terminal: appendTerminal(state.terminal, ...expired.map(entry => terminal(entry, 'expired_unknown', nowTs, true))),
      });
      return expired.length;
    },
    /** Explicit manual settlement of quarantined unknown / crashed-recovery records (only those without verified evidence) as `expired_unknown`. */
    clearQuarantined(id?: string): number {
      const qList = state.quarantined ?? [];
      const nowTs = options.now();
      const canArchiveQ = (e: Entry) => !e.evidence && (!id || e.scope.id === id);
      const canArchiveP = (e: Entry) => !e.evidence && Boolean(e.recoveredAt && e.route) && (!id || e.scope.id === id);
      const removed = [...qList.filter(canArchiveQ), ...state.pending.filter(canArchiveP)];
      if (!removed.length) return 0;
      persist({
        ...state,
        pending: state.pending.filter(e => !canArchiveP(e)),
        quarantined: qList.filter(e => !canArchiveQ(e)),
        terminal: appendTerminal(state.terminal, ...removed.map(entry => terminal(entry, 'expired_unknown', nowTs, true))),
      });
      return removed.length;
    },
    finishSilent(id: string, signal: AbortSignal, apply: ApplyEvent): DeliveryOutcome {
      const entry = lookup(id);
      if (!entry || entry.route || entry.pending?.messageId !== null) return 'ignored';
      return close(entry, 'silent', options.now(), signal, apply);
    },
    cancelBeforeDispatch(id: string, signal?: AbortSignal, apply?: ApplyEvent): DeliveryOutcome {
      const entry = lookup(id);
      if (!entry || entry.route) return 'ignored';
      return close(entry, entry.pending?.messageId === null ? 'silent' : 'cancelled', options.now(), signal, apply);
    },
    /** Startup: reconcile possible external sends; stamp recovered dispatching entries with recoveredAt so unproved crashes expire cleanly. */
    recover() {
      const now = options.now();
      const dropped = state.pending.filter(entry => !entry.route);
      const routedPending = state.pending.filter(entry => !!entry.route);
      const newlyQuarantined = routedPending.filter(entry => entry.phase === 'unknown')
        .map(entry => ({ ...entry, quarantinedAt: entry.quarantinedAt ?? now }));
      const keptPending = routedPending.filter(entry => entry.phase !== 'unknown')
        .map(entry => entry.recoveredAt ? entry : { ...entry, recoveredAt: now });
      const stampedPending = routedPending.some(entry => entry.phase !== 'unknown' && !entry.recoveredAt);
      if (dropped.length || newlyQuarantined.length || stampedPending) persist({
        ...state, pending: keptPending,
        quarantined: [...(state.quarantined ?? []), ...newlyQuarantined],
        terminal: appendTerminal(state.terminal, ...dropped.map(entry => terminal(entry, 'cancelled', now, true))),
      });
      return [...state.pending, ...(state.quarantined ?? [])].flatMap(entry => entry.route
        ? [{ id: entry.scope.id, route: { ...entry.route }, ...(entry.evidence && { receipt: { ...entry.evidence } }) }]
        : []);
    },
  };
}

export type CfcDeliveryLedger = ReturnType<typeof createCfcDeliveryLedger>;
