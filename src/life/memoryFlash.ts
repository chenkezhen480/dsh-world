import { capOwn } from '../self.ts';
import { formatLocalTime } from '../timeContext.ts';

const DAY_MS = 24 * 60 * 60_000;
const FLASH_CHARS = 100;
export const FLASH_COOLDOWN_MS = DAY_MS;
export const FLASH_CHANCE = 0.25;

export interface MemoryFlashSource { kind: 'diary' | 'conversation'; date: string; text: string }

export function memoryFlashRange(now: Date, timeZone: string) {
  const from = new Date(now.getTime() - 60 * DAY_MS), to = new Date(now.getTime() - 7 * DAY_MS);
  return { from, to, fromDate: formatLocalTime(from, timeZone).slice(0, 10), toDate: formatLocalTime(to, timeZone).slice(0, 10) };
}

export function memoryFlashText(source: MemoryFlashSource): string | undefined {
  const prose = source.text.split(/\r?\n/).filter(line => !/^\s*\{"type":"(?:image|file)","attachment":/.test(line))
    .join(' ').replace(/[\s\u0000-\u001f]+/g, ' ').trim().replaceAll('「', '『').replaceAll('」', '』');
  if (!prose || (source.kind === 'conversation' && [...prose].length < 15)) return undefined;
  const { text, rest } = capOwn(prose, FLASH_CHARS);
  const kind = source.kind === 'diary' ? '日记里的一段' : '聊过的一句';
  return `【脑海一闪】刚才发呆不知怎么顺嘴想起 ${source.date.slice(5)} ${kind}：「${text}${rest ? '…' : ''}」。（只是随手闪过的旧念头，不用硬接，也没必要为此专门发消息；真想起什么再去翻原话。）`;
}
