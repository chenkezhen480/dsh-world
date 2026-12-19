import { randomUUID } from 'node:crypto';
import type { CfcState, AffectEventV3 } from './engine.ts';
import type { ActivePoint, Checkpoint } from './lifecycle.ts';
import type { CfcPolicyState } from './policy.ts';
import { bindDelivery, settle, type Pending, type Prepared, type Receipt, type Turn } from './turn.ts';

export type DeliveryBinding = Pick<Turn, 'homeSessionId' | 'conversationId' | 'turnId'>;
export type DeliveryRoute = { channel: 'room' | 'qq' | 'wechat'; target: string; transportId: string; bodyDigest?: string };
type ChannelStatus = Exclude<Receipt['status'], 'silent'>;
export type DeliveryAck = DeliveryRoute & { id: string; status: ChannelStatus; ts: string };
export type DeliveryOutcome = 'ignored' | 'hold' | 'committed' | 'stale';
type Scope = Readonly<DeliveryBinding & { id: string; worldId: string; revision: number; weightsId: string }>;
export type Reservation = Scope & Readonly<{ triggerId: string; origin: ActivePoint; originAnchor?: CfcState }>;
type Entry = { scope: Scope; attempt?: Reservation; pending?: Pending; route?: DeliveryRoute; phase: 'reserved' | 'prepared' | 'dispatching' | 'unknown'; evidence?: DeliveryAck };
type Terminal = { id: string; status: Receipt['status']; ts: string; stale?: true; route?: DeliveryRoute; feedback?: { conversationId: string; action: 'followup' | 'recall'; origin: { ts: string; anchor: CfcState } } };
export interface CfcDeliveryState {
  version: 1;
  worldId: string;
  weightsId: string;
  checkpoint?: Checkpoint;
  revision: number;
  waitingSince?: string;
  policyState?: CfcPolicyState;
  deliveredClues?: string[];
  expressed?: string;
  pending: Entry[];
  terminal: Terminal[];
}

