import { formatLocalTime } from '../timeContext.ts';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS } from '../wiki.ts';
import type { Alarm, DailySchedule, Review } from './types.ts';
import { ALARM_MARK, fillMessage, readAlarmMessages, type AlarmMessages } from './messages.ts';

const MIN_ALARM_MS = 60_000;
const LATE_NOTICE_MS = 2 * 60_000;
const STALE_REVIEW_MS = 6 * 60 * 60_000;
const EARLIEST_DAY_START = '08:00';
const FALLBACK_DAY_END = '23:30';
const DEFAULT_DAY_SCHEDULE: DailySchedule = { review: FALLBACK_DAY_END, wake: EARLIEST_DAY_START };
const clockInNote = /\d{1,2}[:：]\d{2}|[零〇一二两三四五六七八九十\d]+[点點]/;
const durationInNote = /[零〇一二两三四五六七八九十百半\d]+\s*(?:个?小时|個?小時|分钟|分鐘|秒钟|秒鐘|秒)[后後内內整]|\d+\s*(?:seconds?|minutes?|hours?)\b/i;
const timeSensitive = /准时|準時|按时|按時|定时|定時|计时|計時|到点|到點|开会|開會|航班|接机|接機|吃药|吃藥|提醒.{0,20}喝水|\b(?:timer|medication|flight|appointment)\b/i;
const cookingCheck = /关火|關火|熄火|起锅|起鍋|出锅|出鍋|烤箱|蒸锅|蒸鍋|(?:看|检查|檢查).{0,8}(?:汤|湯|饭熟|飯熟|锅里|鍋裡)|\b(?:oven|cooking|baking)\b/i;
/** The local time of her evening look back unless the console sets another. */
export const DEFAULT_REVIEW_TIME = '23:00';
/** A local time of day, HH:MM on the 24-hour clock. */
export const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const validClockTime = (value: unknown): value is string => typeof value === 'string' && CLOCK_TIME.test(value);

