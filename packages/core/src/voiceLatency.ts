import { realTimers, type LifeTimers } from './life/alarmTimer.ts';

/**
 * Low-latency phrase checks and speculative turn scheduling adapted from Lenfaa/SayHand
 * (`src/phrases.rs`, `src/overtaken.rs`, and `src/agent.rs` pause lookahead).
 * Pure, deterministic state machine with zero module-level mutable state.
 */

export type VoiceCueKind = 'stop' | 'confirm' | 'refusal' | 'finished' | 'turn_around';

const TURN_AROUND_CUES: readonly string[] = [
  '不对', '不是', '错了', '算了', '等等', '等一下', '等下',
  '先别', '别点', '别动', '停一下', '停下', '取消', '不要', '说错',
];

function cleanAlphaNum(text: string): string {
  return [...text.toLowerCase()].filter(ch => /[\p{L}\p{N}]/u.test(ch)).join('');
}

function asciiWords(text: string): string[] {
  return text.trim().split(/\s+/).map(cleanAlphaNum).filter(Boolean);
}

function lastSentence(text: string): string {
  const trimmed = text.trim().replace(/[。！？，,；;.!?\n]+$/g, '');
  const parts = trimmed.split(/[。！？，,；;.!?\n]/);
  return parts.at(-1) ?? '';
}

/** True when a short filler/particle tail adds no new semantic request. */
export function isTailOnly(text: string): boolean {
  return [...text].filter(ch => /[\p{L}\p{N}]/u.test(ch)).every(ch => '吧了啊呢哦嗯呀嘛啦哈呃额'.includes(ch));
}

export function isShortUtterance(text: string): boolean {
  let score = 0;
  let inWord = false;
  for (const ch of text) {
    const isAsciiAlphaNum = /[a-zA-Z0-9]/.test(ch);
    const isAlphaNum = /[\p{L}\p{N}]/u.test(ch);
    if (isAsciiAlphaNum) {
      if (!inWord) score += 2;
      inWord = true;
    } else {
      if (isAlphaNum) score += 1;
      inWord = false;
    }
  }
  return score <= 12;
}

export function isConfirmCue(utterance: string): boolean {
  const c = cleanAlphaNum(utterance);
  const en = c.startsWith('yes') ? c.slice(3) : c.startsWith('ok') ? c.slice(2) : c;
  if (en === 'confirm' || en === 'confirmed' || en === 'iconfirm' || en === 'confirmit') return true;
  const zh = c.replace(/^[嗯好对我是的]+/, '');
  if (!zh.startsWith('确认')) return false;
  const rest = zh.slice(2);
  return ['', '确认', '吧', '了', '好了', '可以', '没问题', '发送', '发吧', '发', '删除', '删吧', '提交', '执行', '操作'].includes(rest);
}

export function isRefusalCue(utterance: string): boolean {
  const c = cleanAlphaNum(utterance);
  const zhHit = ['不确认', '别', '不要', '不用', '取消', '算了', '不行', '先不', '不发', '不删', '停'].some(p => c.includes(p));
  if (zhHit) return true;
  return asciiWords(utterance).some(w => w === 'no' || w === 'nope' || w === 'not' || w === 'dont' || w === 'cancel' || w === 'stop');
}

export function isStopCue(utterance: string): boolean {
  const c = cleanAlphaNum(utterance).replace(/[吧啊了]+$/u, '');
  return [
    '停', '停停', '停下', '停下来', '停止', '停一下', '别动', '取消', '快停', '住手', '先停', '先停一下',
    'stop', 'stopit', 'stopthat', 'stopnow', 'pleasestop', 'stopplease', 'stopstop', 'cancel', 'cancelthat',
  ].includes(c);
}

export function endsInStopCue(text: string): boolean {
  return isStopCue(lastSentence(text));
}

export function isFinishedCue(utterance: string): boolean {
  const c = cleanAlphaNum(utterance);
  return [
    '好了', '可以了', '行了', '就这样', '就这样吧', '没事了', '谢谢', '好了谢谢', '可以了谢谢', '搞定',
    'thanks', 'thankyou', 'okthanks', 'okthankyou', 'thatsall', 'thatsit',
  ].includes(c);
}

/** Excludes rhetorical question forms (`是不是`, `对不对`, `要不要`, `不是…吗`) from triggering self-correction abort. */
function isRhetoricalQuestion(heard: string, at: number, cue: string): boolean {
  const lastChar = cue[cue.length - 1];
  const repeated = (cue === '不是' || cue === '不对' || cue === '不要') && lastChar !== undefined && heard.slice(0, at).endsWith(lastChar);
  const clause = heard.slice(at).split(/[^\p{L}\p{N}]/u, 1)[0] ?? '';
  return repeated || (cue === '不是' && (clause.endsWith('吗') || clause.endsWith('嘛')));
}

