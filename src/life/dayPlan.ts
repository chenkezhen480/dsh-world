import { formatLocalTime } from '../timeContext.ts';
import { nextLocalTime, reviewsPreviousDay, validClockTime } from './alarm.ts';
import type { Alarm, DailySchedule, DayPlan, DayPlanItem } from './types.ts';

export const localDay = (now: Date, zone: string) => formatLocalTime(now, zone).slice(0, 10);
const minute = (at: string) => Math.floor(Date.parse(at) / 60_000);
export const sameMinute = (a: string, b: string) => minute(a) === minute(b);
export function dayBounds(now: Date, zone: string, schedule: DailySchedule) {
  const local = formatLocalTime(now, zone).slice(11, 16);
  const end = reviewsPreviousDay(schedule.review) ? '24:00' : schedule.review;
  return { open: local >= schedule.wake && local < end, end };
}
export function makeDayPlan(plans: readonly DayPlanItem[], now: Date, zone: string, schedule: DailySchedule): DayPlan {
  const day = localDay(now, zone);
  const { open, end } = dayBounds(now, zone, schedule);
  if (!open) throw new Error('只能在今天起床后、晚间回顾前安排今天。');
  if (!Array.isArray(plans)) throw new Error('plans 必须是日程数组。');
  const seen = new Set<string>();
  const items = plans.map(item => {
    if (!item || !validClockTime(item.at) || typeof item.note !== 'string' || !item.note.trim()) throw new Error('每个日程需要本地 HH:MM 时间和非空 note。');
    if (item.at >= end || seen.has(item.at)) throw new Error('日程时间不能重复，也不能到达或晚于晚间回顾。');
    const at = nextLocalTime(now, item.at, zone);
    if (localDay(at, zone) !== day || at.getTime() - now.getTime() < 60_000) throw new Error('日程必须是今天至少一分钟后的时间。');
    seen.add(item.at);
    return { at: at.toISOString(), note: item.note.trim() };
  }).sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
  return { day, setAt: now.toISOString(), items, delivered: [] };
}
export type DayPlanStatus = 'pending' | 'overridden' | 'delivered' | 'skipped';
export interface DayPlanRow extends DayPlanItem {
  status: DayPlanStatus;
  effectiveNote: string;
  label: string;
}
/** One source of truth for delivery eligibility and read-only presentation. */
export function dayPlanRows(plan: DayPlan | undefined, now: Date, zone: string, schedule: DailySchedule, alarm?: Alarm): DayPlanRow[] {
  if (!plan || plan.day !== localDay(now, zone)) return [];
  const { end, open } = dayBounds(now, zone, schedule);
  return plan.items.map(item => {
    const time = formatLocalTime(new Date(item.at), zone).slice(11, 16);
    const status: DayPlanStatus = plan.delivered.includes(item.at) ? 'delivered'
      : !open || time >= end ? 'skipped'
      : alarm?.source === 'plan' && sameMinute(item.at, alarm.at) ? 'overridden' : 'pending';
    const effectiveNote = status === 'overridden' && alarm ? alarm.note : item.note;
    const label = status === 'delivered' ? '已唤醒' : status === 'skipped' ? '当前作息下不再唤醒' : status === 'overridden' ? '以临时闹钟为准：' + effectiveNote : '';
    return { ...item, status, effectiveNote, label };
  });
}
export function pendingDayItems(plan: DayPlan | undefined, now: Date, zone: string, schedule: DailySchedule): DayPlanItem[] {
  return dayPlanRows(plan, now, zone, schedule).filter(item => item.status === 'pending').map(({ at, note }) => ({ at, note }));
}
export function nextDayItem(plan: DayPlan | undefined, now: Date, zone: string, schedule: DailySchedule, alarm?: Alarm): DayPlanItem | undefined {
  const row = dayPlanRows(plan, now, zone, schedule, alarm).find(item => item.status === 'pending');
  return row && { at: row.at, note: row.note };
}
export function dayPlanText(plan: DayPlan, now: Date, zone: string, schedule: DailySchedule, alarm?: Alarm): string {
  const lines = dayPlanRows(plan, now, zone, schedule, alarm).map(item =>
    formatLocalTime(new Date(item.at), zone).slice(11, 16) + ' — ' + item.note + (item.label ? '（' + item.label + '）' : ''));
  return ['【我的今日安排】', ...(lines.length ? lines : ['今天没有预定安排。'])].join('\n');
}
