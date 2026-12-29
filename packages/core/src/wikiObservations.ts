import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { durableWrite } from './life/lifeStore.ts';
import { OutsideWorldError } from './worldScope.ts';

const cleanOneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const normalizedKey = (text: string) => cleanOneLine(text).normalize('NFKC').toLowerCase();

function readJsonLines<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, 'utf8');
  const out: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* skip damaged tail line instead of hiding all entries */ }
  }
  return out;
}

/** Shared in-process queue per path so concurrent sessions never drop an appended line. */
const writeQueues = new Map<string, Promise<void>>();
function enqueue<T>(key: string, work: () => T | Promise<T>): Promise<T> {
  const run = (writeQueues.get(key) ?? Promise.resolve()).then(work);
  const settled = run.then(() => {}, () => {});
  writeQueues.set(key, settled);
  return run.finally(() => { if (writeQueues.get(key) === settled) writeQueues.delete(key); });
}

export const WIKI_OBSERVATIONS_FILE = '_observations.jsonl';
export const OBSERVATION_KINDS = ['fact', 'event', 'preference', 'update', 'negation', 'unresolved'] as const;
export type ObservationKind = typeof OBSERVATION_KINDS[number];
export type ObservationSource = 'review' | 'dream';

const MAX_RETAIN = 1200;
const KEEP_ACKS = 100;
const MAX_SUBJECT_CHARS = 60;
const MAX_CLAIM_CHARS = 300;
const MAX_PREV_CHARS = 120;
const MAX_RAW_DATE_CHARS = 60;
const MAX_ALIASES = 8;
const MAX_ALIAS_CHARS = 32;
const REF_PATTERN = /^m1\.[A-Za-z0-9_-]+$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface WikiObservation {
  type: 'obs';
  id: string;
  date: string;
  rawDate?: string;
  subject: string;
  kind: ObservationKind;
  claim: string;
  previousValue?: string;
  aliases?: string[];
  ref?: string;
  turnId?: string;
  sessionId?: string;
  source: ObservationSource;
  recordedAt: string;
}
interface ObservationAck { type: 'ack'; ids: string[]; at: string; summary?: string }
type ObservationLine = WikiObservation | ObservationAck;

export interface WikiObservationInput {
  date: unknown;
  rawDate?: unknown;
  subject: unknown;
  kind?: unknown;
  claim: unknown;
  previousValue?: unknown;
  aliases?: unknown;
  ref?: unknown;
  turnId?: string;
  sessionId?: string;
  source?: ObservationSource;
}

