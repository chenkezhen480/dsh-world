import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { durableWrite } from './life/lifeStore.ts';
import type { MemoryService } from './memory.ts';
import type { WikiTriggerEntry } from './wiki.ts';
import { shortenArchivedImages } from './images.ts';
import { GROUP_PRIVACY } from './history.ts';
import { IDENTITY_HEADER_LINE } from './channelIdentity.ts';
import { isVoicePlaceholder, REALTIME_VOICE_PREFIX } from './voice.ts';
import { MAX_TERMS } from './memoryMatch.ts';
import { MAX_QUERY_CHARS } from './memoryStore.ts';
import { OutsideWorldError } from './worldScope.ts';

export const RECALL_SOURCE = 'dsh-world-auto-recall';
export const DEFAULT_RECALL_TRIGGERS: readonly string[] = Object.freeze([]);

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
    description: 'Add one concrete keyword or short phrase (e.g. a person name, nickname, pet, place, project, game, book, recurring topic, or inside joke) to auto-recall past memories when mentioned later. When a future new user message contains it—even inside a longer sentence—the world automatically extracts that exact keyword and shows up to 3 short memory excerpts before you reply. Do NOT add abstract time/meta words such as 上次, 昨天, 以前, 之前, 记得吗, or full sentences. Best called when a specific entity or topic comes up repeatedly or during evening review. Duplicates are ignored.',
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
    .map(line => {
      const trimmed = line.trim();
      return trimmed.startsWith(REALTIME_VOICE_PREFIX) ? trimmed.slice(REALTIME_VOICE_PREFIX.length).trim() : trimmed;
    })
    .filter(trimmed => trimmed !== '' && !IDENTITY_HEADER_LINE.test(trimmed) && trimmed !== '【收到微信图片】' && !isVoicePlaceholder(trimmed));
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

const DEFAULT_TRIGGER_KEYS = new Set(DEFAULT_RECALL_TRIGGERS.map(normalized));

/**
 * Triggers decide whether to search; structured wake wrappers and channel headers are stripped first (#170).
 * When a concrete trigger (e.g. a person, pet, project, place, or topic added via `memory_trigger_add`) hits
 * inside a longer unspaced sentence or with different letter casing, return the canonical matched trigger(s)
 * so literal `memory_find` retrieves relevant records instead of failing on the whole sentence.
 */
export function recallQuery(text: string, triggers: readonly string[]): string | undefined {
  const candidate = extractRecallSourceText(text).trim();
  const key = normalized(candidate);
  if (!key || candidate.includes('\0')) return undefined;

  const matchedCustom: string[] = [];
  const seenCustom = new Set<string>();
  for (const word of triggers) {
    const norm = normalized(word);
    if (!norm || DEFAULT_TRIGGER_KEYS.has(norm) || seenCustom.has(norm)) continue;
    if (key.includes(norm)) {
      seenCustom.add(norm);
      matchedCustom.push(word.trim());
    }
  }

  const candidateTerms = [...new Set(candidate.split(/\s+/u).filter(Boolean))];
  const candidateValid = Array.from(candidate).length <= MAX_QUERY_CHARS && candidateTerms.length > 0 && candidateTerms.length <= MAX_TERMS;

  if (matchedCustom.length) {
    // Keep a short, already-tokenized query when every matched trigger already appears as a standalone exact token
    // (e.g. `猫猫工作台 原则`), so the extra narrowing term stays; otherwise query the canonical trigger(s).
    const exactTokenized = candidateValid && matchedCustom.every(word => candidateTerms.includes(word));
    if (exactTokenized) return candidate;
    const extractedTerms: string[] = [];
    const seenTerms = new Set<string>();
    for (const word of matchedCustom) {
      for (const part of word.split(/\s+/u).filter(Boolean)) {
        if (seenTerms.has(part)) continue;
        seenTerms.add(part);
        extractedTerms.push(part);
        if (extractedTerms.length >= MAX_TERMS) break;
      }
      if (extractedTerms.length >= MAX_TERMS) break;
    }
    const query = extractedTerms.join(' ');
    return query && Array.from(query).length <= MAX_QUERY_CHARS ? query : undefined;
  }

  return undefined;
}

/** Include ellipsis within the 50-character budget, centered on the earliest matched term when present. */
export function recallExcerpt(text: string, terms: readonly string[] = []): string {
  const clean = shortenArchivedImages(text).replace(/\s+/gu, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= 50) return clean;
  let matchCharOffset = -1;
  let matchCharLen = 0;
  const loweredClean = normalized(clean);
  for (const rawTerm of terms) {
    const term = rawTerm.trim();
    if (!term) continue;
    let idx = clean.indexOf(term);
    if (idx < 0) idx = loweredClean.indexOf(normalized(term));
    if (idx < 0) continue;
    const charIdx = Array.from(clean.slice(0, idx)).length;
    if (matchCharOffset < 0 || charIdx < matchCharOffset) {
      matchCharOffset = charIdx;
      matchCharLen = Array.from(term).length;
    }
  }
  if (matchCharOffset < 0 || matchCharOffset + Math.min(matchCharLen, 20) <= 47) {
    return chars.slice(0, 47).join('') + '...';
  }
  const start = Math.max(0, Math.min(matchCharOffset - 12, chars.length - 47));
  const hasLeft = start > 0;
  const bodyBudget = 50 - (hasLeft ? 3 : 0);
  const remaining = chars.length - start;
  const hasRight = remaining > bodyBudget;
  const sliceLen = hasRight ? bodyBudget - 3 : remaining;
  return `${hasLeft ? '...' : ''}${chars.slice(start, start + sliceLen).join('')}${hasRight ? '...' : ''}`;
}

