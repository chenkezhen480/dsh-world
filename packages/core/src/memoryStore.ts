import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { formatLocalTime } from './timeContext.ts';
import type { ConversationRecord } from './types.ts';
import { NON_BLANK_CONTENT } from './archiveContent.ts';

/** `wiki`: her pages of what she has come to understand about someone or something (`<room>/认识/`). */
export const MEMORY_KINDS = ['conversation', 'diary', 'wiki'] as const;
export type MemoryKind = typeof MEMORY_KINDS[number];
/** `message`: when the line was said. `diaryDate`: the day in a diary's file name. `fileObserved`: when the file last changed. */
export type TimeBasis = 'message' | 'diaryDate' | 'fileObserved';
export type MemoryErrorCode = 'invalidQuery' | 'invalidRef' | 'invalidCursor' | 'cursorExpired' | 'notFound' | 'outOfScope' | 'sourceChanged' | 'scopeChanged' | 'readFailed';
export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  constructor(code: MemoryErrorCode, message: string, options?: ErrorOptions) { super(message, options); this.name = 'MemoryError'; this.code = code; }
}
export interface MemoryStatus {
  state: 'ready' | 'partial';
  failures: { sourceId: string; message: string }[];
  checkedAt: string;
}
/** Where a chat line came from: only what the record itself carries. */
export interface MemoryOrigin {
  sessionId?: string; role?: 'user' | 'assistant'; speakerId?: string; speakerName?: string; channel?: string;
  conversationId?: string; conversationName?: string; conversationType?: string;
}
export interface MemoryItemMeta {
  ref: string; sourceId: string; kind: MemoryKind; title: string; time: string; timeBasis: TimeBasis; current: boolean;
  turnId?: string; origin?: MemoryOrigin; version?: number;
  /** Words of a query of several that its best place lacks; absent when it has them all, or the query was one word. */
  missing?: string[];
  /** The matching diary cue, only on a query that explicitly asks for feelings. */
  matchedFeeling?: string;
  /** A wiki page's links each way and what they miss. */
  related?: import('./wiki.ts').PageRelations;
}
export interface MemoryItem extends MemoryItemMeta { excerpt: string }
export interface FindParams {
  /** `terms`: the query's words (`queryTerms`), given whenever `query` is; the query itself is kept for page cursors. */
  query?: string; terms?: readonly string[]; kinds?: readonly MemoryKind[]; fromMs?: number; toMs?: number; sourceId?: string; turnId?: string; linkedTo?: string;
  /** Optional diary cue terms; ignored by the chat store. */
  feeling?: string; feelingTerms?: readonly string[];
  /** Filter archived chat lines only; group participants can also have role=user. */
  role?: ConversationRecord['role'];
  order: 'newest' | 'oldest'; limit: number; cursor?: string;
  /** The turn under way in the session that asks: its lines are already in front of her, so finding them again only takes a slot. */
  exceptTurnId?: string;
}
export interface ReadResult {
  ref: string; sourceId: string; kind: MemoryKind; version: string; title: string; time: string; timeBasis: TimeBasis; current: boolean;
  content: string; turnId?: string; origin?: MemoryOrigin;
}

