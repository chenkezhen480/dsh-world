import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { writePrivateFile } from '../life/lifeStore.ts';
import { formatLocalTime } from '../timeContext.ts';
import { createCfcDeliveryLedger, type CfcDeliveryState, type DeliveryRoute, type DeliveryAck, type Reservation } from './delivery.ts';
import { createCfcDream, type DreamState, type DreamEvidence, type DreamFeedback } from './dream.ts';
import { createQwenEmbedding, type QwenEmbedding } from './embedding.ts';
import { validCfcThreshold, type AffectEventV3, type CfcThresholds } from './engine.ts';
import { createWorldClock, type ActivePoint, type Checkpoint } from './lifecycle.ts';
import { renderMood, type Moment } from './mood.ts';
import { createNativeCfcChat, contentDigest } from './nativeChat.ts';
import { createCfcRoleRuntime } from './roleRuntime.ts';
import { createCfcSdk } from './sdk.ts';
import type { Turn } from './turn.ts';

type Confirmed = 'sent' | 'failed' | 'unknown' | 'cancelled';
type CfcOutlet = {
  channel: 'qq' | 'wechat'; target: string;
  send(route: DeliveryRoute, text: string, signal: AbortSignal): Promise<Confirmed>;
};
interface RoomWake {
  homeSessionId: string;
  allow(atDispatch: boolean): boolean;
  enqueue(triggerId: string, prompt: string): boolean;
  outlet?: CfcOutlet;
}
interface Options {
  worldId: string;
  worldDir: string;
  timeZone: string;
  observeOnly: boolean;
  moodPrompt: boolean;
  now?: () => Date;
  alarm(ts: string): { minutesToAlarm?: number; running?: boolean };
  role?: { modelPath: string; pythonPath?: string; embedding?: () => QwenEmbedding };
  proactive?: () => RoomWake | undefined;
  dreamIdle?: () => boolean;
  clue?(id: string): string | undefined;
  proof?(route: DeliveryRoute): Pick<DeliveryAck, 'status' | 'ts'> | undefined;
  thresholds?: CfcThresholds;
  fault(code: 'clock' | 'start' | 'stop' | 'event' | 'sample' | 'embedding' | 'delivery' | 'recovery' | 'dream'): void;
}
type Stored = CfcDeliveryState & { dream?: DreamState };
type Active = { attempt: Reservation; room: RoomWake };
type RoomInput = { homeSessionId: string; turn: number; userText?: string; triggerId?: string; current(): boolean };

