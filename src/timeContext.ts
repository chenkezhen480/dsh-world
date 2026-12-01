import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import Holidays from 'date-holidays';

/** ISO 8601 local time with its UTC offset in the given IANA zone, e.g. 2026-10-23T21:30:00+09:00. */
export function formatLocalTime(now: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
  const offset = parts.timeZoneName === 'GMT' ? '+00:00' : parts.timeZoneName.slice(3);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}
export function formatTimeContext(now: Date, timeZone: string): string {
  return `当前时间：${formatLocalTime(now, timeZone)}\n时区：${timeZone}`;
}
const HOST_SAMPLE = /^Time sampled(?: while preparing turn \d+, step \d+)?:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))(?:\[([^\]\r\n]+)\])?/;
const HOLIDAY_REGIONS = new Map([['Asia/Shanghai', 'CN'], ['Asia/Taipei', 'TW']]);
const NOTICE_NOTE = '这是当前时间，不是消息的发送时间。';
const UNHURRIED = '我的时间没有限制，不用着急做什么。';
const REFRESH_INTERVAL_MS = 10 * 60_000;
const weekdayName = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'long' });
let holidayCache: { key: string; names: string[] } | undefined;

export function isTimeContextSource(source: { kind?: string; plugin?: string } | undefined): boolean {
  return !!source && (source.kind === 'time-context' || (source.kind === 'plugin' && source.plugin === 'time-context'));
}

export function isTimeNotice(line: string): boolean {
  return /^\s*现在是 \d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?(?:（[^）\r\n]+）)?。/.test(line) && line.includes(UNHURRIED);
}

export function parseHostTimeSample(text: string): { now: Date; zone?: string } | undefined {
  const match = HOST_SAMPLE.exec(text);
  const timestamp = match?.[1];
  if (!timestamp) return undefined;
  const now = new Date(timestamp);
  if (!Number.isFinite(now.getTime())) return undefined;
  return match[2] ? { now, zone: match[2] } : { now };
}

/** True when elapsed time, clock reversal, or a local hour/day/DST boundary warrants a fresh time block. */
export function needsTimeRefresh(previousMs: number, currentMs: number, timeZone: string): boolean {
  if (currentMs < previousMs || currentMs - previousMs >= REFRESH_INTERVAL_MS) return true;
  const previous = formatLocalTime(new Date(previousMs), timeZone);
  const current = formatLocalTime(new Date(currentMs), timeZone);
  return previous.slice(0, 13) !== current.slice(0, 13) || previous.slice(19) !== current.slice(19);
}

function festivalNames(now: Date, zone: string): string[] {
  const region = HOLIDAY_REGIONS.get(zone);
  if (!region) return [];
  const calendar = new Holidays(region, { timezone: zone, types: ['public', 'observance'] });
  // The calendar lists ordinary solar terms alongside observances. Festival rules associated with those days remain.
  for (const rule of calendar.getRules()) {
    const observed = 'type' in rule && rule.type === 'observance';
    const annotated = 'note' in rule && Boolean(rule.note);
    if (observed && !annotated && 'rule' in rule && typeof rule.rule === 'string' && rule.rule.endsWith(' solarterm')) calendar.unsetRule(rule.rule);
  }
  const hits = calendar.isHoliday(now);
  return hits ? [...new Set(hits.map(({ name }) => name))] : [];
}

function formatTimeNotice(now: Date, zone: string): string {
  const localIso = formatLocalTime(now, zone);
  const localDay = localIso.slice(0, 10);
  const weekday = weekdayName.format(new Date(localDay));
  const key = `${zone}:${localDay}`;
  if (holidayCache?.key !== key) holidayCache = { key, names: festivalNames(now, zone) };
  const special = holidayCache.names.length ? `今天还是个特殊的日子，是${holidayCache.names.join('、')}。` : '';
  return `现在是 ${localIso}（${zone}）。今天是${weekday}。${special}${NOTICE_NOTE}${UNHURRIED}`;
}

export function createTimeNoticeMessage(now: Date, timeZone: string): UserMessage {
  const text = formatTimeNotice(now, timeZone);
  return createUserMessage({
    source: { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text }] } as never,
    content: [{ type: 'text', text }],
  });
}

/** Rewrite the host's sampled time in the configured world zone while keeping its message ID and source. */
export function createTimeNotice(timeZone?: string): (message: UserMessage) => UserMessage {
  return message => {
    const source = message.source as UserMessage['source'] & { plugin?: string; sections?: readonly { name: string; text: string }[] };
    if (!isTimeContextSource(source)) return message;
    const [block] = message.content;
    if (message.content.length !== 1 || block?.type !== 'text') return message;
    const sample = parseHostTimeSample(block.text);
    if (!sample) return message;
    const text = formatTimeNotice(sample.now, timeZone || sample.zone || 'UTC');
    const sections = source.sections?.map(section => section.name === 'time-context' ? { ...section, text } : section);
    return { ...message, content: [{ ...block, text }], source: sections ? { ...source, sections } : source };
  };
}