export const MAX_QUERY_CHARS = 200;
export const EXCERPT_CHARS = 300;
const MAX_LINKS_PER_DOC = 200;
export const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const encodeRef = (parts: unknown[]) => 'm1.' + Buffer.from(JSON.stringify(parts)).toString('base64url');
export function decodeRef(ref: string): { kind: 'c'; recordId: string; hash: string } | { kind: 'a'; sourceId: string; hash: string } {
  try {
    if (!ref.startsWith('m1.')) throw new Error('prefix');
    const parts = JSON.parse(Buffer.from(ref.slice(3), 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(parts) && typeof parts[1] === 'string' && typeof parts[2] === 'string') {
      if (parts[0] === 'c') return { kind: 'c', recordId: parts[1], hash: parts[2] };
      if (parts[0] === 'a') return { kind: 'a', sourceId: parts[1], hash: parts[2] };
    }
  } catch { /* falls through */ }
  throw new MemoryError('invalidRef', '引用无效：这不是 memory_find 给出的 ref');
}
/** A ref is bound to the text it showed, so a revised line or an edited file is told apart from the one that was cited. */
const hashOf = (content: string) => sha(content).slice(0, 12);
export const chatRef = (recordId: string, content: string) => encodeRef(['c', recordId, hashOf(content)]);
export const fileRef = (sourceId: string, content: string) => encodeRef(['a', sourceId, hashOf(content)]);

/** Explicit links only: a line `引用：memory:<ref> memory:<ref>`. */
export function extractLinks(content: string): string[] {
  const found = new Set<string>();
  for (const line of content.matchAll(/^引用[：:][ \t]*(.+)$/gm)) {
    for (const token of line[1]!.matchAll(/memory:(m1\.[A-Za-z0-9_-]+)/g)) { found.add(token[1]!); if (found.size >= MAX_LINKS_PER_DOC) return [...found]; }
  }
  return [...found];
}
/**
 * The pages one of her wiki pages names, as `[[标题]]`: by title, not by ref, since a ref is bound to the text it showed
 * and a page is meant to be revised. The title is the page's file name without `.md`.
 */
export function extractPageLinks(content: string): string[] {
  const found = new Set<string>();
  for (const match of content.matchAll(/\[\[([^[\]\r\n]{1,80})\]\]/g)) {
    const title = match[1]!.trim();
    if (title) found.add(title);
    if (found.size >= MAX_LINKS_PER_DOC) break;
  }
  return [...found];
}
/** The instant a local calendar day starts in the zone, with the offset it has then. */
export function localDayStart(date: string, timeZone: string): { ms: number; time: string } | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const guess = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(guess) || new Date(guess).toISOString().slice(0, 10) !== date) return undefined;
  const offsetMs = (at: number) => { const text = formatLocalTime(new Date(at), timeZone); return Date.parse(text.slice(0, 19) + 'Z') - Math.floor(at / 1000) * 1000; };
  let ms = guess - offsetMs(guess);
  ms = guess - offsetMs(ms);
  const time = formatLocalTime(new Date(ms), timeZone);
  return { ms, time: time.startsWith(date) ? time : `${date}T00:00:00${time.slice(19)}` };
}
/** A window of `EXCERPT_CHARS` characters around `at` (where the match is, or the start), cut on whole characters. */
export function excerptOf(content: string, at = 0): string {
  const lead = Array.from(content.slice(Math.max(0, at - 400), at)).length;
  const from = Math.max(0, lead - 100);
  return Array.from(content.slice(Math.max(0, at - 400), at + 1200)).slice(from, from + EXCERPT_CHARS).join('');
}
const originOf = (record: ConversationRecord): MemoryOrigin => ({
  sessionId: record.sourceSessionId, role: record.role,
  ...(record.speakerId ? { speakerId: record.speakerId } : {}), ...(record.speakerName ? { speakerName: record.speakerName } : {}), ...(record.channel ? { channel: record.channel } : {}),
  ...(record.conversationId ? { conversationId: record.conversationId } : {}), ...(record.conversationName ? { conversationName: record.conversationName } : {}), ...(record.conversationType ? { conversationType: record.conversationType } : {}),
});
/** SQLite's own normal form of a timestamp (UTC, milliseconds), so lines stored with any offset compare as the same instants. */
const SQL_INSTANT = "strftime('%Y-%m-%dT%H:%M:%f', occurredAt)";
const instant = (ms: number) => new Date(ms).toISOString().slice(0, 23);
const SESSION = "json_extract(body, '$.sourceSessionId')";
const HAS_TERM = "instr(json_extract(body, '$.content'), ?)>0";