/** Checks real calendar dates so strings like "yesterday", "last summer", or "2026-02-31" are rejected. */
export function isIsoCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Pure Stage-1 validation: enforces anchored YYYY-MM-DD date, explicit subject, and concise atomic claim. */
export function validateObservation(input: WikiObservationInput): Omit<WikiObservation, 'type' | 'id' | 'recordedAt'> {
  if (typeof input.date !== 'string') throw new Error('date 必须是锚定后的绝对日期 YYYY-MM-DD');
  const date = input.date.trim();
  if (!isIsoCalendarDate(date)) throw new Error(`date 必须是有效的绝对日期 YYYY-MM-DD，不能写相对时间（收到：${date || '空'}）`);

  if (typeof input.subject !== 'string') throw new Error('subject 不能为空，请写清归属主语（如 [伙伴]、[我]、人名、宠物名）');
  const subject = cleanOneLine(input.subject);
  if (!subject || Array.from(subject).length > MAX_SUBJECT_CHARS) throw new Error(`subject 不能为空，且不超过 ${MAX_SUBJECT_CHARS} 字`);

  const rawKind = typeof input.kind === 'string' ? input.kind.trim() : 'fact';
  if (!(OBSERVATION_KINDS as readonly string[]).includes(rawKind)) {
    throw new Error(`kind 必须是 ${OBSERVATION_KINDS.join(' / ')}`);
  }
  const kind = rawKind as ObservationKind;

  if (typeof input.claim !== 'string') throw new Error('claim 不能为空，请写一条原子事实');
  const claim = cleanOneLine(input.claim);
  if (!claim || Array.from(claim).length > MAX_CLAIM_CHARS) throw new Error(`claim 不能为空，且不超过 ${MAX_CLAIM_CHARS} 字`);

  const rawDate = typeof input.rawDate === 'string' ? cleanOneLine(input.rawDate) : '';
  const previousValue = typeof input.previousValue === 'string' ? cleanOneLine(input.previousValue) : '';
  const ref = typeof input.ref === 'string' && REF_PATTERN.test(input.ref.trim()) ? input.ref.trim() : undefined;
  const aliases = Array.isArray(input.aliases)
    ? [...new Set(input.aliases
      .filter((item): item is string => typeof item === 'string')
      .map(cleanOneLine)
      .filter(item => item && Array.from(item).length <= MAX_ALIAS_CHARS))].slice(0, MAX_ALIASES)
    : [];

  return {
    date,
    ...(rawDate ? { rawDate: Array.from(rawDate).slice(0, MAX_RAW_DATE_CHARS).join('') } : {}),
    subject,
    kind,
    claim,
    ...(previousValue ? { previousValue: Array.from(previousValue).slice(0, MAX_PREV_CHARS).join('') } : {}),
    ...(aliases.length ? { aliases } : {}),
    ...(ref ? { ref } : {}),
    ...(input.turnId ? { turnId: input.turnId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    source: input.source ?? 'review',
  };
}

const obsDedupKey = (obs: Pick<WikiObservation, 'date' | 'subject' | 'claim'>) =>
  `${obs.date}|${normalizedKey(obs.subject)}|${normalizedKey(obs.claim)}`;

export function createWikiObservations(deps: { wikiDir: string; now?: () => Date }) {
  const now = deps.now ?? (() => new Date());
  const dir = resolve(deps.wikiDir);
  const queueKey = `${process.platform === 'win32' ? dir.toLowerCase() : dir}#observations`;
  const file = join(dir, WIKI_OBSERVATIONS_FILE);

  const ensureDir = () => mkdirSync(dir, { recursive: true });

  function addBatch(
    inputs: readonly WikiObservationInput[],
    defaults?: { source?: ObservationSource; sessionId?: string; turnId?: string },
  ): Promise<{ added: WikiObservation[]; duplicates: number; rejected: { index: number; reason: string }[] }> {
    return enqueue(queueKey, () => {
      ensureDir();
      const lines = readJsonLines<ObservationLine>(file);
      const seen = new Set(lines.filter((line): line is WikiObservation => line.type === 'obs').map(obsDedupKey));
      const added: WikiObservation[] = [];
      const rejected: { index: number; reason: string }[] = [];
      let duplicates = 0;
      const recordedAt = now().toISOString();
      for (let i = 0; i < inputs.length; i++) {
        try {
          const item = inputs[i]!;
          const valid = validateObservation({
            ...item,
            ...(defaults?.source && !item.source ? { source: defaults.source } : {}),
            ...(defaults?.sessionId && !item.sessionId ? { sessionId: defaults.sessionId } : {}),
            ...(defaults?.turnId && !item.turnId ? { turnId: defaults.turnId } : {}),
          });
          const key = obsDedupKey(valid);
          if (seen.has(key)) { duplicates++; continue; }
          seen.add(key);
          const obs: WikiObservation = { type: 'obs', id: `obs-${randomUUID().slice(0, 8)}`, ...valid, recordedAt };
          lines.push(obs);
          added.push(obs);
        } catch (error) {
          rejected.push({ index: i, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      if (added.length) {
        durableWrite(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
      }
      return { added, duplicates, rejected };
    });
  }

  function pending(limit = 50): WikiObservation[] {
    const lines = readJsonLines<ObservationLine>(file);
    const acked = new Set(lines.flatMap(line => line.type === 'ack' ? line.ids : []));
    return lines.filter((line): line is WikiObservation => line.type === 'obs' && !acked.has(line.id)).slice(0, limit);
  }

  function all(limit = 200): WikiObservation[] {
    const lines = readJsonLines<ObservationLine>(file);
    return lines.filter((line): line is WikiObservation => line.type === 'obs').slice(-limit);
  }

  function ack(idsInput: unknown, summary?: unknown): Promise<{ acked: number; remaining: number }> {
    const rawIds = typeof idsInput === 'string' ? [idsInput] : idsInput;
    if (!Array.isArray(rawIds) || !rawIds.length || rawIds.some(id => typeof id !== 'string' || !id.trim())) {
      throw new Error('ids 请填写已经合并进认识页的观测编号数组');
    }
    const ids = [...new Set((rawIds as string[]).map(id => id.trim()))];
    const cleanSummary = typeof summary === 'string' ? cleanOneLine(summary) : undefined;
    return enqueue(queueKey, () => {
      ensureDir();
      const lines = readJsonLines<ObservationLine>(file);
      const already = new Set(lines.flatMap(line => line.type === 'ack' ? line.ids : []));
      const pendingIds = new Set(lines.filter((line): line is WikiObservation => line.type === 'obs' && !already.has(line.id)).map(line => line.id));
      const matched = ids.filter(id => pendingIds.has(id));
      if (matched.length) {
        lines.push({ type: 'ack', ids: matched, at: now().toISOString(), ...(cleanSummary ? { summary: cleanSummary } : {}) });
        let persisted = lines;
        if (lines.length > MAX_RETAIN) {
          const ackedAll = new Set(lines.flatMap(line => line.type === 'ack' ? line.ids : []));
          const unacked = lines.filter((line): line is WikiObservation => line.type === 'obs' && !ackedAll.has(line.id));
          const recentAcks = lines.filter((line): line is ObservationAck => line.type === 'ack').slice(-KEEP_ACKS);
          persisted = [...unacked, ...recentAcks];
        }
        durableWrite(file, persisted.map(line => JSON.stringify(line)).join('\n') + '\n');
      }
      return { acked: matched.length, remaining: Math.max(0, pendingIds.size - matched.length) };
    });
  }

  function reviewDigest(): string | undefined {
    const items = pending(25);
    const total = pending(MAX_RETAIN).length;
    if (!items.length) return undefined;
    const lines = items.map(obs => {
      const prev = obs.previousValue ? `（前值：${obs.previousValue}）` : '';
      const cite = obs.ref ? ` [mem:${obs.ref}]` : '';
      return `- [${obs.id}] ${obs.date} [${obs.subject}] (${obs.kind}) ${obs.claim}${prev}${cite}`;
    });
    const more = total > items.length ? `\n（另有 ${total - items.length} 条待合并，先合并完这批并用 wiki_obs_done 标记。）` : '';
    return `待合并进认识页的原子观测（${total} 条，合并后调 wiki_obs_done 标记）：\n${lines.join('\n')}${more}`;
  }

  return { file, addBatch, pending, all, ack, reviewDigest };
}
export type WikiObservations = ReturnType<typeof createWikiObservations>;

export interface StoredObservation extends Omit<WikiObservation, 'type' | 'id' | 'recordedAt'> {
  id: string;
  recordedAt?: string;
  acked: boolean;
}

const COVERAGE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'after', 'before',
  'about', 'also', 'very', 'just', 'like', 'more', 'some', 'than', 'then', 'them', 'they',
  'their', 'there', 'what', 'when', 'where', 'which', 'while', 'who', 'have', 'has', 'had',
  'was', 'were', 'are', 'been', 'will', 'would', 'could', 'should', 'not', 'but', 'her',
  'his', 'she', 'him', 'its', 'our', 'your', 'you', 'can', 'all', 'one', 'two', 'new', 'big',
  'last', 'next', 'week', 'year', 'month', 'day', 'night', 'yesterday', 'today', 'tomorrow',
  'weekend', 'summer', 'winter', 'spring', 'autumn', 'fall',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'played', 'plays', 'play', 'playing', 'likes', 'liked', 'loves', 'loved', 'said', 'went',
  'got', 'made', 'does', 'did', 'held', 'tried', 'uses', 'used', 'with', 'only', 'both',
]);

const stripPossessive = (token: string) => token.replace(/(?:'s|’s|[.,;!?()"'“”]+)$/i, '').replace(/^[("'“”]+/, '');

function observationIdFor(raw: { id?: unknown; date: string; subject: string; claim: string }): string {
  if (typeof raw.id === 'string' && raw.id.trim()) return raw.id.trim();
  return `obs-h-${createHash('sha256').update(obsDedupKey(raw)).digest('hex').slice(0, 12)}`;
}

/** Formats one observation as a concise line matching `reviewDigest()` style. */
export function formatObservationLine(obs: Pick<WikiObservation, 'date' | 'subject' | 'kind' | 'claim' | 'previousValue' | 'ref'>): string {
  const prev = obs.previousValue ? `（前值：${obs.previousValue}）` : '';
  const cite = obs.ref ? ` [mem:${obs.ref}]` : '';
  return `${obs.date} [${obs.subject}] (${obs.kind}) ${obs.claim}${prev}${cite}`;
}

/** Full searchable/readable representation of one observation (includes aliases and rawDate on line 2 when present). */
export function formatObservationFull(obs: Pick<WikiObservation, 'date' | 'rawDate' | 'subject' | 'kind' | 'claim' | 'previousValue' | 'aliases' | 'ref'>): string {
  const extra: string[] = [];
  if (obs.rawDate) extra.push(`原时间词：${obs.rawDate}`);
  if (obs.aliases?.length) extra.push(`关键词：${obs.aliases.join('、')}`);
  return extra.length ? `${formatObservationLine(obs)}\n${extra.join('；')}` : formatObservationLine(obs);
}

/**
 * Reads all unique observations from `<wikiDir>/_observations.jsonl`.
 * Accepts both runtime `createWikiObservations` lines (`type: 'obs'`) and Dreaming lines without `type`/`id`.
 */
export function readObservationsFile(wikiDir: string): StoredObservation[] {
  const file = join(resolve(wikiDir), WIKI_OBSERVATIONS_FILE);
  const lines = readJsonLines<Record<string, unknown>>(file);
  const ackedIds = new Set<string>();
  for (const line of lines) {
    if (line.type === 'ack' && Array.isArray(line.ids)) {
      for (const id of line.ids) if (typeof id === 'string') ackedIds.add(id);
    }
  }
  const seen = new Set<string>();
  const out: StoredObservation[] = [];
  for (const line of lines) {
    if (line.type === 'ack') continue;
    if (typeof line.date !== 'string' || typeof line.subject !== 'string' || typeof line.claim !== 'string') continue;
    const date = line.date.trim();
    const subject = cleanOneLine(line.subject);
    const claim = cleanOneLine(line.claim);
    if (!isIsoCalendarDate(date) || !subject || !claim) continue;
    const key = obsDedupKey({ date, subject, claim });
    if (seen.has(key)) continue;
    seen.add(key);
    const rawKind = typeof line.kind === 'string' && (OBSERVATION_KINDS as readonly string[]).includes(line.kind)
      ? line.kind as ObservationKind
      : 'fact';
    const id = observationIdFor({ id: line.id, date, subject, claim });
    const rawDate = typeof line.rawDate === 'string' ? cleanOneLine(line.rawDate) : '';
    const previousValue = typeof line.previousValue === 'string' ? cleanOneLine(line.previousValue) : '';
    const ref = typeof line.ref === 'string' && REF_PATTERN.test(line.ref.trim()) ? line.ref.trim() : undefined;
    const aliases = Array.isArray(line.aliases)
      ? [...new Set(line.aliases.filter((a): a is string => typeof a === 'string').map(cleanOneLine).filter(Boolean))].slice(0, MAX_ALIASES)
      : [];
    const source: ObservationSource = line.source === 'dream' ? 'dream' : 'review';
    out.push({
      id,
      date,
      ...(rawDate ? { rawDate } : {}),
      subject,
      kind: rawKind,
      claim,
      ...(previousValue ? { previousValue } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(ref ? { ref } : {}),
      ...(typeof line.turnId === 'string' ? { turnId: line.turnId } : {}),
      ...(typeof line.sessionId === 'string' ? { sessionId: line.sessionId } : {}),
      source,
      ...(typeof line.recordedAt === 'string' ? { recordedAt: line.recordedAt } : {}),
      acked: ackedIds.has(id),
    });
  }
  return out;
}

/** Per-instance stat-keyed cache over `<wikiDir>/_observations.jsonl` (no module-level mutable state). */
export function createObservationCache(wikiDir: string) {
  const file = join(resolve(wikiDir), WIKI_OBSERVATIONS_FILE);
  let lastStat = '';
  let cached: StoredObservation[] = [];
  async function load(): Promise<{ items: StoredObservation[]; stat: string }> {
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) {
      lastStat = 'none';
      cached = [];
      return { items: cached, stat: lastStat };
    }
    const curStat = `${info.size}:${info.mtimeMs}`;
    if (curStat !== lastStat) {
      cached = readObservationsFile(wikiDir);
      lastStat = curStat;
    }
    return { items: cached, stat: lastStat };
  }
  return { file, load };
}

function entityAnchors(
  obs: Pick<WikiObservation, 'subject' | 'claim' | 'aliases'>,
  subjectTokens: ReadonlySet<string>,
): string[] {
  const anchors = new Set<string>();
  const collect = (text: string, allowStartCap: boolean) => {
    const matches = [...text.matchAll(/[A-Za-z0-9][A-Za-z0-9:+._'-]*/g)];
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i]!;
      const cleaned = stripPossessive(m[0]);
      if (cleaned.length < 2) continue;
      const lower = cleaned.toLowerCase();
      if (COVERAGE_STOPWORDS.has(lower) || subjectTokens.has(lower)) continue;
      const hasDigitOrCode = /:\w|\d{2,}/.test(cleaned);
      const isCap = /^[A-Z][A-Za-z0-9:+._'-]*$/.test(cleaned);
      const atSentenceStart = i === 0 || /[.!?]\s+$/.test(text.slice(0, m.index ?? 0));
      if (hasDigitOrCode || (isCap && (allowStartCap || !atSentenceStart))) {
        anchors.add(lower);
      }
    }
  };
  collect(obs.claim, false);
  for (const alias of obs.aliases ?? []) collect(alias, true);
  return [...anchors];
}

function claimContentTokens(obs: Pick<WikiObservation, 'subject' | 'claim'>, subjectTokens: ReadonlySet<string>): { ascii: string[]; cjk: string[] } {
  const ascii = new Set<string>();
  for (const m of obs.claim.matchAll(/[A-Za-z0-9][A-Za-z0-9:+._'-]*/g)) {
    const lower = stripPossessive(m[0]).toLowerCase();
    if (lower.length < 4 || COVERAGE_STOPWORDS.has(lower) || subjectTokens.has(lower)) continue;
    ascii.add(lower);
  }
  const cjk = new Set<string>();
  for (const m of obs.claim.matchAll(/\p{Script=Han}{2,}/gu)) {
    const chars = Array.from(m[0]);
    for (let i = 0; i < chars.length - 1; i++) cjk.add(chars[i]! + chars[i + 1]!);
  }
  return { ascii: [...ascii], cjk: [...cjk] };
}

/**
 * Pure mechanical check: flags observations whose named entities/codes or core claim terms
 * do not appear in any non-index wiki page (title + body). Does NOT trust shared `[mem:ref]`
 * alone because one chat message often produces multiple distinct observations.
 */
export function uncoveredObservations<T extends Pick<WikiObservation, 'date' | 'subject' | 'claim' | 'aliases'>>(
  observations: readonly T[],
  wikiDocs: readonly { title: string; content: string }[],
): T[] {
  const wikiTextLower = wikiDocs
    .filter(doc => doc.title.trim().toLowerCase() !== '目录')
    .map(doc => `${doc.title}\n${doc.content}`)
    .join('\n')
    .normalize('NFKC')
    .toLowerCase();
  if (!wikiTextLower) return [...observations];
  const wikiCjkCount = (wikiTextLower.match(/\p{Script=Han}/gu) ?? []).length;
  const wikiAsciiCount = (wikiTextLower.match(/[a-z]{3,}/g) ?? []).length;
  const wikiMostlyCjk = wikiCjkCount > wikiAsciiCount;
  const missing: T[] = [];
  for (const obs of observations) {
    if (wikiTextLower.includes(normalizedKey(obs.claim))) continue;
    const subjectTokens = new Set(
      [...obs.subject.matchAll(/[A-Za-z0-9]+/g)].map(m => m[0].toLowerCase()),
    );
    const anchors = entityAnchors(obs, subjectTokens);
    if (anchors.some(anchor => !wikiTextLower.includes(anchor))) {
      missing.push(obs);
      continue;
    }
    // Cross-lingual wiki (e.g. Chinese prose summarizing English observations): only enforce entity/code anchors.
    const claimHasCjk = /\p{Script=Han}/u.test(obs.claim);
    if (wikiMostlyCjk && !claimHasCjk) continue;
    const { ascii, cjk } = claimContentTokens(obs, subjectTokens);
    const total = ascii.length + cjk.length;
    if (total === 0) continue;
    let hit = 0;
    for (const token of ascii) {
      if (wikiTextLower.includes(token) || (token.length >= 6 && wikiTextLower.includes(token.slice(0, 5)))) hit++;
    }
    for (const bigram of cjk) {
      if (wikiTextLower.includes(bigram)) hit++;
    }
    if (hit / total < 0.5) missing.push(obs);
  }
  return missing;
}

/** Short lint message listing uncovered observations without repeating everything. */
export function formatUncoveredObservations(
  uncovered: readonly Pick<WikiObservation, 'date' | 'subject' | 'claim'>[],
  limit = 5,
): string | undefined {
  if (!uncovered.length) return undefined;
  const shown = uncovered.slice(0, limit).map(o => `${o.date} [${o.subject}] ${o.claim}`).join('；');
  const more = uncovered.length > limit ? ` 等 ${uncovered.length} 条` : '';
  return `另有 ${uncovered.length} 条原子观测尚未写进认识页：${shown}${more}（可用 memory_find 查到，整理时补进对应页）。`;
}

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

/** Two-stage wiki observation tools available in any world session (`wiki_obs_add`, `wiki_obs_done`). */
export function wikiObservationTools(
  observations: WikiObservations,
  deps: { inside(): boolean; sessionId?: string; turnId?(): string | undefined },
): ToolDefinition[] {
  return [
    defineTool({
      name: 'wiki_obs_add',
      description: 'Record structured atomic observations (`认识/_observations.jsonl`) before or while updating wiki pages. Every item MUST use an anchored absolute YYYY-MM-DD date (never "yesterday" or "last summer"), an explicit subject owner, a kind, and a concise atomic claim. Preserve previousValue on updates and cite original memory ref (`m1.xxx`) when known.',
      parameters: {
        items: {
          type: 'array',
          required: true,
          description: 'Batch of atomic observations extracted from conversations.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              date: { type: 'string', required: true, description: 'Anchored absolute date YYYY-MM-DD.' },
              rawDate: { type: 'string', description: 'Original relative phrase if resolved (e.g. "last summer").' },
              subject: { type: 'string', required: true, description: 'Explicit owner, e.g. [伙伴], [我], person name, or pet name.' },
              kind: { type: 'string', enum: [...OBSERVATION_KINDS], description: 'fact | event | preference | update | negation | unresolved' },
              claim: { type: 'string', required: true, description: 'Concise atomic fact (max 300 chars).' },
              previousValue: { type: 'string', description: 'Prior confirmed value/status when kind is update.' },
              aliases: { type: 'array', items: { type: 'string' }, description: 'Optional short core entity keywords.' },
              ref: { type: 'string', description: 'Optional archive ref m1.xxx.' },
            },
          },
        },
      },
      output,
      execute: async input => {
        if (!deps.inside()) throw new OutsideWorldError();
        if (!Array.isArray(input.items) || !input.items.length) throw new Error('items 请提供非空观测数组');
        const res = await observations.addBatch(input.items as unknown as WikiObservationInput[], {
          source: 'review',
          ...(deps.sessionId ? { sessionId: deps.sessionId } : {}),
          ...(deps.turnId?.() ? { turnId: deps.turnId() } : {}),
        });
        const parts = [`已记录原子观测 ${res.added.length} 条（重复跳过 ${res.duplicates} 条）`];
        if (res.added.length) parts.push(`编号：${res.added.map(o => o.id).join('、')}`);
        if (res.rejected.length) parts.push(`拒绝 ${res.rejected.length} 条：${res.rejected.map(r => `#${r.index} ${r.reason}`).join('；')}`);
        return parts.join('；') + '。';
      },
    }),
    defineTool({
      name: 'wiki_obs_done',
      description: 'Mark atomic observation IDs as merged into `认识/` pages.',
      parameters: {
        ids: { type: 'array', items: { type: 'string' }, required: true, description: 'Merged observation IDs (e.g. ["obs-1234abcd"]).' },
        summary: { type: 'string', description: 'Optional brief summary.' },
      },
      output,
      execute: async input => {
        if (!deps.inside()) throw new OutsideWorldError();
        const res = await observations.ack(input.ids, input.summary);
        return `已标记合并观测 ${res.acked} 条，剩余待合并 ${res.remaining} 条。`;
      },
    }),
  ];
}