interface Options {
  worldId: string;
  weightsId: string;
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

function terminal(entry: Entry, status: Receipt['status'], ts: string, stale = false): Terminal {
  const { attempt } = entry;
  return { id: entry.scope.id, status, ts, ...(stale && { stale: true }), ...(entry.route && { route: entry.route }),
    ...(!stale && status === 'sent' && attempt?.originAnchor && attempt.origin.action !== 'expression' && { feedback: { conversationId: entry.scope.conversationId,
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
  const old = options.load();
  if (old && old.worldId !== worldId) throw new Error('CfC delivery world mismatch');
  let state: CfcDeliveryState;
  if (old && 'version' in old) {
    if (old.weightsId !== weightsId) {
      const staleCancelled = (old.pending ?? []).map(entry => terminal(entry, 'cancelled', options.now(), true));
      const cleanTerminal = (old.terminal ?? []).map(({ feedback: _drop, ...entry }) => entry);
      state = {
        version: 1,
        worldId,
        weightsId,
        ...(old.checkpoint && { checkpoint: structuredClone(old.checkpoint) }),
        revision: old.revision,
        ...(old.policyState && { policyState: { ...old.policyState } }),
        ...(old.deliveredClues && { deliveredClues: [...old.deliveredClues] }),
        ...(old.expressed && { expressed: old.expressed }),
        pending: [],
        terminal: appendTerminal(cleanTerminal, ...staleCancelled),
      };
    } else {
      state = structuredClone(old);
    }
  } else {
    state = { version: 1, worldId, weightsId, ...(old && { checkpoint: structuredClone(old) }), revision: 0, pending: [], terminal: [] };
  }
  if (state.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      (state.policyState && (!Number.isSafeInteger(state.policyState.unansweredProactiveCount) || state.policyState.unansweredProactiveCount < 0)) ||
      !Array.isArray(state.pending) || !Array.isArray(state.terminal)) throw new Error('Invalid CfC delivery ledger');
  let transaction: { next: CfcDeliveryState; committed: boolean } | undefined;

  // The clock samples the event before saveCheckpoint publishes its transaction.
  const current = () => transaction?.next ?? state;
  const policyState = (): CfcPolicyState => ({ unansweredProactiveCount: 0, ...current().policyState });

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
  function replace(entry: Entry) {
    persist({ ...state, pending: state.pending.map(value => value.scope.id === entry.scope.id ? entry : value) });
  }

  function makeScope(binding: DeliveryBinding): Scope | undefined {
    if (![binding.homeSessionId, binding.conversationId, binding.turnId].every(value => value.trim()) ||
        state.pending.some(entry => sameBinding(entry.scope, binding))) return undefined;
    for (let index = 0; index < 8; index++) {
      const id = (options.id ?? randomUUID)();
      if (id.trim() && !lookup(id) && !state.terminal.some(value => value.id === id)) {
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
    const next = {
      ...state,
      ...(clue && { deliveredClues: [...new Set([...(state.deliveredClues ?? []), clue])] }),
      pending: state.pending.filter(value => value !== entry),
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
    if (status === 'sent' && pending.kind !== 'chat') {
      if (!pending.expectsReply) next.waitingSince = undefined;
      next.policyState = policyState();
      next.policyState.unansweredProactiveCount++;
    }
    const event = reduced.event;
    return atomically(next, () => apply(event)) ? 'committed' : 'hold';
  }

  return {
    revision: () => state.revision,
    pending: () => state.pending.length > 0,
    expressed: () => state.expressed,
    waitingSince: () => current().waitingSince,
    policyState,
    clueDelivered: (id: string) => state.deliveredClues?.includes(id) === true,
    mayQueue(channel: DeliveryRoute['channel'], transportId: string, target: string) {
      return state.pending.some(entry => entry.scope.revision === state.revision && entry.route?.channel === channel
        && entry.route.transportId === transportId && entry.route.target === target);
    },
    routeForTransport(channel: DeliveryRoute['channel'], transportId: string) {
      const found = state.pending.find(entry => entry.route?.channel === channel && entry.route.transportId === transportId);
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
      const dropped = state.pending.filter(entry => !entry.route);
      const next = {
        ...state, revision: state.revision + 1, waitingSince: undefined,
        policyState: { ...state.policyState, unansweredProactiveCount: 0 },
        pending: state.pending.filter(entry => !!entry.route),
        terminal: appendTerminal(state.terminal, ...dropped.map(entry => terminal(entry, 'cancelled', options.now(), true))),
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
      if (signal.aborted || state.pending.length || !['followup', 'recall', 'expression'].includes(origin.action)) return;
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
          state.pending.some(other => other.route && sameRoute(other.route, route))) return false;
      replace({ ...entry, route: routeFrom(route), phase: 'dispatching' });
      return true;
    },
    /** For authenticated transport callbacks only. Queue admission/steer completion must not call this with sent. */
    receive(value: DeliveryAck, signal?: AbortSignal, apply?: ApplyEvent): DeliveryOutcome {
      const entry = lookup(value.id);
      if (!entry?.route || !sameRoute(entry.route, value) || !channelStatuses.has(value.status)) return 'ignored';
      date(value.ts);
      const receipt = entry.evidence ?? { id: value.id, ...routeFrom(value), status: value.status, ts: value.ts };
      if (receipt.status !== 'unknown') {
        const result = close(entry, receipt.status, receipt.ts, signal, apply);
        if (result !== 'hold') return result;
      }
      if (entry.phase !== 'unknown' || (!entry.evidence && receipt.status !== 'unknown')) {
        replace({ ...entry, phase: 'unknown', ...(receipt.status === 'unknown' ? {} : { evidence: receipt }) });
      }
      return 'hold';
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
    /** Startup: only reconcile possible external sends; never regenerate or retry a previous dispatch. */
    recover() {
      const dropped = state.pending.filter(entry => !entry.route);
      if (dropped.length) persist({
        ...state, pending: state.pending.filter(entry => !!entry.route),
        terminal: appendTerminal(state.terminal, ...dropped.map(entry => terminal(entry, 'cancelled', options.now(), true))),
      });
      return state.pending.flatMap(entry => entry.route
        ? [{ id: entry.scope.id, route: { ...entry.route }, ...(entry.evidence && { receipt: { ...entry.evidence } }) }]
        : []);
    },
  };
}

export type CfcDeliveryLedger = ReturnType<typeof createCfcDeliveryLedger>;
