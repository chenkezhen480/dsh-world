import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { durableWrite } from './life/lifeStore.ts';
import type { MemoryService } from './memory.ts';
import { shortenArchivedImages } from './images.ts';
import { GROUP_PRIVACY } from './history.ts';
import { IDENTITY_HEADER_LINE } from './ecosystem/shared/identity.ts';
import { MAX_TERMS } from './memoryMatch.ts';
import { MAX_QUERY_CHARS } from './memoryStore.ts';
import { OutsideWorldError } from './worldScope.ts';

export const RECALL_SOURCE = 'dsh-world-auto-recall';
export const DEFAULT_RECALL_TRIGGERS: readonly string[] = Object.freeze([
  '上次', '上回', '以前', '之前', '曾经', '那次', '那天', '当时', '昨天', '前天', '前几天',
  '上周', '上个月', '还记得', '记不记得', '记得吗', '说过', '提过', '聊过', '答应过', '约好',
  '从没', '第一次',
]);

const normalized = (text: string) => text.trim().normalize('NFKC').toLowerCase();
function keyword(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > 64 || /[\r\n\0]/u.test(value)) {
    throw new Error('keyword 请写一个非空的词或短语（最多 64 字，不换行）');
  }
  return value.trim();
}

/** Each world has its own additions. Defaults are always present; a duplicate does not rewrite the file. */
export function createRecallTriggers(file: string, onChange?: () => void) {
  function read(): string[] {
    let stored: unknown;
    try { stored = JSON.parse(readFileSync(file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    if (!Array.isArray(stored)) throw new Error('自动联想关键词文件不是数组');
    return stored.map(keyword);
  }
  function unique(words: readonly string[]): string[] {
    const seen = new Set<string>();
    return words.filter(word => {
      const key = normalized(word);
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
  }
  const all = () => unique([...DEFAULT_RECALL_TRIGGERS, ...read()]);
  return {
    all,
    add(value: unknown): { added: boolean; count: number } {
      const word = keyword(value), custom = read();
      const words = unique([...DEFAULT_RECALL_TRIGGERS, ...custom]);
      if (words.some(each => normalized(each) === normalized(word))) return { added: false, count: words.length };
      mkdirSync(dirname(file), { recursive: true });
      // Synchronous read/modify/atomic write: no competing tool call can interleave it in this world.
      durableWrite(file, JSON.stringify(unique([...custom, word]), null, 2) + '\n');
      onChange?.();
      return { added: true, count: words.length + 1 };
    },
  };
}
export type RecallTriggers = ReturnType<typeof createRecallTriggers>;

export function recallTriggerTool(triggers: RecallTriggers, inside: () => boolean): ToolDefinition {
  return defineTool({
    name: 'memory_trigger_add',
    description: 'Add one keyword or short phrase that should remind you of past experiences or topics. On future new user turns containing it, a local search of the incoming text will automatically show up to three short memory excerpts. Add only useful cues, not complete messages or generic words. Duplicates are ignored.',
    parameters: { keyword: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
    execute: async ({ keyword }) => {
      if (!inside()) throw new OutsideWorldError();
      const result = triggers.add(keyword);
      return (result.added ? '已记住这个联想关键词。' : '这个关键词已经记过了。') + `现在共有 ${result.count} 个联想关键词。`;
    },
  });
}

const SNAPSHOT_HEADING = '【本次消息快照】';
const QUOTED_BLOCK = /(?:^|\r?\n)【引用 \{[^\r\n]*\}】(?:\r?\n>[^\r\n]*)*/gu;

function stripChannelWrappers(text: string): string {
  const withoutQuotes = text.replace(QUOTED_BLOCK, '');
  const lines = withoutQuotes
    .split(/\r?\n/u)
    .filter(line => {
      const trimmed = line.trim();
      return trimmed !== '' && !IDENTITY_HEADER_LINE.test(trimmed) && trimmed !== '【收到微信图片】';
    });
  return lines.join('\n').trim();
}

/**
 * Narrow incoming text to the human's actual words before trigger matching and memory lookup (#170):
 * - External qq-bridge wake prompts wrap `messages[].text` under `【本次消息快照】` alongside metadata (`你上次发言`).
 * - Native WeChat, QQ, and balcony messages carry a channel header line (`【微信「…」，chatId …】`) and optional
 *   `【引用 {...}】\n> ...` blocks inside the user message; those headers never appear in the archive and would pollute
 *   literal matching or exceed the 5-term cap.
 */
export function extractRecallSourceText(raw: string): string {
  const index = raw.indexOf(SNAPSHOT_HEADING);
  if (index !== -1) {
    const after = raw.slice(index + SNAPSHOT_HEADING.length);
    const start = after.indexOf('{');
    if (start === -1) return '';
    // Parse the JSON line/object immediately following the snapshot heading.
    const firstLine = after.slice(start).split(/\r?\n/u, 1)[0]?.trim() ?? '';
    let parsed: unknown;
    try { parsed = JSON.parse(firstLine); } catch {
      const end = after.lastIndexOf('}');
      if (end <= start) return '';
      try { parsed = JSON.parse(after.slice(start, end + 1)); } catch { return ''; }
    }
    const list = (parsed as { messages?: unknown })?.messages;
    if (!Array.isArray(list)) return '';
    return list
      .map(item => typeof (item as { text?: unknown })?.text === 'string' ? stripChannelWrappers((item as { text: string }).text) : '')
      .filter(Boolean)
      .join('\n');
  }
  return stripChannelWrappers(raw);
}

/**
 * Keywords decide whether to search; structured wake wrappers are narrowed to their real message body first, and
 * queries exceeding memory_find's character or term limits are skipped silently instead of raising a health fault (#170).
 */
export function recallQuery(text: string, triggers: readonly string[]): string | undefined {
  const candidate = extractRecallSourceText(text).trim();
  const key = normalized(candidate);
  if (!key || candidate.includes('\0') || Array.from(candidate).length > MAX_QUERY_CHARS) return undefined;
  const terms = new Set(candidate.split(/\s+/u).filter(Boolean));
  if (!terms.size || terms.size > MAX_TERMS) return undefined;
  return triggers.some(word => key.includes(normalized(word))) ? candidate : undefined;
}

/** Include the ellipsis within the 50-character budget. */
export function recallExcerpt(text: string): string {
  const chars = Array.from(shortenArchivedImages(text).replace(/\s+/gu, ' ').trim());
  return chars.length > 50 ? chars.slice(0, 47).join('') + '...' : chars.join('');
}

export async function autoRecall(service: Pick<MemoryService, 'find'>, query: string, turnId?: string, inGroup = false): Promise<string> {
  const page = await service.find({ query, limit: 3 }, turnId);
  const items = page.items.slice(0, 3);
  const remaining = page.remaining + page.items.length - items.length;
  const lines = items.map((item, index) => `${index + 1}. ${item.time.slice(0, 10)} ${JSON.stringify(recallExcerpt(item.excerpt))}`);
  return [
    '【自动联想】程序从这次新消息中检索的记忆片段，仅作线索。',
    `显示 ${items.length} 条，另有 ${remaining} 条。`,
    ...lines,
    ...(!items.length ? ['这次照字面没找到，不代表过去没有发生。'] : []),
    ...(page.coverage.state === 'partial' ? ['有些记忆来源未能读取，结果可能不全。'] : []),
    '如果有需要，可以自己提取更准确的关键词，用 memory_find 继续检索，再用 memory_read 看原文；不必强行回忆。',
    ...(inGroup && items.length ? [GROUP_PRIVACY] : []),
  ].join('\n');
}
