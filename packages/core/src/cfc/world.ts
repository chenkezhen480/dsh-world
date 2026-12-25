import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { conversationTurnId } from '../archive.ts';
import { createVoiceArchive, type VoiceSource } from './voiceArchive.ts';
import { abortable } from '../abortable.ts';
import { writePrivateFile } from '../life/lifeStore.ts';
import { formatLocalTime } from '../timeContext.ts';
import type { AffectPulse } from './backends.ts';
import { createCfcDeliveryLedger, type CfcDeliveryState, type DeliveryRoute, type DeliveryAck, type Reservation } from './delivery.ts';
import { createCfcDream, normalizeDreamState, type DreamState, type DreamStatus, type DreamEvidence, type DreamFeedback } from './dream.ts';
import { resolveAdapterDelta, validDreamVersion, type DreamVersion } from './dreamTrainer.ts';
import { validCfcThreshold, type AffectEventV3, type CfcState, type CfcThresholds } from './engine.ts';
import { previewContract, observationText, buildObservePromptText, type InlineAffectScorer, type RecentPrivateTurn } from './inlineScorer.ts';
import { createWorldClock, type ActivePoint, type Checkpoint, type Point } from './lifecycle.ts';
import { reflect, type ReflectionRoom } from './reflection.ts';
import { renderMood, renderThoughts, type Moment } from './mood.ts';
import { createNativeCfcChat, contentDigest } from './nativeChat.ts';
import { SessionId } from '@deepseek-ai/dsh-session';
import { CFC_PRIVATE_SESSION_ID, privateJson, resolvePrivateCallControls, type CfcRoleContract, type CfcRoleOutput, type ReasoningPreset } from './privateOutput.ts';
import { createCfcSdk } from './sdk.ts';
import { createCfcTrail, readTrailSeed } from './trail.ts';
import { parseRole, type Prepared, type Turn } from './turn.ts';

export type CfcFaultSlot = 'clock' | 'start' | 'stop' | 'event' | 'sample' | 'scorer' | 'delivery' | 'recovery' | 'dream' | 'reflection' | 'voiceArchive';
const CHAT_INERTIA_MIN_GAP_MS = 2 * 3_600_000;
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
  /** Staged reasoning preset for proactive turns ('inherit' keeps live Agent session effort). */
  proactiveReasoningPreset?: ReasoningPreset;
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
type RoomInput = { homeSessionId: string; turn: number; userText?: string; triggerId?: string; current(): boolean };
export interface OutputObservation extends VoiceSource {
  kind: 'chat' | 'alarm';
  triggerText: string;
  replyText: string;
  recentTurns?: readonly RecentPrivateTurn[];
  provider?: string;
  model?: string;
}

