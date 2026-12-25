import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createVoiceArchive, type VoiceSource } from './voiceArchive.ts';
import { abortable } from '../abortable.ts';
import { writePrivateFile } from '../life/lifeStore.ts';
import { formatLocalTime } from '../timeContext.ts';
import type { AffectPulse } from './backends.ts';
import { createCfcDeliveryLedger, type CfcDeliveryState, type DeliveryRoute, type DeliveryAck, type Reservation } from './delivery.ts';
import { createCfcDream, normalizeDreamState, type DreamState, type DreamStatus, type DreamEvidence, type DreamFeedback } from './dream.ts';
import { resolveAdapterDelta, validDreamVersion, type DreamVersion } from './dreamTrainer.ts';
import { validCfcThreshold, type AffectEventV3, type CfcState, type CfcThresholds } from './engine.ts';
import { previewContract, observationText, buildObservePromptText, type InlineAffectScorer, type ObserveChannel, type ObserveTurnKind, type RecentPrivateTurn } from './inlineScorer.ts';
import { createWorldClock, type ActivePoint, type Checkpoint, type Point } from './lifecycle.ts';
import { reflect, type ReflectionRoom } from './reflection.ts';
import { renderMood, renderThoughts, type Moment } from './mood.ts';
import { SessionId } from '@deepseek-ai/dsh-session';
import { CFC_PRIVATE_SESSION_ID, privateJson, resolvePrivateCallControls } from './privateOutput.ts';
import { createCfcSdk } from './sdk.ts';
import { createCfcTrail, readTrailSeed } from './trail.ts';
import { parseRole, type Turn } from './turn.ts';

export type CfcFaultSlot = 'clock' | 'start' | 'stop' | 'event' | 'sample' | 'scorer' | 'delivery' | 'recovery' | 'dream' | 'reflection' | 'voiceArchive';
const CHAT_INERTIA_MIN_GAP_MS = 2 * 3_600_000;
interface RoomWake {
  homeSessionId: string;
  allow(atDispatch: boolean): boolean;
  enqueue(triggerId: string, prompt: string): boolean;
}
interface Options {
  worldId: string;
  worldDir: string;
  weightsDir?: string;
  timeZone: string;
  observeOnly: boolean;
  moodPrompt: boolean;
  /** Append private local samples unless explicitly disabled. */
  diagnosticLog?: boolean;
  /** Inline same-session LLM scorer (required when observeOnly is false). */
  inlineScorer?: InlineAffectScorer;
  /** Number of recent private turns (0..5, default 4) shown to inline observeOutput scorer. */
  observeContextTurns?: number;
  previewEnabled?: boolean;
  sleepWindow?: [string, string];
  unknownAckTimeoutMs?: number;
  now?: () => Date;
  alarm(): { running?: boolean };
  proactive?: () => RoomWake | undefined;
  reflection?: () => ReflectionRoom | undefined;
  dreamIdle?: () => boolean;
  clue?(id: string): string | undefined;
  proof?(route: DeliveryRoute): Pick<DeliveryAck, 'status' | 'ts'> | undefined;
  thresholds?: CfcThresholds;
  fault(code: CfcFaultSlot): void;
  healthy?(slot?: CfcFaultSlot): void;
}
type Stored = CfcDeliveryState & { dream?: DreamState };
type Active = { attempt: Reservation; room: RoomWake };
export interface OutputObservation extends VoiceSource {
  kind?: ObserveTurnKind;
  channel?: ObserveChannel;
  triggerId?: string;
  toPartner?: boolean;
  triggerText: string;
  replyText: string;
  recentTurns?: readonly RecentPrivateTurn[];
  provider?: string;
  model?: string;
}

type PreviewInput = Omit<OutputObservation, 'kind' | 'channel' | 'triggerId' | 'toPartner' | 'replyText'> & { signal?: AbortSignal };
const PREVIEW_TIMEOUT_MS = 10_000;