function randomJitter(): number {
  const draw = Math.random() * 2;
  return draw < 1 ? -(0.08 + draw * 0.07) : 0.08 + (draw - 1) * 0.07;
}
export function resolveAlarmTime(input: { at?: string; after_minutes?: number }, now: Date, timeZone = 'UTC', { note = '', jitter = randomJitter }: { note?: string; jitter?: () => number } = {}): Date {
  if (input.at !== undefined && input.after_minutes !== undefined) {
    throw new Error('请只给 at 或 after_minutes 其中一个：移除不使用的时间字段，保留你原本想设置的时间和 note，再重新调用。');
  }
  if (input.at === undefined && input.after_minutes === undefined) throw new Error('请只给 at 或 after_minutes 其中一个：相对时间填写 after_minutes（正数），绝对时间填写带时区的 ISO 8601 at；不要同时传入。');
  let target: Date;
  if (input.at !== undefined) {
    if (typeof input.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.at)) throw new Error(`at 需要 ISO 8601 格式并带时区（当前时区 ${timeZone}）；请填写你原本想设置的未来时间，若使用相对时间则省略 at 并填写 after_minutes`);
    target = new Date(input.at);
  } else {
    const minutes = input.after_minutes!;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) throw new Error('after_minutes 必须是正数，且至少为 1；若使用绝对时间，请省略 after_minutes 并填写 at');
    target = new Date(now.getTime() + minutes * 60_000);
  }
  if (!Number.isFinite(target.getTime())) throw new Error(`无法识别的时间：${input.at ?? input.after_minutes}`);
  if (target.getTime() - now.getTime() < MIN_ALARM_MS) throw new Error('闹钟至少要定在 1 分钟之后');
  if (input.after_minutes !== undefined && input.after_minutes >= 20 && ![clockInNote, durationInNote, timeSensitive, cookingCheck].some(pattern => pattern.test(note))) {
    const adjusted = new Date(target.getTime() + Math.round(input.after_minutes * MIN_ALARM_MS * jitter()));
    if (Number.isFinite(adjusted.getTime())) return adjusted;
  }
  return target;
}
const offsetMs = (at: number, timeZone: string) => {
  const m = /([+-])(\d{2}):(\d{2})$/.exec(formatLocalTime(new Date(at), timeZone))!;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000;
};
const DAY_MS = 86_400_000;
function localClockAfter(wall: number, timeZone: string, after: number): number {
  const want = new Date(wall).toISOString().slice(0, 19);
  const around = [...new Set([offsetMs(wall - DAY_MS, timeZone), offsetMs(wall + DAY_MS, timeZone)])];
  const hits = around.map(offset => wall - offset).filter(at => formatLocalTime(new Date(at), timeZone).slice(0, 19) === want);
  if (hits.length) return Math.min(...hits.filter(at => at > after), Infinity);
  // A skipped wall time starts at the first instant after the gap.
  let lo = wall - Math.max(...around), hi = wall - Math.min(...around);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (formatLocalTime(new Date(mid), timeZone).slice(0, 19) >= want) hi = mid; else lo = mid;
  }
  return hi;
}
/** The first instant strictly after `now` whose local time in `timeZone` is hhmm:00; a time skipped by a DST gap lands on the first instant after the gap. */
export function nextLocalTime(now: Date, hhmm: string, timeZone: string): Date {
  const [hour, minute] = hhmm.split(':').map(Number) as [number, number];
  const today = formatLocalTime(now, timeZone);
  const [y, mo, d] = [Number(today.slice(0, 4)), Number(today.slice(5, 7)), Number(today.slice(8, 10))];
  for (let k = 0; k < 3; k++) {
    const wall = Date.UTC(y, mo - 1, d + k, hour, minute);
    const at = localClockAfter(wall, timeZone, now.getTime());
    if (at > now.getTime() && Number.isFinite(at)) return new Date(at);
  }
  throw new Error(`找不到 ${hhmm} 之后的下一个时间`);
}
/**
 * Whether `at` falls in her waking day: from morning (`wake`, or 08:00 when she wakes later) until an evening
 * `review` (or 23:30 when `review` is before noon, i.e. looking back on the previous day).
 */
export function isDaytime(at: Date, timeZone: string, schedule: DailySchedule = DEFAULT_DAY_SCHEDULE): boolean {
  const local = formatLocalTime(at, timeZone).slice(11, 16);
  const start = schedule.wake < EARLIEST_DAY_START ? schedule.wake : EARLIEST_DAY_START;
  const end = schedule.review >= '12:00' ? schedule.review : FALLBACK_DAY_END;
  return local >= start && local < end;
}
export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const days = Math.floor(minutes / 1440); const hours = Math.floor((minutes % 1440) / 60); const rest = minutes % 60;
  const parts = [days ? `${days} 天` : '', hours ? `${hours} 小时` : '', rest || (!days && !hours) ? `${rest} 分` : ''];
  return parts.filter(Boolean).join(' ');
}
function localClockLabel(now: Date, timeZone: string): string {
  const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'short' }).format(now);
  return `${weekday} ${formatLocalTime(now, timeZone).slice(11, 16)}`;
}
/** The local clock when the alarm actually rings. Custom templates can still use the scheduled ISO time. */
export function wakeText(alarm: Alarm, now: Date, timeZone: string, fallbackWakeTime: string, messages: AlarmMessages = readAlarmMessages(undefined), extra: Record<string, string> = {}): string {
  const clock = localClockLabel(now, timeZone);
  const base = { ...extra, timeZone, fallbackWakeTime, did: '' };
  const lateText = lateNotice(now.getTime() - Date.parse(alarm.at), messages, base);
  const values = { ...base, clock, late: lateText };
  const body = alarm.source === 'fallback' ? fillMessage(messages, '早上兜底', values)
    : fillMessage(messages, '闹钟响了', { ...values, time: formatLocalTime(new Date(alarm.at), timeZone), note: alarm.note }, { note: Boolean(alarm.note) });
  return withTail(body, messages, base);
}
/** What a new home says the moment it is built, or her home when her world starts again. */
export function greetingText(kind: 'arrival' | 'return', timeZone: string, fallbackWakeTime: string, messages: AlarmMessages = readAlarmMessages(undefined), extra: Record<string, string> = {}): string {
  const base = { ...extra, timeZone, fallbackWakeTime };
  return withTail(fillMessage(messages, kind === 'arrival' ? '第一次到家' : '重新开始', base), messages, base);
}
/** Reviews before noon belong to the previous local calendar day. */
export const reviewsPreviousDay = (time: string) => time < '12:00';
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
/** The next look back after `now` at local `time`, and the day it looks back on: one before noon looks back on the day before. */
export function nextReview(now: Date, timeZone: string, time = DEFAULT_REVIEW_TIME): Review {
  const at = nextLocalTime(now, time, timeZone);
  const date = formatLocalTime(at, timeZone).slice(0, 10);
  return { at: at.toISOString(), day: reviewsPreviousDay(time) ? dayBefore(date) : date };
}
/**
 * The look back on `day` once its time has changed to `time`: no day is looked back on twice or skipped. Moved
 * earlier than now, the day's look back is due at once.
 */