type PreviewInput = Omit<OutputObservation, 'kind' | 'replyText'> & { signal?: AbortSignal };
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
    const visible = new Map<string, DeliveryRoute>();
    const outbound = new Map<string, { outlet: CfcOutlet; text: string; permitted: () => boolean }>();
    const proactiveMeta = new Map<string, {
      action: 'followup' | 'expression';
      originTs: string;
      originAnchor?: CfcState;
      pulse?: AffectPulse;
      expectReply?: number;
      degraded?: boolean;
    }>();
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
        const room = active.get(attempt.triggerId)?.room ?? options.proactive?.();
        return !!room && room.homeSessionId === attempt.homeSessionId && room.allow(stage === 'dispatch');
      },
      authorizeClue: (id, at) => {
        const anchor = ledger.loadCheckpoint()?.anchor;
        return !!anchor && anchor.activeClueId === id && !!anchor.activeClueExpiresTs
          && Date.parse(anchor.activeClueExpiresTs) > Date.parse(at) && !anchor.deliveredClueIds.includes(id) && !!options.clue?.(id);
      },
      authorizeExpression(point) {
        if (!point.reflection_ts && point.reply_expectation !== undefined) return point.clue_id === null;
        const thought = ledger.loadCheckpoint()?.anchor.thought;
        return !!thought && thought.ts === point.reflection_ts && thought.ref === point.clue_id &&
          (!thought.ref || !!options.reflection?.()?.excerpt(thought.ref));
      },
      authorizeRoute: (route, binding) => {
        if (route.channel === 'room') return route.target === binding.homeSessionId;
        return [...active.values()].some(({ attempt, room }) => attempt.turnId === binding.turnId
          && room.outlet?.channel === route.channel && room.outlet?.target === route.target);
      },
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
        if (observing === controller) observing = undefined;
      }
    }

    function observeOutput(input: OutputObservation): boolean {
      const room = scorerActive ? options.reflection?.() : undefined;
      if (!scorerActive || !room || owner.aborted) {
        if (input.kind === 'chat') arrivedWaitAnchor = undefined;
        return false;
      }
      if (room.observeAllowed && !room.observeAllowed()) {
        if (input.kind === 'chat') arrivedWaitAnchor = undefined;
        return false;
      }
      const trigger = observationText(input.triggerText);
      const reply = observationText(input.replyText);
      if (!reply) {
        if (input.kind === 'chat') arrivedWaitAnchor = undefined;
        return false;
      }
      thinking?.abort();
      observing?.abort();
      const controller = new AbortController();
      observing = controller;
      const call = AbortSignal.any([owner, controller.signal, AbortSignal.timeout(45_000)]);
      const revision = ledger.revision();
      const current = () => !call.aborted && ledger.revision() === revision && !ledger.pending()
        && (!room.observeAllowed || room.observeAllowed());
      const nextTs = () => {
        const cur = now();
        const last = ledger.loadCheckpoint()?.anchor.lastEventTs;
        return last && Date.parse(last) > Date.parse(cur) ? last : cur;
      };
      const prompt = buildObservePromptText({
        kind: input.kind,
        triggerText: trigger || (input.kind === 'chat' ? '（无文字）' : '（闹钟/日程唤醒）'),
        replyText: reply,
        recentTurns: input.recentTurns,
        maxTurns: options.observeContextTurns ?? 4,
      });
      const provider = input.provider || room.provider;
      const model = input.model || room.model;
      const inlineObserve = inlineScorer!.observeContract(input.kind);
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
          const allowed = new Set<string>([...inlineObserve.required, ...(input.kind === 'chat' ? ['expectsReply'] : [])]);
          if (!Object.keys(rec).every(k => allowed.has(k))) throw new TypeError('Invalid observation keys');
          const rawVoice = typeof rec.innerVoice === 'string' ? [...rec.innerVoice.trim()].slice(0, 64).join('') : rec.innerVoice;
          const expParsed = input.kind === 'chat'
            ? inlineScorer!.parseExpect(rec)
            : { expectReply: 0, expectsReply: false, degraded: false };
          const { innerVoice, expectsReply } = parseRole({
            reply: 'ok',
            innerVoice: rawVoice,
            expectsReply: expParsed.expectsReply,
          });
          const recordedAt = currentTime().toISOString();
          const parsed = inlineScorer!.parsePulse(rec);
          const pulse = parsed.pulse;
          const scorerDegraded = parsed.degraded || expParsed.degraded;
          if (scorerDegraded) options.fault('scorer');
          else options.healthy?.('scorer');
          if (!current()) return;
          const ts = nextTs();
          if (input.kind === 'alarm') {
            if (!clock.event(owner, { ts, type: 'schedule_reminder', ...pulse })) return;
          } else {
            const waited = arrivedWaitAnchor;
            arrivedWaitAnchor = undefined;
            const isV42 = clock.snapshot().current?.reply_expectation !== undefined;
            const useHookType = isV42 ? expParsed.expectReply >= 0.9 : expectsReply;
            const event: AffectEventV3 = useHookType
              ? { ts, type: 'self_emotional_hook', ...pulse, expect_reply: expParsed.expectReply }
              : { ts, type: 'partner_reply', ...pulse, expect_reply: expParsed.expectReply };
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
                        expect: 0.42,
                        valence: Math.max(0, Math.min(0.35, pulse.pulse_v * 0.4)),
                        arousal: Math.max(-0.35, Math.min(0, pulse.pulse_a * 0.5)),
                      },
                      weight: 1.0,
                    });
                  } catch { /* non-fatal experience capture */ }
                }
              }
              lastWaitAnchor = expParsed.expectReply >= 0.60
                ? { anchor: engine.dumpState(), ts, expectReply: expParsed.expectReply }
                : undefined;
            } else {
              lastWaitAnchor = undefined;
            }
          }
          const after = clock.snapshot().afterEvent;
          if (after) trail.event(after, input.kind);
          logInnerVoice?.({
            ts, recordedAt, kind: input.kind, stage: 'committed', provider, model, innerVoice,
            sourceSessionId: input.sourceSessionId, turnId: input.turnId,
            inputMessages: input.inputMessages, replyMessage: input.replyMessage,
            degraded: scorerDegraded,
            expectsReply: input.kind === 'chat' ? expectsReply : false,
            ...(input.kind === 'chat' ? { expectReply: expParsed.expectReply } : {}),
            pulse,
            ...(after && { valence: after.valence, arousal: after.arousal, mood: after.mood_label }),
          });
          options.healthy?.('event');
        } catch {
          if (!owner.aborted && !controller.signal.aborted) {
            options.fault('event');
          }
        } finally {
          if (input.kind === 'chat' && observing === controller && !controller.signal.aborted) {
            arrivedWaitAnchor = undefined;
          }
          if (observing === controller) observing = undefined;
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
            moment = { kind: 'expression', excerpt: clue ? options.reflection?.()?.excerpt(clue) : undefined,
              waitingSince: waitingSince ? Date.parse(waitingSince) : undefined };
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

    const native = scorerActive ? createNativeCfcChat({
      async prepare(turn, raw) {
        if (turn.kind !== 'chat' && (!turn.triggerId || turn.origin.action !== turn.kind || turn.origin.blocked_by ||
            (turn.kind === 'recall' && (!turn.clueId || turn.origin.clue_id !== turn.clueId)))) {
          throw new Error('交接与推演点不匹配');
        }
        const parsed: CfcRoleOutput = (raw && typeof raw === 'object' && 'pulse' in (raw as Record<string, unknown>))
          ? (raw as CfcRoleOutput)
          : inlineScorer!.roleContract.parse(raw);
        const expectsReply = turn.kind === 'chat' && turn.intent ? false : parsed.expectsReply;
        const expectReply = turn.kind === 'chat' && turn.intent ? 0 : (parsed.expectReply ?? (parsed.expectsReply ? 0.65 : 0));
        if (parsed.pulseDegraded) options.fault('scorer');
        else if (parsed.reply !== null) options.healthy?.('scorer');
        return {
          visible: parsed.reply,
          feeling: parsed.innerVoice, degraded: parsed.pulseDegraded,
          expectsReply,
          expectReply,
          ...(parsed.reply !== null && parsed.pulse ? { pulse: { pulse_v: parsed.pulse.pulse_v, pulse_a: parsed.pulse.pulse_a } } : {}),
        };
      },
      capture: logInnerVoice && ((turn, position, prepared) => {
        const timestamp = currentTime();
        const { feeling, pulse, expectsReply, expectReply, degraded } = prepared;
        const silent = prepared.visible === null;
        const sourceSessionId = turn.homeSessionId;
        const kind = turn.kind;
        const triggeredAt = turn.kind === 'chat' ? undefined : turn.origin.ts;
        // A decision is distinct from an external delivery receipt. Never serialize the reply body.
        return replyMessage => logInnerVoice({
          ts: formatLocalTime(timestamp, options.timeZone), recordedAt: timestamp.toISOString(), triggeredAt,
          kind, stage: 'decision', sourceSessionId, turnId: conversationTurnId(sourceSessionId, position), replyMessage,
          innerVoice: feeling, pulse, expectsReply, ...(expectReply !== undefined ? { expectReply } : {}), silent, degraded,
        });
      }),
      stage(turn, prepared, position) {
        const id = reservations.get(turn.turnId);
        const complete: Turn = turn.kind === 'chat' ? { ...turn, userText: '' } : turn;
        if (!id || !ledger.prepare(complete, prepared, id)) throw new Error('CfC role turn not available to stage');
        if (turn.kind === 'followup' || turn.kind === 'expression') {
          const wakeEntry = active.get(id);
          proactiveMeta.set(id, {
            action: turn.kind,
            originTs: turn.origin.ts,
            originAnchor: wakeEntry?.attempt.originAnchor,
            pulse: prepared.pulse,
            expectReply: prepared.expectReply,
            degraded: prepared.degraded,
          });
        }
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
        const recordProactiveExp = (finalStatus: 'sent' | 'silent') => {
          const meta = proactiveMeta.get(id);
          proactiveMeta.delete(id);
          if (!meta || meta.degraded || !meta.originAnchor || !dream) return;
          try {
            dream.recordExperience({
              source: finalStatus === 'sent' ? 'proactive-sent' : 'proactive-silent',
              recordedAt: now(),
              origin: { ts: meta.originTs, anchor: meta.originAnchor },
              target: finalStatus === 'sent'
                ? {
                    expression: 0.80,
                    ...(meta.pulse ? { valence: meta.pulse.pulse_v, arousal: meta.pulse.pulse_a } : {}),
                    ...(meta.action === 'followup' && meta.expectReply !== undefined ? { expect: Math.max(0.05, Math.min(0.90, meta.expectReply)) } : {}),
                  }
                : {
                    expression: 0.14,
                    ...(meta.action === 'followup' ? { expect: 0.15 } : {}),
                    ...(meta.pulse ? { valence: meta.pulse.pulse_v, arousal: meta.pulse.pulse_a } : {}),
                  },
              weight: 1.2,
            });
          } catch { /* non-fatal experience capture */ }
        };
        if (route && status !== 'silent') {
          const acknowledge = (outcome: Confirmed) => {
            const ack = { id, ...route, status: outcome, ts: now() };
            if (owner.aborted) { rememberAck(ack); proactiveMeta.delete(id); return; }
            if (outcome !== 'unknown') pendingAcks.set(id, ack);
            const settled = ledger.receive(ack, owner, apply);
            if (settled !== 'hold') {
              pendingAcks.delete(id);
              if (settled === 'committed' && outcome === 'sent') recordProactiveExp('sent');
              else proactiveMeta.delete(id);
            }
          };
          if (external && status === 'sent') {
            void Promise.resolve().then(() => owner.aborted || !external.permitted() ? 'cancelled' as const
              : external.outlet.send(route, external.text, owner)).then(acknowledge, () => acknowledge('unknown'))
              .catch(() => options.fault('delivery'));
          } else acknowledge(status);
        } else if (status === 'silent') {
          if (ledger.finishSilent(id, owner, apply) === 'committed') recordProactiveExp('silent');
          else proactiveMeta.delete(id);
        } else {
          proactiveMeta.delete(id);
          ledger.cancelBeforeDispatch(id, owner, apply);
        }
      },
    }) : undefined;

    function reserveRoom(input: RoomInput) {
      if (!native || owner.aborted || !input.current() || native.busy(input.homeSessionId)) return;
      const entry = input.triggerId ? active.get(input.triggerId) : undefined;
      const scope = input.triggerId
        ? entry?.attempt
        : input.userText && ledger.reserveChat({ homeSessionId: input.homeSessionId, conversationId: input.homeSessionId,
          turnId: conversationTurnId(input.homeSessionId, input.turn) }, owner);
      if (!scope || scope.homeSessionId !== input.homeSessionId || scope.revision !== ledger.revision()) return;
      const turn: Turn = entry
        ? entry.attempt.origin.action === 'recall'
          ? { ...entry.attempt, kind: 'recall', clueId: entry.attempt.origin.clue_id!, origin: entry.attempt.origin }
          : { ...entry.attempt, kind: entry.attempt.origin.action, origin: entry.attempt.origin }
        : { ...scope, kind: 'chat', userText: input.userText! };
      const valid = () => input.current() && scope.revision === ledger.revision()
        && (!entry || entry.room.allow(true));
      reservations.set(scope.turnId, scope.id);
      const reserved = native.reserve(turn, input.turn, owner, valid, scope.id);
      if (!reserved) {
        ledger.cancelBeforeDispatch(scope.id, owner, apply);
        reservations.delete(scope.turnId); active.delete(scope.id); triggerThoughts.delete(scope.id);
      } else if (input.triggerId) {
        const consumed = triggerThoughts.get(input.triggerId);
        triggerThoughts.delete(input.triggerId);
        if (consumed?.length) try { clock.consumeThoughts(consumed); } catch { options.fault('clock'); }
      }
      return reserved;
    }

    function cancelTrigger(triggerId: string) {
      const attempt = active.get(triggerId)?.attempt;
      if (!attempt) return;
      proactiveMeta.delete(attempt.id);
      ledger.cancelBeforeDispatch(attempt.id, owner, apply);
      active.delete(triggerId); reservations.delete(attempt.turnId); triggerThoughts.delete(triggerId);
    }
    function channelReceipt(channel: 'qq' | 'wechat', transportId: string, target: string, status: Confirmed) {
      const route = ledger.routeForTransport(channel, transportId);
      if (!route || route.target !== target) return false;
      const ack = { ...route, status, ts: now() };
      if (status !== 'unknown') pendingAcks.set(route.id, ack);
      const settled = ledger.receive(ack, owner, apply);
      if (settled !== 'hold') {
        pendingAcks.delete(route.id);
        const meta = proactiveMeta.get(route.id);
        proactiveMeta.delete(route.id);
        if (settled === 'committed' && status === 'sent' && meta && !meta.degraded && meta.originAnchor && dream) {
          try {
            dream.recordExperience({
              source: 'proactive-sent',
              recordedAt: now(),
              origin: { ts: meta.originTs, anchor: meta.originAnchor },
              target: {
                expression: 0.80,
                ...(meta.pulse ? { valence: meta.pulse.pulse_v, arousal: meta.pulse.pulse_a } : {}),
                ...(meta.action === 'followup' && meta.expectReply !== undefined ? { expect: Math.max(0.05, Math.min(0.90, meta.expectReply)) } : {}),
              },
              weight: 1.2,
            });
          } catch { /* non-fatal experience capture */ }
        }
      }
      return true;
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
    return { engine, clock, ledger, owner, apply, native, reserveRoom, cancelTrigger, dream, channelReceipt,
      pendingThoughtBlock, previewInput, observeOutput, onPartnerArrived,
      calibration: inlineScorer?.calibration,
      lastCrossGapNoticed: () => lastCrossGapNoticedEventTs,
      markCrossGapNoticed: (ts: string) => { lastCrossGapNoticedEventTs = ts; },
      interrupt: () => { thinking?.abort(); observing?.abort(); } };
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
      finally { if (current?.native) current.native.clear(); }
    },
    partnerArrived(busy = false) {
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
    roomEvent(session: string, event: SessionEvent) {
      try { if (run?.native) run.native.event(session, event); } catch { options.fault('delivery'); }
    },
    async previewInput(input: PreviewInput) {
      try { return await run?.previewInput(input); } catch { options.fault('event'); }
    },
    observeOutput(input: OutputObservation) {
      if (!run || options.observeOnly) return false;
      try { return run.observeOutput(input); } catch { options.fault('event'); return false; }
    },
    reserveRoom(input: RoomInput) { return run?.reserveRoom(input); },
    channelMayQueue(channel: 'qq' | 'wechat', id: string, target: string) {
      return !!run && run.ledger.mayQueue(channel, id, target);
    },
    channelReceipt(channel: 'qq' | 'wechat', id: string, target: string, status: Confirmed) { return run?.channelReceipt(channel, id, target, status) ?? false; },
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
    roleContract: (): CfcRoleContract | undefined => (!options.observeOnly ? options.inlineScorer?.roleContract : undefined),
    proactiveReasoningPreset: (): ReasoningPreset | undefined => options.proactiveReasoningPreset,
    trail: () => trail.list(Date.parse(now())),
    snapshot: () => run?.clock.snapshot() ?? { running: false },
  };
}
export type WorldCfc = ReturnType<typeof createWorldCfc>;