function readState(file: string): Stored | Checkpoint | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function createWorldCfc(options: Options) {
  const file = join(options.worldDir, 'cfc', 'state.json');
  const currentTime = options.now ?? (() => new Date());
  const now = () => formatLocalTime(currentTime(), options.timeZone);
  let run: ReturnType<typeof startRun> | undefined;
  const currentThresholds: CfcThresholds = { ...options.thresholds };
  let currentSleepWindow: [string, string] | undefined = options.sleepWindow ? [...options.sleepWindow] : undefined;
  // World-level so stop/start keeps the path; refilled from the archive once per process.
  const trail = createCfcTrail();
  let trailSeeded = false;
  const pausedAcks = new Map<string, DeliveryAck>();
  function rememberAck(ack: DeliveryAck) {
    if (ack.status === 'unknown') return;
    pausedAcks.set(ack.id, ack);
    if (pausedAcks.size > 128) pausedAcks.delete(pausedAcks.keys().next().value!);
  }

  function startRun() {
    const saved = readState(file);
    const inlineScorer = !options.observeOnly ? options.inlineScorer : undefined;
    const { engine, createEngine, weightsId, legacyWeightsIds } = createCfcSdk(
      currentSleepWindow, currentThresholds, options.weightsDir,
      { timeZone: options.timeZone },
    );
    const logInnerVoice = options.diagnosticLog === false ? undefined : createVoiceArchive({
      worldDir: options.worldDir, worldId: options.worldId, weightsId,
      scorer: 'llm-inline', scale: inlineScorer?.scale,
      onWrite: success => success ? options.healthy?.('voiceArchive') : options.fault('voiceArchive'),
    });
    if (!trailSeeded) {
      trailSeeded = true;
      try { trail.seed(readTrailSeed(options.worldDir, Date.parse(now()))); }
      catch { options.fault('voiceArchive'); }
    }
    let thinking: AbortController | undefined;
    let observing: AbortController | undefined;
    let observingPriority: 'high' | 'low' | undefined;
    let dreamState = saved && 'dream' in saved ? saved.dream : undefined;
    if (dreamState && typeof dreamState === 'object') {
      const normalized = normalizeDreamState(dreamState);
      const losslessCompatible = Boolean(saved && saved.weightsId !== weightsId && legacyWeightsIds.has(saved.weightsId));
      const migratedWeights = Boolean(saved && saved.weightsId !== weightsId && !losslessCompatible);
      const validActive = !migratedWeights && normalized.active && validDreamVersion(normalized.active, options.weightsDir, weightsId) ? normalized.active : null;
      const validSnaps = migratedWeights ? [] : normalized.snapshots.filter(s => s === null || validDreamVersion(s, options.weightsDir, weightsId));
      dreamState = {
        ...normalized,
        active: validActive,
        snapshots: validSnaps,
        ...(migratedWeights ? { pending: [], experiences: [], lastTrainedExperienceKey: undefined } : {}),
      };
    } else if (dreamState !== undefined) {
      dreamState = undefined;
    }
    const applyDreamVersion = (version?: DreamVersion | null, target = engine) => {
      const delta = resolveAdapterDelta(version, options.weightsDir);
      if (delta) target.setDreamAdapter(delta);
      else if (version?.biases) target.setDreamBiases(version.biases);
      else target.setDreamAdapter(null);
    };
    applyDreamVersion(dreamState?.active);
    const active = new Map<string, Active>();
    const triggerThoughts = new Map<string, string[]>();
    const settlingSent = new Set<string>();
    const pendingSentTriggers = new Map<string, () => void>();
    let lastWaitAnchor: { anchor: CfcState; ts: string; expectReply: number } | undefined;
    let arrivedWaitAnchor: { anchor: CfcState; ts: string; expectReply: number } | undefined;
    let lastCrossGapNoticedEventTs: string | undefined;
    const pendingAcks = new Map<string, DeliveryAck>();
    let awaitingProof: ReturnType<ReturnType<typeof createCfcDeliveryLedger>['recover']> = [];
    let lastProofCheck = 0;
    const reservations = new Map<string, string>();
    const scorerActive = Boolean(inlineScorer);
    const ledger = createCfcDeliveryLedger({
      worldId: options.worldId, weightsId, compatibleWeightsIds: legacyWeightsIds,
      unknownAckTimeoutMs: options.unknownAckTimeoutMs,
      now, load: () => saved,
      save(state) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writePrivateFile(file, JSON.stringify({ ...state, ...(dreamState && { dream: dreamState }) }));
      },
      canWake: (attempt, stage) => {
        if (stage === 'dispatch' && settlingSent.has(attempt.triggerId)) return true;
        const room = active.get(attempt.triggerId)?.room ?? options.proactive?.();
        return !!room && room.homeSessionId === attempt.homeSessionId && room.allow(stage === 'dispatch');
      },
      authorizeClue: (id, at) => {
        const anchor = ledger.loadCheckpoint()?.anchor;
        return !!anchor && anchor.activeClueId === id && !!anchor.activeClueExpiresTs
          && Date.parse(anchor.activeClueExpiresTs) > Date.parse(at) && !anchor.deliveredClueIds.includes(id) && !!options.clue?.(id);
      },
      authorizeExpression(point) {
        if (!point.reflection_ts && (engine.isV43() || point.reply_expectation !== undefined)) return point.clue_id === null;
        const thought = ledger.loadCheckpoint()?.anchor.thought;
        return !!thought && thought.ts === point.reflection_ts && thought.ref === point.clue_id &&
          (!thought.ref || !!options.reflection?.()?.excerpt(thought.ref));
      },
      authorizeRoute: (route, binding) => route.channel === 'room' && route.target === binding.homeSessionId,
    });
    const dream = options.dreamIdle ? createCfcDream({
      worldId: options.worldId, weightsDir: options.weightsDir, engineWeightsId: weightsId, timeZone: options.timeZone, idle: options.dreamIdle,
      load: () => dreamState,
      save(next) {
        const checkpoint = ledger.loadCheckpoint();
        if (!checkpoint) throw new Error('CfC night training needs an event checkpoint');
        const previous = dreamState;
        dreamState = next;
        try {
          if (next.active?.id === previous?.active?.id) ledger.saveCheckpoint(checkpoint);
          else if (!clock.rebaseReadout(owner, () => applyDreamVersion(next.active), () => applyDreamVersion(previous?.active))) {
            throw new Error('CfC world no longer running');
          }
        } catch (error) { dreamState = previous; throw error; }
      },
      fault: () => options.fault('dream'),
    }) : undefined;
    const clock = createWorldClock({
      worldId: options.worldId, weightsId, compatibleWeightsIds: legacyWeightsIds, engine, tickMs: 1000, now, alarm: options.alarm,
      load: ledger.loadCheckpoint, save: ledger.saveCheckpoint,
      timers: { set: (fn, ms) => setTimeout(fn, ms).unref(), clear: id => clearTimeout(id as NodeJS.Timeout) },
      claim(point, signal) { return claim(point, signal); },
      fault: () => options.fault('clock'),
      reflection: scorerActive && options.proactive && options.reflection ? {
        expressed: ledger.expressed,
        waiting: () => !!ledger.waitingSince(),
        canRead: ref => !!options.reflection?.()?.excerpt(ref),
        ready: () => !thinking && !observing && !ledger.pending() && !!options.reflection?.()?.allowed(),
        start: (point, signal) => { void think(point, signal); },
      } : undefined,
      observe(point, signal) {
        trail.tick(point);
        if (dream) void dream.tick(signal, point.ts, point.blocked_by === 'sleep_window');
        if (Date.parse(point.ts) - lastProofCheck >= 5000) {
          lastProofCheck = Date.parse(point.ts);
          // Reconcile explicit receipts and host proofs FIRST before expiring still-unproved quarantined items.
          for (const [id, receipt] of pausedAcks) {
            if (ledger.receive(receipt, signal, apply) !== 'hold') pausedAcks.delete(id);
          }
          for (const [id, receipt] of pendingAcks) if (ledger.receive(receipt, signal, apply) !== 'hold') pendingAcks.delete(id);
          awaitingProof = awaitingProof.filter(({ id, route, receipt }) => {
            if (!ledger.awaitingProof(id)) return false;
            const proved = receipt ?? options.proof?.(route);
            return !proved || ledger.receive({ id, ...route, ...proved }, signal, apply) === 'hold';
          });
          ledger.expireQuarantined(point.ts);
        }
      },
    });
    const owner = clock.start();
    // Quarantine the old route until the host can prove its old history. Never retry on startup.
    try {
      awaitingProof = ledger.recover();
      if (awaitingProof.length) options.fault('recovery');
    } catch (error) {
      clock.stop();
      throw error;
    }
    const apply = (event: AffectEventV3) => {
      thinking?.abort();
      observing?.abort();
      return clock.event(owner, event);
    };

    // First-step preview is speculative. Only the completed turn can write a pulse.
    async function previewInput(input: PreviewInput) {
      if (!scorerActive || options.previewEnabled !== true || !input.triggerText.trim()) return;
      const room = options.reflection?.();
      if (!room || (room.observeAllowed && !room.observeAllowed()) || ledger.pending()) return;
      const provider = input.provider || room.provider;
      const model = input.model || room.model;
      if (!room.host.supports(provider, model)) return;
      thinking?.abort();
      observing?.abort();
      const controller = observing = new AbortController();
      observingPriority = 'high';
      const signal = AbortSignal.any([owner, controller.signal, AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
        ...(input.signal ? [input.signal] : [])]);
      const revision = ledger.revision();
      const current = () => !signal.aborted && ledger.revision() === revision && !ledger.pending()
        && room.host.supports(provider, model) && (room.observeAllowed?.() ?? true);
      try {
        const controls = await abortable(resolvePrivateCallControls(room.host, provider, model, {
          preset: room.reasoningPreset?.observe ?? 'least', requestedMaxTokens: room.maxTokens?.observe,
          fallbackMaxTokens: 1024, signal,
        }), signal);
        if (!current()) return;
        // Keep the prior state out of the score. The cloned engine applies it once below.
        const prompt = buildObservePromptText({ ...input, kind: 'chat', maxTurns: options.observeContextTurns });
        const contract = previewContract(inlineScorer);
        const raw = await abortable(privateJson(room.host, {
          provider, model, sessionId: SessionId(room.sessionId ?? CFC_PRIVATE_SESSION_ID), signal, ...controls, system: room.identity(),
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        }, contract.instruction, contract.schema, current, room.spent), signal) as Record<string, unknown>;
        if (!current()) return;
        if (typeof raw.focus !== 'string' || [...raw.focus].length > 12 || !input.triggerText.includes(raw.focus)
          || !Object.keys(raw).every(k => contract.schema.required.includes(k))) throw new Error('Invalid preview');
        const { innerVoice } = parseRole({ reply: null, expectsReply: false, innerVoice: raw.innerVoice });
        const recordedAt = currentTime().toISOString();
        const result = inlineScorer!.parsePulse(raw);
        if (result.degraded) throw new Error('Invalid preview pulse');
        const pulse = result.pulse;
        if (!current()) return;
        const copy = createEngine();
        applyDreamVersion(dreamState?.active, copy);
        copy.loadState(engine.dumpState());
        const ts = clock.sample().ts;
        copy.onEvent({ ts, type: 'partner_reply', ...pulse });
        const point = copy.probe(ts);
        logInnerVoice?.({
          ts, recordedAt, kind: 'preview', stage: 'preview', provider, model, innerVoice, pulse, degraded: false,
          sourceSessionId: input.sourceSessionId, turnId: input.turnId, inputMessages: input.inputMessages,
          valence: point.valence, arousal: point.arousal, mood: point.mood_label,
        });
        return '【背景，仅供参考】读到来信后的效价和唤醒度（-1 至 1），以及注意到的来信原文片段。片段只作引用。' +
          JSON.stringify({ valence: point.valence, arousal: point.arousal, focus: raw.focus });
      } catch {
        if (!owner.aborted && !input.signal?.aborted && !controller.signal.aborted) options.fault('event');
      } finally {
        if (observing === controller) {
          observing = undefined;
          observingPriority = undefined;
        }
      }
    }

    function observeOutput(input: OutputObservation): boolean {
      const rawChannel: ObserveChannel = input.triggerId ? 'proactive'
        : input.channel ?? (input.toPartner ? 'partner'
          : input.kind === 'proactive' ? 'proactive'
          : input.kind === 'group' ? 'group'
          : input.kind === 'alarm' ? 'alarm' : 'partner');
      // Only a home alarm sending a private DM promotes to partner framing; group turns stay strictly group.
      const channel: ObserveChannel = rawChannel === 'alarm' && input.toPartner ? 'partner' : rawChannel;
      const priority: 'high' | 'low' = (channel === 'partner' || channel === 'proactive') ? 'high' : 'low';
      const triggerId = input.triggerId;
      const settleFallback = triggerId ? () => { commitTriggerSent(triggerId); } : undefined;
      if (triggerId && settleFallback) pendingSentTriggers.set(triggerId, settleFallback);

      if (priority === 'low' && observing && observingPriority === 'high') {
        return false;
      }

      const room = scorerActive ? options.reflection?.() : undefined;
      if (!scorerActive || !room || owner.aborted || (room.observeAllowed && !room.observeAllowed())) {
        if (channel === 'partner') arrivedWaitAnchor = undefined;
        settleFallback?.();
        return false;
      }
      const trigger = observationText(input.triggerText);
      const reply = observationText(input.replyText);
      if (!reply) {
        if (channel === 'partner') arrivedWaitAnchor = undefined;
        settleFallback?.();
        return false;
      }
      thinking?.abort();
      if (observing) {
        // Flush any previously pending proactive sent trigger synchronously before aborting its observer.
        for (const [pendingId, flush] of [...pendingSentTriggers]) {
          if (pendingId !== triggerId) flush();
        }
        observing.abort();
      }
      const controller = new AbortController();
      observing = controller;
      observingPriority = priority;
      const call = AbortSignal.any([owner, controller.signal, AbortSignal.timeout(45_000)]);
      const revision = ledger.revision();
      const current = () => !call.aborted && ledger.revision() === revision
        && (triggerId ? pendingSentTriggers.has(triggerId) : !ledger.pending())
        && (!room.observeAllowed || room.observeAllowed());
      const nextTs = () => {
        const cur = now();
        const last = ledger.loadCheckpoint()?.anchor.lastEventTs;
        return last && Date.parse(last) > Date.parse(cur) ? last : cur;
      };
      const observeKind: ObserveTurnKind = channel === 'partner' ? 'chat' : channel;
      const lifeContext = channel === 'group' ? undefined : room.lifeContext?.();
      const defaultTrigger = rawChannel === 'alarm' && channel === 'partner' ? '（闹钟醒来后主动发消息）'
        : channel === 'partner' ? '（无文字）'
        : channel === 'proactive' ? '（主动唤醒）'
        : channel === 'group' ? '（群聊消息）' : '（闹钟/日程唤醒）';
      const prompt = buildObservePromptText({
        kind: observeKind,
        channel,
        triggerText: trigger || defaultTrigger,
        replyText: reply,
        ...(lifeContext ? { lifeContext } : {}),
        recentTurns: channel === 'group' ? undefined : input.recentTurns,
        maxTurns: options.observeContextTurns ?? 4,
      });
      const provider = input.provider || room.provider;
      const model = input.model || room.model;
      const inlineObserve = inlineScorer!.observeContract(observeKind);
      void (async () => {
        try {
          const controls = await resolvePrivateCallControls(room.host, provider, model, {
            preset: room.reasoningPreset?.observe ?? 'least',
            requestedMaxTokens: room.maxTokens?.observe,
            fallbackMaxTokens: 4096,
            signal: call,
          });
          if (!current()) return;
          const raw = await privateJson(
            room.host,
            {
              provider,
              model,
              sessionId: SessionId(room.sessionId ?? CFC_PRIVATE_SESSION_ID),
              signal: call,
              ...controls,
              system: room.identity(),
              messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
            },
            inlineObserve.instruction,
            inlineObserve.schema,
            current,
            room.spent,
          );
          if (!current()) return;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('Invalid observation payload');
          const rec = raw as Record<string, unknown>;
          const allowed = new Set<string>([...inlineObserve.required, 'expectsReply', 'expectLevel', 'expectReply', 'reachLevel', 'reachImpulse']);
          if (!Object.keys(rec).every(k => allowed.has(k))) throw new TypeError('Invalid observation keys');
          const rawVoice = typeof rec.innerVoice === 'string' ? [...rec.innerVoice.trim()].slice(0, 64).join('') : rec.innerVoice;
          const reachParsed = channel === 'group'
            ? { reachImpulse: 0, expectReply: 0, expectsReply: false, degraded: false }
            : inlineScorer!.parseReach(rec);
          const { innerVoice, expectsReply } = parseRole({
            reply: 'ok',
            innerVoice: rawVoice,
            expectsReply: reachParsed.expectsReply,
          });
          const recordedAt = currentTime().toISOString();
          const parsed = inlineScorer!.parsePulse(rec);
          const pulse = parsed.pulse;
          const scorerDegraded = parsed.degraded || (channel !== 'group' && reachParsed.degraded);
          if (scorerDegraded) options.fault('scorer');
          else options.healthy?.('scorer');
          if (!current()) return;
          const ts = nextTs();
          let loggedKind: 'chat' | 'alarm' | 'group' | 'expression' | 'followup' | 'recall' =
            channel === 'partner' ? 'chat' : channel === 'group' ? 'group' : 'alarm';
          if (triggerId) {
            const committed = commitTriggerSent(triggerId, {
              pulse,
              expectsReply,
              reachImpulse: reachParsed.reachImpulse,
              fromObserver: true,
            });
            if (!committed) return;
            loggedKind = committed.action;
            if (!scorerDegraded && reachParsed.reachImpulse >= 0.60) {
              lastWaitAnchor = { anchor: engine.dumpState(), ts, expectReply: reachParsed.reachImpulse };
            }
          } else if (channel === 'partner') {
            loggedKind = 'chat';
            const waited = arrivedWaitAnchor;
            arrivedWaitAnchor = undefined;
            const isModern = engine.isV43() || engine.isV42();
            const useHookType = isModern ? reachParsed.reachImpulse >= 0.9 : expectsReply;
            const event: AffectEventV3 = useHookType
              ? { ts, type: 'self_emotional_hook', ...pulse, expect_reply: reachParsed.reachImpulse, reach_impulse: reachParsed.reachImpulse }
              : { ts, type: 'partner_reply', ...pulse, expect_reply: reachParsed.reachImpulse, reach_impulse: reachParsed.reachImpulse };
            if (!ledger.recordObservation(owner, expectsReply ? ts : undefined, () => clock.event(owner, event))) return;
            if (!scorerDegraded) {
              if (waited && dream) {
                const gapMs = Date.parse(ts) - Date.parse(waited.ts);
                if (gapMs >= 45 * 60_000 && gapMs <= 6 * 3600_000 && pulse.pulse_v >= 0) {
                  const midTs = formatLocalTime(new Date(Date.parse(waited.ts) + 30 * 60_000), options.timeZone);
                  try {
                    dream.recordExperience({
                      source: 'rhythm-warm',
                      recordedAt: ts,
                      origin: { ts: midTs, anchor: waited.anchor },
                      target: {
                        expression: 0.20,
                        ...(engine.isV42() ? { expect: 0.42 } : {}),
                        valence: Math.max(0, Math.min(0.35, pulse.pulse_v * 0.4)),
                        arousal: Math.max(-0.35, Math.min(0, pulse.pulse_a * 0.5)),
                      },
                      weight: 1.0,
                    });
                  } catch { /* non-fatal experience capture */ }
                }
              }
              lastWaitAnchor = reachParsed.reachImpulse >= 0.60
                ? { anchor: engine.dumpState(), ts, expectReply: reachParsed.reachImpulse }
                : undefined;
            } else {
              lastWaitAnchor = undefined;
            }
          } else if (channel === 'group') {
            if (!clock.event(owner, { ts, type: 'group_chat', ...pulse, reach_impulse: 0, expect_reply: 0 })) return;
          } else {
            // Solo life alarm: v4.3 preserves active waiting via feat[6]=is_solo_or_group and supports solo high-reach sharing.
            const alarmEvent: AffectEventV3 = engine.isV43()
              ? { ts, type: 'schedule_reminder', ...pulse, reach_impulse: reachParsed.reachImpulse }
              : { ts, type: 'schedule_reminder', ...pulse };
            if (!clock.event(owner, alarmEvent)) return;
          }
          const after = clock.snapshot().afterEvent;
          if (after) trail.event(after, loggedKind);
          logInnerVoice?.({
            ts, recordedAt, kind: loggedKind, stage: 'committed', provider, model, innerVoice,
            sourceSessionId: input.sourceSessionId, turnId: input.turnId,
            inputMessages: input.inputMessages, replyMessage: input.replyMessage,
            degraded: scorerDegraded,
            expectsReply: channel === 'group' ? false : expectsReply,
            expectReply: channel === 'group' ? 0 : reachParsed.reachImpulse,
            pulse,
            ...(after && { valence: after.valence, arousal: after.arousal, mood: after.mood_label }),
          });
          options.healthy?.('event');
        } catch {
          if (!owner.aborted && !controller.signal.aborted) {
            options.fault('event');
          }
        } finally {
          if (triggerId && pendingSentTriggers.has(triggerId)) {
            try { pendingSentTriggers.get(triggerId)?.(); } catch { options.fault('delivery'); }
          }
          if (channel === 'partner' && observing === controller && !controller.signal.aborted) {
            arrivedWaitAnchor = undefined;
          }
          if (observing === controller) {
            observing = undefined;
            observingPriority = undefined;
          }
        }
      })();
      return true;
    }

    async function think(point: Point, signal: AbortSignal) {
      const controller = new AbortController();
      thinking = controller;
      const call = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(90_000)]);
      const revision = ledger.revision();
      let release: (() => void) | undefined;
      try {
        const room = options.reflection?.();
        if (!scorerActive || !room) return;
        if (room.begin) {
          release = room.begin(call);
          if (!release) return;
        }
        const current = () => !call.aborted && ledger.revision() === revision && !ledger.pending();
        const anchor = engine.dumpState();
        const excluded = new Set([...anchor.deliveredClueIds, ...(anchor.reflectedRefs ?? [])]);
        const recent = renderThoughts(clock.recentThoughts(), id => !!room.excerpt(id));
        const result = await abortable(reflect(room, point, call, current, excluded, recent, inlineScorer, {
          lastEventTs: anchor.lastEventTs,
          afterEvent: clock.snapshot().afterEvent,
          includeRhythm: options.moodPrompt,
        }), call);
        if (!current() || !room.allowed()) return;
        const recordedAt = currentTime().toISOString();
        if (!result.inlinePulse) throw new Error('Missing inline reflection pulse');
        const pulse: AffectPulse = result.inlinePulse;
        if (result.pulseDegraded) options.fault('scorer');
        else options.healthy?.('scorer');
        if (!current() || !room.allowed() || result.memoryRefs.some(id => !room.excerpt(id))) return;
        const sample = clock.sample();
        if (sample.blocked_by ||
            (result.ref && result.ref === anchor.activeClueId && anchor.activeClueExpiresTs &&
              Date.parse(sample.ts) >= Date.parse(anchor.activeClueExpiresTs))) return;
        if (!clock.reflect(signal, { type: 'reflected', ts: sample.ts, clue_id: result.ref, ...pulse },
          { summary: result.summary, memoryRefs: result.memoryRefs })) return;
        if (!result.pulseDegraded && dream && anchor.h) {
          const share = pulse.clue_urgency ?? 0;
          const wasWaiting = Boolean(lastWaitAnchor || ledger.waitingSince());
          try {
            dream.recordExperience({
              source: 'reflection',
              recordedAt: sample.ts,
              origin: { ts: sample.ts, anchor },
              target: {
                valence: pulse.pulse_v,
                arousal: pulse.pulse_a,
                ...(share <= 0.05 ? { expression: 0.15, ...(wasWaiting ? { expect: 0.15 } : {}) } : {}),
                ...(share >= 0.45 ? { expression: 0.72 } : {}),
              },
              weight: 1.0,
            });
          } catch { /* non-fatal experience capture */ }
        }
        const after = clock.snapshot().afterEvent;
        if (after) trail.event(after, 'reflection');
        logInnerVoice?.({
          ts: sample.ts, triggeredAt: point.ts, recordedAt, kind: 'reflection', stage: 'committed',
          provider: room.provider, model: room.model,
          innerVoice: result.innerVoice, ref: result.ref, memoryRefs: result.memoryRefs, pulse,
          reflectionCalls: result.reflectionCalls, degraded: result.pulseDegraded,
          ...(after && { valence: after.valence, arousal: after.arousal, mood: after.mood_label }),
        });
        options.healthy?.('reflection');
      } catch {
        if (!signal.aborted && !controller.signal.aborted) options.fault('reflection');
      } finally {
        if (thinking === controller) thinking = undefined;
        release?.();
      }
    }

    function pendingThoughtBlock() {
      const room = scorerActive ? options.reflection?.() : undefined;
      if (!room) return;
      const entries = clock.pendingThoughts().filter(entry => entry.memoryRefs.every(id => !!room.excerpt(id)));
      const text = renderThoughts(entries, id => !!room.excerpt(id));
      return text ? { text, createdAts: entries.map(entry => entry.createdAt) } : undefined;
    }

    function claim(point: ActivePoint, signal: AbortSignal): boolean {
      const room = scorerActive ? options.proactive?.() : undefined;
      const waitingSince = ledger.waitingSince();
      if (thinking || !room || !room.allow(false) || (point.action === 'followup' && point.reply_expectation === undefined && !waitingSince)) return false;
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
          let moment: Moment;
          if (attempt.origin.action === 'expression') {
            const fromReflection = Boolean(attempt.origin.reflection_ts);
            const lastTs = attempt.originAnchor?.lastEventTs;
            const gapMs = lastTs ? Math.max(0, Date.parse(attempt.origin.ts) - Date.parse(lastTs)) : undefined;
            moment = {
              kind: 'expression',
              excerpt: clue ? options.reflection?.()?.excerpt(clue) : undefined,
              waitingSince: waitingSince ? Date.parse(waitingSince) : undefined,
              ...(gapMs !== undefined ? { gapMs } : {}),
              fromReflection,
            };
          } else if (attempt.origin.action === 'recall') {
            if (!clue) throw new Error('Missing recall cue');
            moment = { kind: 'recall', clueId: clue, excerpt: options.clue?.(clue) ?? '' };
          } else {
            moment = { kind: 'followup', waitingSince: waitingSince ? Date.parse(waitingSince) : undefined };
          }
          const pending = pendingThoughtBlock();
          const prompt = [pending?.text, renderMood(attempt.origin, {
            now: Date.parse(attempt.origin.ts),
            moment,
            afterEvent: referenceAtClaim,
            calibration: inlineScorer?.calibration,
            includeRhythm: options.moodPrompt,
          })].filter(Boolean).join('\n\n');
          if (ledger.stillCurrent(attempt.id, signal) && room.enqueue(attempt.triggerId, prompt)) {
            if (pending) triggerThoughts.set(attempt.triggerId, pending.createdAts);
            return;
          }
        } catch { options.fault('delivery'); }
        try { ledger.cancelBeforeDispatch(attempt.id, signal, apply); } catch { options.fault('delivery'); }
        active.delete(attempt.triggerId); reservations.delete(attempt.turnId); triggerThoughts.delete(attempt.triggerId);
      });
      return true;
    }

    function startTrigger(triggerId: string): boolean {
      if (!active.has(triggerId)) return false;
      const consumed = triggerThoughts.get(triggerId);
      triggerThoughts.delete(triggerId);
      if (consumed?.length) try { clock.consumeThoughts(consumed); } catch { options.fault('clock'); }
      return true;
    }

    function recordProactiveExperience(attempt: Reservation, finalStatus: 'sent' | 'silent'): void {
      if ((attempt.origin.action !== 'followup' && attempt.origin.action !== 'expression') || !attempt.originAnchor || !dream) return;
      try {
        dream.recordExperience({
          source: finalStatus === 'sent' ? 'proactive-sent' : 'proactive-silent',
          recordedAt: now(),
          origin: { ts: attempt.origin.ts, anchor: attempt.originAnchor },
          target: finalStatus === 'sent'
            ? { expression: 0.80 }
            : {
                expression: 0.14,
                ...(attempt.origin.action === 'followup' ? { expect: 0.15 } : {}),
              },
          weight: 1.2,
        });
      } catch { /* non-fatal experience capture */ }
    }

    function commitTriggerSent(
      triggerId: string,
      observed?: { pulse?: AffectPulse; expectsReply?: boolean; reachImpulse?: number; fromObserver?: boolean },
    ): { action: 'expression' | 'followup' | 'recall' } | undefined {
      pendingSentTriggers.delete(triggerId);
      const entry = active.get(triggerId);
      if (!entry) return undefined;
      const { attempt } = entry;
      active.delete(triggerId); reservations.delete(attempt.turnId); triggerThoughts.delete(attempt.triggerId);
      if (owner.aborted) return undefined;
      const turn: Turn = attempt.origin.action === 'recall'
        ? { ...attempt, kind: 'recall', clueId: attempt.origin.clue_id!, origin: attempt.origin }
        : { ...attempt, kind: attempt.origin.action, origin: attempt.origin };
      const route: DeliveryRoute = { channel: 'room', target: attempt.homeSessionId, transportId: `turn:${attempt.turnId}` };
      const applyCommit = observed?.fromObserver
        ? (ev: AffectEventV3) => { thinking?.abort(); return clock.event(owner, ev); }
        : apply;
      settlingSent.add(attempt.triggerId);
      try {
        if (ledger.prepare(turn, {
          visible: 'sent',
          expectsReply: observed?.expectsReply ?? false,
          expectReply: observed?.reachImpulse ?? 0,
          ...(observed?.pulse ? { pulse: observed.pulse } : {}),
        }, attempt.id) && ledger.beginDispatch(attempt.id, route, owner)) {
          const settled = ledger.receive({ id: attempt.id, ...route, status: 'sent', ts: now() }, owner, applyCommit);
          if (settled === 'committed') {
            recordProactiveExperience(attempt, 'sent');
            return { action: attempt.origin.action };
          }
        } else {
          ledger.cancelBeforeDispatch(attempt.id, owner, applyCommit);
        }
      } finally {
        settlingSent.delete(attempt.triggerId);
      }
      return undefined;
    }

    function flushPendingSentTriggers(): void {
      for (const flush of [...pendingSentTriggers.values()]) {
        try { flush(); } catch { options.fault('delivery'); }
      }
    }

    function settleTrigger(triggerId: string, outcome: 'sent' | 'silent' | 'cancelled'): void {
      pendingSentTriggers.delete(triggerId);
      if (outcome === 'sent') {
        commitTriggerSent(triggerId);
        return;
      }
      const entry = active.get(triggerId);
      if (!entry) return;
      const { attempt } = entry;
      active.delete(triggerId); reservations.delete(attempt.turnId); triggerThoughts.delete(triggerId);
      if (outcome === 'cancelled' || owner.aborted) {
        ledger.cancelBeforeDispatch(attempt.id, owner, apply);
        return;
      }
      const turn: Turn = attempt.origin.action === 'recall'
        ? { ...attempt, kind: 'recall', clueId: attempt.origin.clue_id!, origin: attempt.origin }
        : { ...attempt, kind: attempt.origin.action, origin: attempt.origin };
      if (ledger.prepare(turn, { visible: null, expectsReply: false }, attempt.id)) {
        const settled = ledger.finishSilent(attempt.id, owner, apply);
        if (settled === 'committed') recordProactiveExperience(attempt, 'silent');
      } else {
        ledger.cancelBeforeDispatch(attempt.id, owner, apply);
      }
    }

    function cancelTrigger(triggerId: string) {
      settleTrigger(triggerId, 'cancelled');
    }
    const onPartnerArrived = (busy = false) => {
      if (busy) {
        lastWaitAnchor = undefined;
        arrivedWaitAnchor = undefined;
        return;
      }
      if (lastWaitAnchor) {
        arrivedWaitAnchor = lastWaitAnchor;
        lastWaitAnchor = undefined;
      }
    };
    return { engine, clock, ledger, owner, apply, startTrigger, settleTrigger, cancelTrigger, flushPendingSentTriggers, dream,
      pendingThoughtBlock, previewInput, observeOutput, onPartnerArrived,
      calibration: inlineScorer?.calibration,
      lastCrossGapNoticed: () => lastCrossGapNoticedEventTs,
      markCrossGapNoticed: (ts: string) => { lastCrossGapNoticedEventTs = ts; },
      interrupt: () => { thinking?.abort(); observing?.abort(); observingPriority = undefined; } };
  }

  return {
    start() {
      if (run) return run.owner;
      try { run = startRun(); return run.owner; } catch { options.fault('start'); }
    },
    stop() {
      const current = run;
      run = undefined;
      try { current?.flushPendingSentTriggers(); } catch { options.fault('delivery'); }
      try { current?.clock.stop(); } catch { options.fault('stop'); }
    },
    partnerArrived(busy = false) {
      run?.flushPendingSentTriggers();
      run?.interrupt();
      run?.onPartnerArrived(busy);
      try { if (run) return run.ledger.partnerArrived(run.owner, () => run!.clock.partnerArrived(run!.owner, busy)); }
      catch { options.fault('event'); }
      return false;
    },
    event(owner: AbortSignal, event: AffectEventV3) {
      try { if (run?.owner === owner) return run.apply(event); }
      catch { options.fault('event'); }
      return false;
    },
    moodNotice(kind: 'chat' | 'alarm') {
      if (!run || options.observeOnly) return;
      try {
        const pending = run.pendingThoughtBlock();
        const nowMs = Date.parse(now());
        let crossGap: { text: string; eventTs: string } | undefined;
        if (kind === 'chat' && options.moodPrompt) {
          const lastEventTs = run.ledger.loadCheckpoint()?.anchor.lastEventTs;
          const gapMs = lastEventTs ? nowMs - Date.parse(lastEventTs) : NaN;
          if (lastEventTs && lastEventTs !== run.lastCrossGapNoticed() && Number.isFinite(gapMs) && gapMs >= CHAT_INERTIA_MIN_GAP_MS) {
            const inertia = renderMood(run.clock.sample(), {
              now: nowMs,
              moment: { kind: 'chat', gapMs },
              afterEvent: run.clock.snapshot().afterEvent,
              calibration: run.calibration,
              includeRhythm: true,
            });
            if (inertia) crossGap = { text: inertia, eventTs: lastEventTs };
          }
        }
        const alarmMood = kind === 'alarm' && options.moodPrompt
          ? renderMood(run.clock.sample(), {
              now: nowMs,
              moment: { kind: 'alarm' },
              afterEvent: run.clock.snapshot().afterEvent,
              calibration: run.calibration,
              includeRhythm: true,
            }) || undefined
          : undefined;
        const text = [pending?.text, crossGap?.text, alarmMood].filter(Boolean).join('\n\n');
        if (!text) return;
        const currentRun = run;
        const needConsume = Boolean(pending || crossGap);
        return {
          text,
          ...(needConsume ? {
            consume: () => {
              if (pending) {
                try { currentRun.clock.consumeThoughts(pending.createdAts); } catch { options.fault('clock'); }
              }
              if (crossGap) currentRun.markCrossGapNoticed(crossGap.eventTs);
            },
          } : {}),
        };
      } catch { options.fault('sample'); }
    },
    async previewInput(input: PreviewInput) {
      try { return await run?.previewInput(input); } catch { options.fault('event'); }
    },
    observeOutput(input: OutputObservation) {
      if (!run || options.observeOnly) {
        if (input.triggerId) try { run?.settleTrigger(input.triggerId, 'sent'); } catch { options.fault('delivery'); }
        return false;
      }
      try { return run.observeOutput(input); } catch {
        if (input.triggerId) try { run.settleTrigger(input.triggerId, 'sent'); } catch { options.fault('delivery'); }
        options.fault('event');
        return false;
      }
    },
    startTrigger(id: string) { try { return run?.startTrigger(id) ?? false; } catch { options.fault('delivery'); return false; } },
    settleTrigger(id: string, outcome: 'sent' | 'silent' | 'cancelled') { try { run?.settleTrigger(id, outcome); } catch { options.fault('delivery'); } },
    cancelTrigger(id: string) { try { run?.cancelTrigger(id); } catch { options.fault('delivery'); } },
    seedClue(id: string, expiresMinutes: number) {
      try {
        if (!run || !options.inlineScorer || !options.proactive || !options.clue?.(id)) return false;
        const anchor = run.ledger.loadCheckpoint()?.anchor;
        if (anchor?.activeClueId === id && Date.parse(anchor.activeClueExpiresTs ?? '') > Date.parse(now()) ||
            anchor?.reflectedRefs?.includes(id) || anchor?.deliveredClueIds.includes(id) || run.ledger.clueDelivered(id)) return false;
        const expires = new Date(Date.parse(now()) + expiresMinutes * 60_000);
        return run.apply({ type: 'memory_fragment_spark', ts: now(), clue_id: id,
          expires_ts: formatLocalTime(expires, options.timeZone) });
      } catch { options.fault('event'); return false; }
    },
    rollbackDream() {
      try { return !!(run?.dream && options.dreamIdle?.() && run.dream.rollback(run.owner)); }
      catch { options.fault('dream'); return false; }
    },
    resetDream() {
      try { return !!(run?.dream && options.dreamIdle?.() && run.dream.reset(run.owner)); }
      catch { options.fault('dream'); return false; }
    },
    dreamStatus(): DreamStatus | undefined {
      try { return run?.dream?.status(now()); }
      catch { return undefined; }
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
      if (next.expression !== undefined && !validCfcThreshold(next.expression)) throw new RangeError('表达阈值必须在 0.05 到 0.95 之间');
      if (next.recall !== undefined) currentThresholds.recall = next.recall;
      const expression = next.expression ?? next.followup;
      if (expression !== undefined) currentThresholds.expression = expression;
      run?.engine.setThresholds(next);
    },
    setSleepWindow(window: [string, string]) {
      currentSleepWindow = [window[0], window[1]];
      run?.engine.setSleepWindow(currentSleepWindow);
    },
    quarantinedCount: () => run?.ledger.quarantinedCount() ?? 0,
    clearQuarantined(id?: string) {
      try {
        const cleared = run?.ledger.clearQuarantined(id) ?? 0;
        if (cleared > 0) options.healthy?.('delivery');
        return cleared;
      } catch { options.fault('delivery'); return 0; }
    },
    trail: () => trail.list(Date.parse(now())),
    snapshot: () => run?.clock.snapshot() ?? { running: false },
  };
}
export type WorldCfc = ReturnType<typeof createWorldCfc>;
