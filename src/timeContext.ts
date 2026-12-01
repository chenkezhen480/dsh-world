import type { UserMessage } from '@deepseek-ai/dsh-llm';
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
const HOST_SAMPLE = /^Time sampled while preparing turn \d+, step \d+: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}))\[([^\]\r\n]+)\]/;
const HOLIDAY_REGIONS = new Map([['Asia/Shanghai', 'CN'], ['Asia/Taipei', 'TW']]);
const UNHURRIED = '我的时间没有限制，不用着急做什么。';
const weekdayName = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'long' });

export function isTimeNotice(line: string): boolean {
  return /^\s*现在是 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}。/.test(line) && line.includes(UNHURRIED);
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

/** Keep the host's sample, message ID and source so the log and provider see the same time. */
export function createTimeNotice(): (message: UserMessage) => UserMessage {
  let holidays: { key: string; names: string[] } | undefined;
  return message => {
    const source = message.source as UserMessage['source'] & { plugin?: string; sections?: readonly { name: string; text: string }[] };
    const kind: string = source.kind;
    if (kind !== 'time-context' && !(kind === 'plugin' && source.plugin === 'time-context')) return message;
    const [block] = message.content;
    if (message.content.length !== 1 || block?.type !== 'text') return message;
    const sample = HOST_SAMPLE.exec(block.text);
    const timestamp = sample?.[1], zone = sample?.[2];
    if (!timestamp || !zone) return message;
    const now = new Date(timestamp);
    if (!Number.isFinite(now.getTime())) return message;
    const localDay = timestamp.slice(0, 10);
    const time = timestamp.slice(0, 19).replace('T', ' ');
    const weekday = weekdayName.format(new Date(localDay));
    const key = `${zone}:${localDay}`;
    if (holidays?.key !== key) holidays = { key, names: festivalNames(now, zone) };
    const special = holidays.names.length ? `今天还是个特殊的日子，是${holidays.names.join('、')}。` : '';
    const text = `现在是 ${time}。${UNHURRIED}今天是${weekday}。${special}`;
    const sections = source.sections?.map(section => section.name === 'time-context' ? { ...section, text } : section);
    return { ...message, content: [{ ...block, text }], source: sections ? { ...source, sections } : source };
  };
}