/** True when the newly appended slice of `current` completes a self-correction / abort phrase. */
export function turnedAround(previous: string, current: string): boolean {
  if (!current.startsWith(previous)) {
    return TURN_AROUND_CUES.some(cue => {
      const idx = current.indexOf(cue);
      return idx >= 0 && !isRhetoricalQuestion(current, idx, cue);
    });
  }
  const oldLen = previous.length;
  for (const cue of TURN_AROUND_CUES) {
    let from = 0;
    while (from < current.length) {
      const idx = current.indexOf(cue, from);
      if (idx < 0) break;
      if (idx + cue.length > oldLen && !isRhetoricalQuestion(current, idx, cue)) return true;
      from = idx + 1;
    }
  }
  return false;
}

export function classifyVoiceCue(previous: string, current: string): VoiceCueKind | undefined {
  const trimmed = current.trim();
  if (!trimmed) return undefined;
  if (endsInStopCue(trimmed)) return 'stop';
  if (previous !== current && turnedAround(previous, current)) return 'turn_around';
  if (isConfirmCue(trimmed)) return 'confirm';
  if (isFinishedCue(trimmed)) return 'finished';
  if (isShortUtterance(lastSentence(trimmed)) && isRefusalCue(lastSentence(trimmed))) return 'refusal';
  return undefined;
}

export interface VoiceDispatch {
  turnId: number;
  text: string;
  speculative: boolean;
  reason: 'interval' | 'pause' | 'pause-second' | 'final';
  firstPartialToDispatchMs?: number;
}

export interface VoiceTurnSchedulerStats {
  activeTurnId: number | null;
  lastPartial: string;
  lastFinal: string;
  dispatches: number;
  canceledSpeculative: number;
  lastDispatchLatencyMs?: number;
  inFlightTails: number;
}

export interface VoiceTurnSchedulerDeps {
  /** Minimum interval between speculative dispatches while partial text keeps growing (SayHand default: 1000ms). */
  askEveryMs?: number;
  /** First silence lookahead after no new partial arrives (SayHand default: 700ms). */
  pauseMs?: number;
  /** Additional wait for a second lookahead check (SayHand default: 800ms). */
  secondPauseOffsetMs?: number;
  /** Minimum trimmed character count before speculative dispatch triggers. */
  minSpeculativeChars?: number;
  /** When false, disables speculative interval/pause dispatches so final() is never suppressed by an unused preview turn. */
  enableSpeculative?: boolean;
  clock?: () => number;
  timers?: LifeTimers;
  onDispatch(dispatch: VoiceDispatch): void;
  /** Called when an in-flight speculative turn is superseded by a correction/stop (overtaken.rs pattern). */
  onAbort?(turnId: number, reason: 'stop' | 'turn_around' | 'superseded'): void;
  onCue?(cue: VoiceCueKind, text: string): void;
}

/**
 * Coordinates streaming partial transcripts into low-latency speculative or finalized turns:
 * - Immediate stop/correction cue detection (no model wait)
 * - Periodic speculative dispatch (`askEveryMs`) + trailing silence lookaheads (`pauseMs`, `pauseMs + secondPauseOffsetMs`)
 * - Preemption & tail tracking (`markTailDone`) so stale speculative responses never race the latest utterance
 */