/**
 * Chat lines are searched where they already are: the archive's `records` table, by scanning. Nothing is copied or
 * indexed, so there is nothing to build, migrate or rebuild; an archive from before this existed answers at once.
 */
export function createMemoryStore(db: DatabaseSync, deps: { timeZone: string }) {
  const { timeZone } = deps;
  let sessionCache: { head: number; ids: string[] } | undefined;
  const head = () => Number(db.prepare('SELECT COALESCE(MAX(sequence), 0) AS n FROM records').get()?.n);
  const recordOf = (body: string) => JSON.parse(body) as ConversationRecord;

  /** The newest line the archive has; a page cursor stays inside the lines that existed when it was taken. */
  const snapshot = () => {
    const row = db.prepare("SELECT (SELECT COALESCE(MAX(sequence), 0) FROM records) AS head, value AS revisions FROM archiveMeta WHERE key='revision'").get()!;
    return { head: Number(row.head), revisions: Number(row.revisions) };
  };
  /** Chat sessions that have lines; the caller decides which of them it may see. */
  function sessionIds(): string[] {
    const now = head();
    if (sessionCache?.head !== now) sessionCache = { head: now, ids: (db.prepare(`SELECT DISTINCT ${SESSION} AS sessionId FROM records`).all() as unknown as { sessionId: string }[]).map(row => row.sessionId) };
    return sessionCache.ids;
  }

  function findFilter(params: FindParams, sessions: readonly string[], upTo: number) {
    const where = [`${SESSION} IN (SELECT value FROM json_each(?))`, 'sequence<=?', NON_BLANK_CONTENT];
    const values: (string | number)[] = [JSON.stringify(sessions), upTo];
    if (params.role) { where.push("json_extract(body, '$.role')=?"); values.push(params.role); }
    if (params.sourceId) { where.push(`${SESSION}=?`); values.push(params.sourceId.slice('chat:'.length)); }
    if (params.fromMs !== undefined) { where.push(`${SQL_INSTANT}>=?`); values.push(instant(params.fromMs)); }
    if (params.toMs !== undefined) { where.push(`${SQL_INSTANT}<?`); values.push(instant(params.toMs)); }
    if (params.turnId) { where.push('turnId=?'); values.push(params.turnId); }
    if (params.exceptTurnId) { where.push('turnId<>?'); values.push(params.exceptTurnId); }
    const terms = params.terms ?? [];
    if (terms.length) { where.push(terms.length === 1 ? HAS_TERM : `(${terms.map(() => HAS_TERM).join(' OR ')})`); values.push(...terms); }
    return { where: where.join(' AND '), values };
  }
  /** The matching lines of the given sessions in the asked order, at most `take` of them, never past `upTo`. */
  function find(params: FindParams, sessions: readonly string[], upTo: number, take: number): ConversationRecord[] {
    const { where, values } = findFilter(params, sessions, upTo);
    const terms = params.terms ?? [];
    const way = params.order === 'newest' ? 'DESC' : 'ASC';
    // Lines with more of the words come first, so the limit keeps the best: `bestMatch` on one line, in SQL.
    const ranked = terms.length > 1 && !params.turnId;
    const order = params.turnId ? `sourceSeq ${way}, sequence ${way}` : `${ranked ? `(${terms.map(() => `(${HAS_TERM})`).join('+')}) DESC, ` : ''}${SQL_INSTANT} ${way}, recordId ${way}`;
    const rows = db.prepare(`SELECT body FROM records WHERE ${where} ORDER BY ${order} LIMIT ?`).all(...values, ...(ranked ? terms : []), take) as unknown as { body: string }[];
    return rows.map(row => recordOf(row.body));
  }
  function between(fromMs: number, toMs: number, sessions: readonly string[]): ConversationRecord[] {
    if (!sessions.length) return [];
    const rows = db.prepare(`SELECT body FROM records WHERE ${SESSION} IN (SELECT value FROM json_each(?)) AND ${NON_BLANK_CONTENT} AND ${SQL_INSTANT}>=? AND ${SQL_INSTANT}<? ORDER BY ${SQL_INSTANT} ASC, sourceSeq ASC, recordId ASC`)
      .all(JSON.stringify(sessions), instant(fromMs), instant(toMs)) as unknown as { body: string }[];
    return rows.map(row => recordOf(row.body));
  }
  function count(params: FindParams, sessions: readonly string[], upTo: number): number {
    const { where, values } = findFilter(params, sessions, upTo);
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM records WHERE ${where}`).get(...values)?.n);
  }
  function has(params: FindParams, sessions: readonly string[]): boolean {
    const { where, values } = findFilter(params, sessions, head());
    return Boolean(db.prepare(`SELECT 1 FROM records WHERE ${where} LIMIT 1`).get(...values));
  }
  function earliest(sessions: readonly string[]): number | undefined {
    if (!sessions.length) return undefined;
    const row = db.prepare(`SELECT MIN(${SQL_INSTANT}) AS first FROM records WHERE ${SESSION} IN (SELECT value FROM json_each(?)) AND ${NON_BLANK_CONTENT}`)
      .get(JSON.stringify(sessions)) as { first?: string | null } | undefined;
    if (!row?.first) return undefined;
    const ms = Date.parse(`${row.first}Z`);
    return Number.isFinite(ms) ? ms : undefined;
  }
  function item(record: ConversationRecord): MemoryItemMeta {
    const timeMs = Date.parse(record.occurredAt);
    return {
      ref: chatRef(record.recordId, record.content), sourceId: `chat:${record.sourceSessionId}`, kind: 'conversation', title: record.speakerName ?? (record.role === 'assistant' ? 'assistant' : 'user'),
      time: formatLocalTime(new Date(timeMs), timeZone), timeBasis: 'message', current: true, turnId: record.turnId, origin: originOf(record),
    };
  }
  const byRecordId = (recordId: string): ConversationRecord | undefined => {
    const row = db.prepare('SELECT body FROM records WHERE recordId=? LIMIT 1').get(recordId) as { body: string } | undefined;
    return row && recordOf(row.body);
  };
  /** The chat session a ref points into, when it is a chat line that still exists. */
  function refSession(ref: string): string | undefined {
    const decoded = decodeRef(ref);
    return decoded.kind === 'c' ? byRecordId(decoded.recordId)?.sourceSessionId : undefined;
  }
  /** What a chat ref points at, if the caller may see its session and the line still reads as it did when cited. */
  function read(ref: string, canSee: (sessionId: string) => boolean): ReadResult {
    const decoded = decodeRef(ref);
    if (decoded.kind !== 'c') throw new MemoryError('invalidRef', '这不是聊天的引用');
    const record = byRecordId(decoded.recordId);
    if (!record) throw new MemoryError('notFound', '这条引用对应的聊天不存在');
    if (!canSee(record.sourceSessionId)) throw new MemoryError('outOfScope', '这条聊天不在当前可读范围内');
    if (hashOf(record.content) !== decoded.hash) throw new MemoryError('sourceChanged', '这条聊天在引用之后被修订过，旧版正文没有保留（sourceChanged）');
    const timeMs = Date.parse(record.occurredAt);
    return {
      ref, sourceId: `chat:${record.sourceSessionId}`, kind: 'conversation', version: decoded.hash, title: record.speakerName ?? record.role, time: formatLocalTime(new Date(timeMs), timeZone),
      timeBasis: 'message', current: true, content: record.content, turnId: record.turnId, origin: originOf(record),
    };
  }
  return { find, between, count, has, earliest, item, byRecordId, refSession, read, sessionIds, snapshot };
}
export type MemoryStore = ReturnType<typeof createMemoryStore>;