function readState(file: string): Stored | Checkpoint | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function createWorldCfc(options: Options) {
  const file = join(options.worldDir, 'cfc', 'state.json');
  const now = () => formatLocalTime(options.now?.() ?? new Date(), options.timeZone);
  let run: ReturnType<typeof startRun> | undefined;
  let currentThresholds: CfcThresholds = {
    ...(options.thresholds?.followup !== undefined ? { followup: options.thresholds.followup } : {}),
    ...(options.thresholds?.recall !== undefined ? { recall: options.thresholds.recall } : {}),
  };
  const pausedAcks = new Map<string, DeliveryAck>();
  function rememberAck(ack: DeliveryAck) {
    if (ack.status === 'unknown') return;
    pausedAcks.set(ack.id, ack);
    if (pausedAcks.size > 128) pausedAcks.delete(pausedAcks.keys().next().value!);
  }

  function startRun() {
    const saved = readState(file);
    const { engine, weightsId, head, dimension } = createCfcSdk(undefined, currentThresholds);
    let dreamState = saved && 'dream' in saved ? saved.dream : undefined;
    engine.setDreamBiases(dreamState?.active?.biases);
    const active = new Map<string, Active>();
    const visible = new Map<string, DeliveryRoute>();
    const outbound = new Map<string, { outlet: CfcOutlet; text: string; permitted: () => boolean }>();
    const pendingAcks = new Map<string, DeliveryAck>();
    let awaitingProof: ReturnType<ReturnType<typeof createCfcDeliveryLedger>['recover']> = [];
    let lastProofCheck = 0;
    const reservations = new Map<string, string>();
    const role = !options.observeOnly && options.role && createCfcRoleRuntime({
      head, dimension,
      embedding: options.role.embedding?.() ?? createQwenEmbedding(options.role),
      fault: () => options.fault('embedding'),
    });
    const ledger = createCfcDeliveryLedger({
      worldId: options.worldId, weightsId, now, load: () => saved,
      save(state) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writePrivateFile(file, JSON.stringify({ ...state, ...(dreamState && { dream: dreamState }) }));
      },
      canWake: (attempt, stage) => {
        const room = active.get(attempt.triggerId)?.room ?? options.proactive?.();
        return !!room && room.homeSessionId === attempt.homeSessionId && room.allow(stage === 'dispatch');
      },
      authorizeClue: (id, at) => {
        const anchor = ledger.loadCheckpoint()?.anchor;
        return !!anchor && anchor.activeClueId === id && !!anchor.activeClueExpiresTs
          && Date.parse(anchor.activeClueExpiresTs) > Date.parse(at) && !anchor.deliveredClueIds.includes(id) && !!options.clue?.(id);
      },
      authorizeRoute: (route, binding) => {
        if (route.channel === 'room') return route.target === binding.homeSessionId;
        return [...active.values()].some(({ attempt, room }) => attempt.turnId === binding.turnId
          && room.outlet?.channel === route.channel && room.outlet?.target === route.target);
      },
    });
    const dream = options.dreamIdle && createCfcDream({
      worldId: options.worldId, idle: options.dreamIdle,
      load: () => dreamState,
      save(next) {
        const checkpoint = ledger.loadCheckpoint();
        if (!checkpoint) throw new Error('CfC night training needs an event checkpoint');
        const previous = dreamState;
        dreamState = next;
        try {
          if (next.active?.id === previous?.active?.id) ledger.saveCheckpoint(checkpoint);
          else if (!clock.rebaseReadout(owner, () => engine.setDreamBiases(next.active?.biases), () => engine.setDreamBiases(previous?.active?.biases))) {
            throw new Error('CfC world no longer running');
          }
        } catch (error) { dreamState = previous; throw error; }
      },
      fault: () => options.fault('dream'),
    });
    const clock = createWorldClock({
      worldId: options.worldId, weightsId, engine, tickMs: 1000, now, alarm: options.alarm,
      load: ledger.loadCheckpoint, save: ledger.saveCheckpoint,
      timers: { set: (fn, ms) => setTimeout(fn, ms).unref(), clear: id => clearTimeout(id as NodeJS.Timeout) },
      claim(point, signal) { return claim(point, signal); },
      fault: () => options.fault('clock'),
      observe(point, signal) {
        if (dream) void dream.tick(signal, point.ts, point.blocked_by === 'sleep_window');
        if (Date.parse(point.ts) - lastProofCheck >= 5000) {
          lastProofCheck = Date.parse(point.ts);
          for (const [id, receipt] of pausedAcks) {
            if (ledger.receive(receipt, signal, apply) !== 'hold') pausedAcks.delete(id);
          }
          for (const [id, receipt] of pendingAcks) if (ledger.receive(receipt, signal, apply) !== 'hold') pendingAcks.delete(id);
          awaitingProof = awaitingProof.filter(({ id, route, receipt }) => {
            const proved = receipt ?? options.proof?.(route);
            return !proved || ledger.receive({ id, ...route, ...proved }, signal, apply) === 'hold';
          });
        }
      },
    });
    const owner = clock.start();
    // Quarantine the old route until the host can prove its old history. Never retry on startup.
    try {
      awaitingProof = ledger.recover();
      if (awaitingProof.length) options.fault('recovery');
    } catch (error) {
      try { clock.stop(); } finally { if (role) role.close(); }
      throw error;
    }
    const apply = (event: AffectEventV3) => clock.event(owner, event);

    function claim(point: ActivePoint, signal: AbortSignal): boolean {
      const room = role && options.proactive?.();
      const waitingSince = ledger.waitingSince();
      if (!room || !room.allow(false) || (point.action === 'followup' && !waitingSince)) return false;
      const binding = { homeSessionId: room.homeSessionId, conversationId: room.homeSessionId, turnId: randomUUID() };
      const attempt = ledger.claim(point, binding, signal);
      if (!attempt) return false;
      const referenceAtClaim = clock.snapshot().afterEvent;
      active.set(attempt.triggerId, { attempt, room });
      reservations.set(attempt.turnId, attempt.id);
      // Defer model admission until the clock has returned and recorded its considered point.
      queueMicrotask(() => {
        try {
          const clue = attempt.origin.clue_id;
          const excerpt = clue && options.clue?.(clue);
          const moment: Moment = attempt.origin.action === 'recall'
            ? { kind: 'recall', clueId: clue ?? '', excerpt: excerpt || '' }
            : { kind: 'followup', waitingSince: Date.parse(waitingSince ?? '') };
          const prompt = renderMood(attempt.origin, { now: Date.parse(attempt.origin.ts), moment, afterEvent: referenceAtClaim });
          if (ledger.stillCurrent(attempt.id, signal) && room.enqueue(attempt.triggerId, prompt)) return;
        } catch { options.fault('delivery'); }
        try { ledger.cancelBeforeDispatch(attempt.id, signal, apply); } catch { options.fault('delivery'); }
        active.delete(attempt.triggerId); reservations.delete(attempt.turnId);
      });
      return true;
    }

    const native = role && createNativeCfcChat({
      prepare: role.prepare,
      stage(turn, prepared, position) {
        const id = reservations.get(turn.turnId);
        const complete: Turn = turn.kind === 'chat' ? { ...turn, userText: '' } : turn;
        if (!id || !ledger.prepare(complete, prepared, id)) throw new Error('CfC role turn not available to stage');
        if (prepared.visible !== null) {
          const wake = turn.kind === 'chat' ? undefined : active.get(id)?.room;
          const outlet = wake?.outlet;
          const route: DeliveryRoute = outlet
            ? { channel: outlet.channel, target: outlet.target, transportId: contentDigest(`${options.worldId}:${id}`), bodyDigest: contentDigest(prepared.visible) }
            : { channel: 'room', target: turn.homeSessionId, transportId: String(position), bodyDigest: contentDigest(prepared.visible) };
          if (!ledger.beginDispatch(id, route, owner)) throw new Error('CfC room route rejected');
          visible.set(id, route);
          if (outlet && wake) outbound.set(id, { outlet, text: prepared.visible, permitted: () => wake.allow(true) && turn.revision === ledger.revision() });
        }
        return id;
      },
      finish(id, status, ts) {
        for (const [turnId, reserved] of reservations) if (reserved === id) reservations.delete(turnId);
        active.delete(id);
        const route = visible.get(id);
        visible.delete(id);
        const external = outbound.get(id);
        outbound.delete(id);
        if (route && status !== 'silent') {
          const acknowledge = (outcome: Confirmed) => {
            const ack = { id, ...route, status: outcome, ts: now() };
            if (owner.aborted) { rememberAck(ack); return; }
            if (outcome !== 'unknown') pendingAcks.set(id, ack);
            if (ledger.receive(ack, owner, apply) !== 'hold') pendingAcks.delete(id);
          };
          if (external && status === 'sent') {
            void Promise.resolve().then(() => owner.aborted || !external.permitted() ? 'cancelled' as const
              : external.outlet.send(route, external.text, owner)).then(acknowledge, () => acknowledge('unknown'))
              .catch(() => options.fault('delivery'));
          } else acknowledge(status);
        } else if (status === 'silent') ledger.finishSilent(id, owner, apply);
        else ledger.cancelBeforeDispatch(id, owner, apply);
      },
    });

    function reserveRoom(input: RoomInput) {
      if (!native || owner.aborted || !input.current() || native.busy(input.homeSessionId)) return;
      const entry = input.triggerId ? active.get(input.triggerId) : undefined;
      const scope = input.triggerId
        ? entry?.attempt
        : input.userText && ledger.reserveChat({ homeSessionId: input.homeSessionId, conversationId: input.homeSessionId,
          turnId: `${input.homeSessionId}:${input.turn}` }, owner);
      if (!scope || scope.homeSessionId !== input.homeSessionId || scope.revision !== ledger.revision()) return;
      const turn: Turn = entry
        ? entry.attempt.origin.action === 'recall'
          ? { ...entry.attempt, kind: 'recall', clueId: entry.attempt.origin.clue_id!, origin: entry.attempt.origin }
          : { ...entry.attempt, kind: 'followup', origin: entry.attempt.origin }
        : { ...scope, kind: 'chat', userText: input.userText! };
      const valid = () => input.current() && scope.revision === ledger.revision()
        && (!entry || entry.room.allow(true));
      reservations.set(scope.turnId, scope.id);
      const reserved = native.reserve(turn, input.turn, owner, valid, scope.id);
      if (!reserved) {
        ledger.cancelBeforeDispatch(scope.id, owner, apply);
        reservations.delete(scope.turnId); active.delete(scope.id);
      }
      return reserved;
    }

    function cancelTrigger(triggerId: string) {
      const attempt = active.get(triggerId)?.attempt;
      if (!attempt) return;
      ledger.cancelBeforeDispatch(attempt.id, owner, apply);
      active.delete(triggerId); reservations.delete(attempt.turnId);
    }
    function channelReceipt(channel: 'qq' | 'wechat', transportId: string, target: string, status: Confirmed) {
      const route = ledger.routeForTransport(channel, transportId);
      if (!route || route.target !== target) return false;
      const ack = { ...route, status, ts: now() };
      if (status !== 'unknown') pendingAcks.set(route.id, ack);
      if (ledger.receive(ack, owner, apply) !== 'hold') pendingAcks.delete(route.id);
      return true;
    }
    return { engine, clock, ledger, owner, apply, role, native, reserveRoom, cancelTrigger, dream, channelReceipt };
  }

  return {
    start() {
      if (run) return run.owner;
      try { run = startRun(); return run.owner; } catch { options.fault('start'); }
    },
    stop() {
      const current = run;
      run = undefined;
      try { current?.clock.stop(); } catch { options.fault('stop'); }
      finally { if (current?.role) current.role.close(); if (current?.native) current.native.clear(); }
    },
    partnerArrived(busy = false) {
      try { if (run) return run.ledger.partnerArrived(run.owner, () => run!.clock.partnerArrived(run!.owner, busy)); }
      catch { options.fault('event'); }
      return false;
    },
    event(owner: AbortSignal, event: AffectEventV3) {
      try { if (run?.owner === owner) return run.apply(event); }
      catch { options.fault('event'); }
      return false;
    },
    chatMood() {
      if (!run || options.observeOnly || !options.moodPrompt) return;
      try {
        const point = run.clock.sample();
        return renderMood(point, { now: Date.parse(point.ts), moment: { kind: 'chat' }, afterEvent: run.clock.snapshot().afterEvent });
      } catch { options.fault('sample'); }
    },
    roomEvent(session: string, event: SessionEvent) {
      try { if (run?.native) run.native.event(session, event); } catch { options.fault('delivery'); }
    },
    reserveRoom(input: RoomInput) { return run?.reserveRoom(input); },
    channelMayQueue(channel: 'qq' | 'wechat', id: string, target: string) {
      return !!run && run.ledger.mayQueue(channel, id, target);
    },
    channelReceipt(channel: 'qq' | 'wechat', id: string, target: string, status: Confirmed) { return run?.channelReceipt(channel, id, target, status) ?? false; },
    cancelTrigger(id: string) { try { run?.cancelTrigger(id); } catch { options.fault('delivery'); } },
    seedClue(id: string, expiresMinutes: number) {
      try {
        if (!run?.role || !options.proactive || !options.clue?.(id)) return false;
        const anchor = run.ledger.loadCheckpoint()?.anchor;
        if (anchor?.activeClueId === id && Date.parse(anchor.activeClueExpiresTs ?? '') > Date.parse(now()) ||
            (anchor?.deliveredClueIds.includes(id) || run.ledger.clueDelivered(id))) return false;
        const expires = new Date(Date.parse(now()) + expiresMinutes * 60_000);
        return run.apply({ type: 'memory_fragment_spark', ts: now(), clue_id: id,
          expires_ts: formatLocalTime(expires, options.timeZone) });
      } catch { options.fault('event'); return false; }
    },
    rollbackDream() {
      try { return !!(run?.dream && options.dreamIdle?.() && run.dream.rollback(run.owner)); }
      catch { options.fault('dream'); return false; }
    },
    dreamTargets() { return run?.dream ? run.ledger.feedbackTargets() : []; },
    recordDreamFeedback(deliveryId: string, value: Pick<DreamFeedback, 'source' | 'outcome' | 'valence' | 'arousal'>) {
      try {
        const evidence: DreamEvidence | undefined = run?.ledger.feedbackEvidence(deliveryId);
        return !!(run?.dream && evidence && run.dream.recordFeedback({ ...value, worldId: options.worldId, deliveryId,
          conversationId: evidence.conversationId, at: now() }, evidence));
      } catch { options.fault('dream'); return false; }
    },
    setThresholds(next: CfcThresholds) {
      if (next.followup !== undefined && !validCfcThreshold(next.followup)) throw new RangeError('追问阈值必须在 0.05 到 0.95 之间');
      if (next.recall !== undefined && !validCfcThreshold(next.recall)) throw new RangeError('回忆阈值必须在 0.05 到 0.95 之间');
      currentThresholds = {
        ...currentThresholds,
        ...(next.followup !== undefined ? { followup: next.followup } : {}),
        ...(next.recall !== undefined ? { recall: next.recall } : {}),
      };
      run?.engine.setThresholds(next);
    },
    snapshot: () => run?.clock.snapshot() ?? { running: false },
  };
}
export type WorldCfc = ReturnType<typeof createWorldCfc>;