export function createVoiceTurnScheduler(deps: VoiceTurnSchedulerDeps) {
  let askEveryMs = deps.askEveryMs ?? 1000;
  let pauseMs = deps.pauseMs ?? 700;
  let secondPauseOffsetMs = deps.secondPauseOffsetMs ?? 800;
  const minSpeculativeChars = deps.minSpeculativeChars ?? 2;
  const enableSpeculative = deps.enableSpeculative !== false;
  const clock = deps.clock ?? (() => Date.now());
  const timers = deps.timers ?? realTimers;

  let nextTurnId = 1;
  let lastPartial = '';
  let lastFinal = '';
  let lastDispatchedText = '';
  let firstPartialAt: number | undefined;
  let lastDispatchAt: number | undefined;
  let activeTurnId: number | null = null;
  let dispatches = 0;
  let canceledSpeculative = 0;
  let lastDispatchLatencyMs: number | undefined;
  const tails = new Set<number>();
  let pauseHandle: unknown;
  let secondPauseHandle: unknown;
  let intervalHandle: unknown;

  function clearTimer(handle: unknown): void {
    if (handle !== undefined) timers.clear(handle);
  }
  function clearTimers(): void {
    clearTimer(pauseHandle); pauseHandle = undefined;
    clearTimer(secondPauseHandle); secondPauseHandle = undefined;
    clearTimer(intervalHandle); intervalHandle = undefined;
  }
  function resetUtterance(): void {
    clearTimers();
    lastPartial = '';
    lastDispatchedText = '';
    firstPartialAt = undefined;
    lastDispatchAt = undefined;
  }
  function abortActive(reason: 'stop' | 'turn_around' | 'superseded'): void {
    if (activeTurnId === null) return;
    const id = activeTurnId;
    activeTurnId = null;
    canceledSpeculative++;
    tails.add(id);
    deps.onAbort?.(id, reason);
  }
  function shouldSkipRedundant(text: string): boolean {
    if (!lastDispatchedText) return false;
    if (text === lastDispatchedText) return true;
    if (text.startsWith(lastDispatchedText)) return isTailOnly(text.slice(lastDispatchedText.length));
    return false;
  }
  function emitDispatch(text: string, speculative: boolean, reason: VoiceDispatch['reason']): void {
    const clean = text.trim();
    if (!clean) return;
    if (speculative && clean.length < minSpeculativeChars) return;
    if (speculative && shouldSkipRedundant(clean)) return;
    if (!speculative && activeTurnId !== null && shouldSkipRedundant(clean)) {
      activeTurnId = null;
      lastFinal = clean;
      resetUtterance();
      return;
    }
    if (activeTurnId !== null) abortActive('superseded');
    const turnId = nextTurnId++;
    const latency = firstPartialAt !== undefined ? Math.max(0, clock() - firstPartialAt) : undefined;
    activeTurnId = speculative ? turnId : null;
    lastDispatchedText = clean;
    lastDispatchAt = clock();
    dispatches++;
    if (latency !== undefined) lastDispatchLatencyMs = latency;
    deps.onDispatch({
      turnId,
      text: clean,
      speculative,
      reason,
      ...(latency !== undefined ? { firstPartialToDispatchMs: latency } : {}),
    });
  }
  function scheduleSilenceLooks(): void {
    clearTimer(pauseHandle);
    clearTimer(secondPauseHandle);
    pauseHandle = timers.set(() => {
      pauseHandle = undefined;
      if (lastPartial.trim()) emitDispatch(lastPartial, true, 'pause');
    }, pauseMs);
    secondPauseHandle = timers.set(() => {
      secondPauseHandle = undefined;
      if (lastPartial.trim()) emitDispatch(lastPartial, true, 'pause-second');
    }, pauseMs + secondPauseOffsetMs);
  }
  function scheduleIntervalLook(): void {
    if (askEveryMs <= 0 || intervalHandle !== undefined) return;
    const elapsed = lastDispatchAt === undefined ? askEveryMs : clock() - lastDispatchAt;
    const wait = Math.max(0, askEveryMs - elapsed);
    intervalHandle = timers.set(() => {
      intervalHandle = undefined;
      if (lastPartial.trim()) emitDispatch(lastPartial, true, 'interval');
    }, wait);
  }

  return {
    partial(rawText: string): void {
      const text = rawText.trim();
      if (!text || text === lastPartial) return;
      const previous = lastPartial;
      if (firstPartialAt === undefined) firstPartialAt = clock();
      lastPartial = text;

      const cue = classifyVoiceCue(previous, text);
      if (cue === 'stop') {
        clearTimers();
        abortActive('stop');
        deps.onCue?.('stop', text);
        resetUtterance();
        return;
      }
      if (cue === 'turn_around') {
        abortActive('turn_around');
        deps.onCue?.('turn_around', text);
      } else if (cue) {
        deps.onCue?.(cue, text);
      }

      if (enableSpeculative) {
        if (askEveryMs > 0) {
          const sinceLast = lastDispatchAt === undefined ? Infinity : clock() - lastDispatchAt;
          if (sinceLast >= askEveryMs && text.length >= minSpeculativeChars) {
            emitDispatch(text, true, 'interval');
          } else {
            scheduleIntervalLook();
          }
        }
        scheduleSilenceLooks();
      }
    },

    final(rawText: string): void {
      const text = rawText.trim();
      const previous = lastPartial;
      clearTimers();
      if (!text) { resetUtterance(); return; }
      const cue = classifyVoiceCue(previous, text);
      if (cue === 'stop') {
        abortActive('stop');
        deps.onCue?.('stop', text);
        lastFinal = text;
        resetUtterance();
        return;
      }
      if (cue) deps.onCue?.(cue, text);
      lastFinal = text;
      emitDispatch(text, false, 'final');
      resetUtterance();
    },

    /** Updates latency thresholds dynamically when console settings change without rebuilding the scheduler. */
    configure(patch: { askEveryMs?: number; pauseMs?: number; secondPauseOffsetMs?: number }): void {
      if (patch.askEveryMs !== undefined) askEveryMs = patch.askEveryMs;
      if (patch.pauseMs !== undefined) pauseMs = patch.pauseMs;
      if (patch.secondPauseOffsetMs !== undefined) secondPauseOffsetMs = patch.secondPauseOffsetMs;
    },

    /** Marks a superseded speculative turn finished/drained so tail tracking stays bounded. */
    markTailDone(turnId: number): void {
      tails.delete(turnId);
    },

    /** Resets utterance timers/buffers without emitting an abort event (used on benign restarts/suspend). */
    reset(): void {
      activeTurnId = null;
      resetUtterance();
    },

    abort(): void {
      clearTimers();
      abortActive('stop');
      resetUtterance();
    },

    stats(): VoiceTurnSchedulerStats {
      return {
        activeTurnId,
        lastPartial,
        lastFinal,
        dispatches,
        canceledSpeculative,
        ...(lastDispatchLatencyMs !== undefined ? { lastDispatchLatencyMs } : {}),
        inFlightTails: tails.size,
      };
    },

    dispose(): void {
      clearTimers();
      tails.clear();
      activeTurnId = null;
      resetUtterance();
    },
  };
}