export function reviewOf(day: string, now: Date, timeZone: string, time: string): Review {
  let review = nextReview(now, timeZone, time);
  while (review.day < day) review = nextReview(new Date(review.at), timeZone, time);
  return review.day > day ? { at: now.toISOString(), day } : review;
}
/** Bounds of the date being reviewed, even when wake-up was late or the two midnights have different offsets. */
export function reviewWindow(day: string, timeZone: string): { from: number; to: number } {
  const wall = Date.parse(`${day}T00:00:00Z`);
  return { from: localClockAfter(wall, timeZone, -Infinity), to: localClockAfter(wall + DAY_MS, timeZone, -Infinity) };
}
/** Where her day is written down; a file that does not exist is left out. */
export interface ReviewFiles {
  from: number; to: number; hasConversations: boolean; conversations?: string; activity?: string;
  diaryDir: string; selfFile: string; snapshot?: string; wikiDir?: string; noteFile?: string; quiet?: boolean;
}
/** The evening look back: the day, where to read it, and her 「我」 to rewrite if she has changed. */
export function reviewText(review: Review, now: Date, files: ReviewFiles, timeZone: string, fallbackWakeTime: string, messages: AlarmMessages = readAlarmMessages(undefined), extra: Record<string, string> = {}): string {
  const base = { wikiCatalogMaxChars: String(DEFAULT_WIKI_CATALOG_MAX_CHARS), ...extra, timeZone, fallbackWakeTime };
  const late = now.getTime() - Date.parse(review.at);
  const values = { ...base, date: review.day, reviewFrom: local(files.from, timeZone), reviewTo: local(files.to, timeZone), diaryDir: files.diaryDir, selfFile: files.selfFile, wikiDir: files.wikiDir ?? '', noteFile: files.noteFile ?? '', conversations: files.conversations ?? '', activity: files.activity ?? '', snapshot: files.snapshot ?? '', late: lateNotice(late, messages, base, late >= STALE_REVIEW_MS) };
  return withTail(fillMessage(messages, files.quiet ? '清静回顾' : '每日回顾', values, { hasConversations: files.hasConversations, conversations: Boolean(files.conversations), activity: Boolean(files.activity), snapshot: Boolean(files.snapshot), wikiDir: Boolean(files.wikiDir), noteFile: Boolean(files.noteFile) }), messages, base);
}
function lateNotice(late: number, messages: AlarmMessages, values: Record<string, string>, staleReview = false): string {
  if (late < LATE_NOTICE_MS) return '';
  const text = fillMessage(messages, '晚到说明', { ...values, lateBy: formatDuration(late) });
  return staleReview ? `${text}${text ? ' ' : ''}（已晚到超过 6 小时，不必按原时间重做。）` : text;
}
function withTail(body: string, messages: AlarmMessages, values: Record<string, string>): string {
  const tail = fillMessage(messages, '结尾提醒', values);
  return `${ALARM_MARK}${body}${tail ? `\n${tail}` : ''}`;
}
const local = (at: string | number | Date, timeZone: string) => formatLocalTime(new Date(at), timeZone);
/** Replacing her own reminder tells her what it carried. */
export function planReply(at: Date, replaced: Alarm | undefined, timeZone: string): string {
  const old = replaced?.source === 'plan' ? `（换掉了原来 ${local(replaced.at, timeZone)} 的提醒${replaced.note ? `：「${replaced.note}」` : ''}。）` : '';
  return `记下了，到 ${local(at, timeZone)} 提醒我。${old}`;
}
export function checkReply(alarm: Alarm | undefined, now: Date, timeZone: string): string {
  const scope = '（只包含生活线闹钟，不含宿主 schedule_create 定时任务。）';
  if (!alarm) return `现在没有闹钟。${scope}`;
  const left = Date.parse(alarm.at) - now.getTime();
  const when = `${local(alarm.at, timeZone)}（${left > 0 ? `还有 ${formatDuration(left)}` : '已经到点，正在叫我'}）`;
  if (alarm.source === 'plan') return `下次提醒在 ${when}${alarm.note ? `，留的念头是「${alarm.note}」` : ''}。${scope}`;
  return `我现在没有自己定的闹钟。下一次会在 ${when}按平常的时间叫我。${scope}`;
}
/**
 * Her alarm as it actually is, told to every world session at its turn's first step: what is set, when, and the thought
 * it carries — or that nothing is set. Only the facts, so nothing here talks her into setting or changing one.
 */
