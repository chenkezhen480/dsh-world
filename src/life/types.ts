import type { PartnerProgress } from './partner.ts';

export type AlarmSource = 'plan' | 'fallback';
export interface Alarm { at: string; note: string; setAt: string; source: AlarmSource }
/** One-shot daytime check-in scheduled after the room goes quiet on her reply without a planned alarm. */
export interface DayPlanItem { at: string; note: string }
export interface DayPlan { day: string; setAt: string; items: DayPlanItem[]; delivered: string[] }
export interface RoomSilence { at: string; setAt: string }
/** The next look back on a day: when it is due, and the local day it looks back on. */
export interface Review { at: string; day: string }
/** A word the plugin owes her home: `arrival` when a new home was built, `return` when her world was started again. */
export interface Greeting { at: string; kind: 'arrival' | 'return' }
/** What her home spent on the local `day`, in CNY, and whether she was told she went past her budget. */
/**
 * One turn of her home, for the console: when it opened and what started it, its steps, what they cost, their tokens
 * (cache hit, miss, output) and the tools called, by count. `ended` is false while it is still going.
 */
export interface SpendTurn { at: string; trigger: string; steps: number; yuan: number; hit: number; miss: number; out: number; tools: Record<string, number>; ended: boolean }
/** `turns` holds the latest few of the day, newest last; a life.json from before it has none. */
export interface Spend { day: string; yuan: number; reminded?: true; turns?: SpendTurn[] }
/**
 * A word steered into her home whose turn has not been seen to start a step yet. It is written before the steer,
 * so a turn that never runs (a hang, a crash, a closed app) is found again and sent again instead of counted.
 */
export interface PendingWake {
  messageId: string; sessionId: string; sentAt: string; what: string;
  scheduledAt: string; source: WakeRecord['source'];
  flash?: true;
  dayPrompt?: string;
  dayItems?: string[];
  day?: string;
  /** What goes back on the schedule if the turn never runs. */
  job: { alarm: Alarm } | { review: Review } | { greeting: Greeting } | { silence: RoomSilence } | { dayPlan: Alarm };
}
export interface LifeState extends PartnerProgress { version: 1; homeSessionId?: string; alarm?: Alarm; dayPlan?: DayPlan; dayPlanPrompted?: string; roomSilence?: RoomSilence; greeting?: Greeting; review?: Review; spend?: Spend; delivering?: PendingWake; lastFlashAt?: string }
/** `first` is a new home's first wake, `return` the word when her world starts again, `review` the daily look back, `silence` a quiet-room check-in. */
export interface WakeRecord { scheduledAt: string; deliveredAt: string; source: AlarmSource | 'first' | 'return' | 'review' | 'silence'; lateMs: number }
export interface ActivityRecord { time: string; sessionId: string; callId: string; tool: string; summary: string; outside: boolean; gapBefore?: true; status?: 'ok' | 'error' }
export interface CompactionRecord { time: string; sessionId: string; ok: boolean; shadowedTokens?: number; error?: string }
export interface DailySchedule { review: string; wake: string }
export interface LifeOptions {
  worldDir: string; roomDir: string; diaryDir: string; selfFile: string; timeZone: string;
  /** Her wiki (`<room>/认识`): only her home writes it, so two of her sessions never write one page at once. */
  wikiDir?: string;
  /** Her notes (`<room>/note.md`), shown in the evening review. */
  noteFile?: string;
  /** Local HH:MM of the evening look back and of the morning wake when nothing is pending; read each time, since the console can change them. */
  schedule(): DailySchedule;
  /** Her alarm wording; the shipped `templates/alarm.md` when absent or missing. */
  alarmFile?: string;
}