export async function autoRecall(service: Pick<MemoryService, 'find'>, query: string, turnId?: string, inGroup = false): Promise<string> {
  const page = await service.find({ query, limit: 3 }, turnId);
  const items = page.items.slice(0, 3);
  const remaining = page.remaining + page.items.length - items.length;
  const queryWords = query.split(/\s+/u).filter(Boolean);
  // A wiki excerpt without its page name is unattributable: the same words may live in several pages.
  const lines = items.map((item, index) => {
    const source = item.kind !== 'wiki' || !item.title ? '' : item.sourceId.startsWith('obs:')
      ? `观测「${item.title.replace(/^观测：/u, '')}」`
      : `认识页《${item.title}》`;
    return `${index + 1}. ${source ? `${source} ` : ''}${item.time.slice(0, 10)} ${JSON.stringify(recallExcerpt(item.excerpt, queryWords))}`;
  });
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

const ASCII_WORD = /^[a-z0-9][a-z0-9_-]*$/;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function termMatchesText(normText: string, rawTerm: string): boolean {
  const normTerm = normalized(rawTerm);
  if (!normTerm) return false;
  if (ASCII_WORD.test(normTerm)) {
    return new RegExp(`(?<![a-z0-9])${escapeRegExp(normTerm)}(?![a-z0-9])`).test(normText);
  }
  return normText.includes(normTerm);
}

/** Matches stripped human text against Wiki titles and YAML aliases; returns unique page pointers (max 3). */
export function matchWikiTriggers(text: string, entries: readonly WikiTriggerEntry[], limit = 3): Array<{ term: string; title: string; hint?: string }> {
  const candidate = extractRecallSourceText(text).trim();
  const key = normalized(candidate);
  if (!key || candidate.includes('\0') || !entries.length) return [];
  const seenPages = new Set<string>();
  const matched: Array<{ term: string; title: string; hint?: string }> = [];
  for (const entry of entries) {
    const pageKey = normalized(entry.title);
    if (seenPages.has(pageKey)) continue;
    if (termMatchesText(key, entry.term)) {
      seenPages.add(pageKey);
      matched.push({ term: entry.term, title: entry.title, ...(entry.hint ? { hint: entry.hint } : {}) });
      if (matched.length >= limit) break;
    }
  }
  return matched;
}

/**
 * Wiki-first automatic recall: emits compact 1-line Wiki pointers for matching page titles/aliases first,
 * and falls back to raw literal chat excerpts only for remaining slots when manual triggers also matched.
 */
export async function wikiAutoRecall(
  rawText: string,
  wikiEntries: readonly WikiTriggerEntry[],
  manualQuery: string | undefined,
  service: Pick<MemoryService, 'find'>,
  turnId?: string,
  inGroup = false,
): Promise<string | undefined> {
  const wikiHits = matchWikiTriggers(rawText, wikiEntries, 3);
  if (!wikiHits.length) {
    return manualQuery !== undefined ? autoRecall(service, manualQuery, turnId, inGroup) : undefined;
  }
  const pointerLines = wikiHits.map((hit, index) => `${index + 1}. 提到「${hit.term}」→ [[${hit.title}]]${hit.hint ? `（${hit.hint}）` : ''}，可用 wiki_open 查看`);
  const left = 3 - wikiHits.length;
  const excerptLines: string[] = [];
  let partial = false;
  if (left > 0 && manualQuery !== undefined) {
    const page = await service.find({ query: manualQuery, limit: left }, turnId);
    partial = page.coverage.state === 'partial';
    const words = manualQuery.split(/\s+/u).filter(Boolean);
    for (const item of page.items.slice(0, left)) {
      excerptLines.push(`${pointerLines.length + excerptLines.length + 1}. ${item.time.slice(0, 10)} ${JSON.stringify(recallExcerpt(item.excerpt, words))}`);
    }
  }
  return [
    '【自动联想】程序从这次新消息中匹配的认识页与记忆线索，仅作参考。',
    ...pointerLines,
    ...excerptLines,
    ...(partial ? ['有些记忆来源未能读取，结果可能不全。'] : []),
    '需要细节时先用 wiki_open 打开认识页（顺着 [[链接]] 翻），不够再用 memory_find 查原文；不必强行回忆。',
    ...(inGroup ? [GROUP_PRIVACY] : []),
  ].join('\n');
}