export function alarmStateText(alarm: Alarm | undefined, now: Date, timeZone: string): string {
  if (!alarm) return '【我的闹钟】\n现在没有闹钟。';
  const marks = [alarm.source === 'fallback' ? '默认早晨提醒' : '', Date.parse(alarm.at) <= now.getTime() ? '已经到点' : ''].filter(Boolean).join('，');
  const when = `${local(alarm.at, timeZone).slice(0, 16).replace('T', ' ')}${marks ? `（${marks}）` : ''}`;
  return ['【我的闹钟】', `下次提醒：${when}`, ...(alarm.note ? [`留下的念头：${alarm.note}`] : [])].join('\n');
}
export function cancelReply(cancelled: Alarm | undefined, next: Alarm | undefined, timeZone: string): string {
  if (cancelled?.source !== 'plan') return `现在没有我自己定的闹钟，不用取消。${next ? `下一次会在 ${local(next.at, timeZone)} 按平常的时间叫我。` : ''}`;
  return `取消了 ${local(cancelled.at, timeZone)} 的提醒${cancelled.note ? `：「${cancelled.note}」` : ''}。不另定的话，我就休息到 ${next ? local(next.at, timeZone) : '明早'}。`;
}
/** Said once inside an alarm's turn about to close with nothing planned; an emptied section asks nothing. */
export function unplannedText(fallbackWakeTime: string, messages: AlarmMessages = readAlarmMessages(undefined), extra: Record<string, string> = {}): string {
  const body = fillMessage(messages, '没定闹钟', { ...extra, fallbackWakeTime });
  return body.trim() ? `${ALARM_MARK}${body}` : '';
}
/** Told once a day, when her home has spent past the daily budget. */
export function budgetText(spent: number, budget: number, messages: AlarmMessages = readAlarmMessages(undefined), extra: Record<string, string> = {}): string {
  return `${ALARM_MARK}${fillMessage(messages, '额度用完', { ...extra, spent: spent.toFixed(2), budget: budget.toFixed(2) })}`;
}
