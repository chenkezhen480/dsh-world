import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { formatLocalTime } from './timeContext.ts';
import type { ConversationRecord } from './types.ts';
import { NON_BLANK_CONTENT } from './archiveContent.ts';
import { FTS_VERSION, ftsMatchExpression, tokenizeForFts } from './memoryFts.ts';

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

/** Explicit links only: a line `引用：memory:<ref> ...` or an inline `mem:<ref>` citation tag (e.g. `[mem:m1.xxx]`). */
export function extractLinks(content: string): string[] {
  const found = new Set<string>();
  for (const line of content.matchAll(/^引用[：:][ \t]*(.+)$/gm)) {
    for (const token of line[1]!.matchAll(/memory:(m1\.[A-Za-z0-9_-]+)/g)) { found.add(token[1]!); if (found.size >= MAX_LINKS_PER_DOC) return [...found]; }
  }
  for (const token of content.matchAll(/\bmem:(m1\.[A-Za-z0-9_-]+)/g)) {
    found.add(token[1]!);
    if (found.size >= MAX_LINKS_PER_DOC) return [...found];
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
const TURN_HAS_TERM = "EXISTS (SELECT 1 FROM records r2 WHERE r2.turnId=records.turnId AND instr(json_extract(r2.body, '$.content'), ?)>0)";

export interface FtsStatus { state: 'ready' | 'building'; indexedSeq: number; headSeq: number }
export interface MemoryFindResult { records: ConversationRecord[]; method: 'fts' | 'scan' | 'browse' }

/**
 * Chat lines are searched directly against `records`, accelerated by the rebuildable `recordsFts`
 * (FTS5/BM25) derived index when caught up. Nothing in `records` is ever rewritten or deleted; while an
 * existing archive finishes building `recordsFts` in batches, queries fall back cleanly to literal scan.
 */
export function createMemoryStore(db: DatabaseSync, deps: { timeZone: string }) {
  const { timeZone } = deps;
  let sessionCache: { head: number; ids: string[] } | undefined;
  const head = () => Number(db.prepare('SELECT COALESCE(MAX(sequence), 0) AS n FROM records').get()?.n);
  const ftsSeq = () => Number(db.prepare("SELECT value FROM archiveMeta WHERE key='ftsSeq'").get()?.value ?? 0);
  const ftsStatus = (): FtsStatus => {
    const indexedSeq = ftsSeq();
    const headSeq = head();
    return { state: indexedSeq >= headSeq ? 'ready' : 'building', indexedSeq, headSeq };
  };
  const ftsReady = () => ftsStatus().state === 'ready';
  const recordOf = (body: string) => JSON.parse(body) as ConversationRecord;

  /** Indexes up to `limit` unindexed rows from `records` into `recordsFts`; safe to pause and resume. */
  function syncFtsBatch(limit = 2000): { indexed: number; done: boolean; indexedSeq: number; headSeq: number } {
    const currentSeq = ftsSeq();
    const rows = db.prepare('SELECT sequence, body FROM records WHERE sequence>? ORDER BY sequence LIMIT ?')
      .all(currentSeq, limit) as unknown as { sequence: number; body: string }[];
    if (!rows.length) {
      const h = head();
      if (currentSeq < h) db.prepare("UPDATE archiveMeta SET value=? WHERE key='ftsSeq'").run(h);
      return { indexed: 0, done: true, indexedSeq: Math.max(currentSeq, h), headSeq: h };
    }
    let last = currentSeq;
    db.exec('BEGIN IMMEDIATE');
    try {
      const insert = db.prepare('INSERT OR REPLACE INTO recordsFts(rowid, text) VALUES (?,?)');
      for (const row of rows) {
        insert.run(row.sequence, tokenizeForFts(recordOf(row.body).content));
        last = row.sequence;
      }
      db.prepare("INSERT OR REPLACE INTO archiveMeta(key, value) VALUES ('ftsVersion', ?)").run(FTS_VERSION);
      db.prepare("INSERT OR REPLACE INTO archiveMeta(key, value) VALUES ('ftsSeq', ?)").run(last);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const h = head();
    return { indexed: rows.length, done: last >= h, indexedSeq: last, headSeq: h };
  }
  /** Drops and rebuilds `recordsFts` completely from `records` in bounded batches. */
  function rebuildFts(batchSize = 2000): number {
    db.exec("DELETE FROM recordsFts; INSERT OR REPLACE INTO archiveMeta(key, value) VALUES ('ftsSeq', 0);");
    let total = 0;
    while (true) {
      const step = syncFtsBatch(batchSize);
      total += step.indexed;
      if (step.done) break;
    }
    return total;
  }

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

  function findFilter(params: FindParams, sessions: readonly string[], upTo: number, options: { preferOrderIndex?: boolean; prefix?: string; includeTerms?: boolean } = {}) {
    const p = options.prefix ? `${options.prefix}.` : '';
    const sessionExpr = `json_extract(${p}body, '$.sourceSessionId')`;
    const instantExpr = `strftime('%Y-%m-%dT%H:%M:%f', ${p}occurredAt)`;
    const nonBlankExpr = options.prefix ? NON_BLANK_CONTENT.replace(/\bbody\b/g, `${p}body`) : NON_BLANK_CONTENT;
    // Unary `+` stops SQLite from preferring a rowid range scan + temp B-tree sort over `recordInstantOrder`.
    const seqBound = options.preferOrderIndex ? `+${p}sequence<=?` : `${p}sequence<=?`;
    const where = [`${sessionExpr} IN (SELECT value FROM json_each(?))`, seqBound, nonBlankExpr];
    const values: (string | number)[] = [JSON.stringify(sessions), upTo];
    if (params.role) { where.push(`json_extract(${p}body, '$.role')=?`); values.push(params.role); }
    if (params.sourceId) { where.push(`${sessionExpr}=?`); values.push(params.sourceId.slice('chat:'.length)); }
    if (params.fromMs !== undefined) { where.push(`${instantExpr}>=?`); values.push(instant(params.fromMs)); }
    if (params.toMs !== undefined) { where.push(`${instantExpr}<?`); values.push(instant(params.toMs)); }
    if (params.turnId) { where.push(`${p}turnId=?`); values.push(params.turnId); }
    if (params.exceptTurnId) { where.push(`${p}turnId<>?`); values.push(params.exceptTurnId); }
    const terms = params.terms ?? [];
    if (options.includeTerms !== false && terms.length) {
      const hasTerm = `instr(json_extract(${p}body, '$.content'), ?)>0`;
      where.push(terms.length === 1 ? hasTerm : `(${terms.map(() => hasTerm).join(' OR ')})`);
      values.push(...terms);
    }
    return { where: where.join(' AND '), values, instantExpr };
  }
  function findWithMethod(params: FindParams, sessions: readonly string[], upTo: number, take: number): MemoryFindResult {
    const terms = params.terms ?? [];
    const way = params.order === 'newest' ? 'DESC' : 'ASC';
    const fts = !params.turnId && terms.length ? (ftsReady() ? ftsMatchExpression(terms) : undefined) : undefined;
    if (fts) {
      const { where, values, instantExpr } = findFilter(params, sessions, upTo, { prefix: 'r', includeTerms: false });
      if (terms.length === 1) {
        const rows = db.prepare(
          `SELECT r.body FROM recordsFts f JOIN records r ON r.sequence = f.rowid WHERE recordsFts MATCH ? AND ${where} ORDER BY ${instantExpr} ${way}, r.recordId ${way} LIMIT ?`,
        ).all(fts.or, ...values, take) as unknown as { body: string }[];
        return { records: rows.map(row => recordOf(row.body)), method: 'fts' };
      }
      // Rank by exact turn_hits -> row_hits -> timestamp/recordId so pagination strictly matches `memory.ts`
      // without BM25 page drift or starving cross-line turns. `MATERIALIZED` + `CROSS JOIN` keeps SQLite on
      // rowid PK lookups instead of scanning `turnOrder` across the whole archive.
      const unionBranches = fts.terms.map((_, i) => `SELECT rowid AS seq, ${i} AS termIdx FROM recordsFts WHERE recordsFts MATCH ?`).join(' UNION ALL ');
      const sql = `
        WITH termHits(seq, termIdx) AS MATERIALIZED (${unionBranches}),
        enriched(seq, turnId, termIdx) AS MATERIALIZED (
          SELECT r.sequence, r.turnId, th.termIdx
          FROM termHits th
          CROSS JOIN records r ON r.sequence = th.seq
          WHERE ${NON_BLANK_CONTENT.replace(/\bbody\b/g, 'r.body')}
        ),
        rowHits(seq, hits) AS (SELECT seq, COUNT(DISTINCT termIdx) FROM enriched GROUP BY seq),
        turnTermHits(turnId, hits) AS (SELECT turnId, COUNT(DISTINCT termIdx) FROM enriched GROUP BY turnId)
        SELECT r.body
        FROM rowHits rh
        CROSS JOIN records r ON r.sequence = rh.seq
        JOIN turnTermHits tth ON tth.turnId = r.turnId
        WHERE ${where}
        ORDER BY tth.hits DESC, rh.hits DESC, ${instantExpr} ${way}, r.recordId ${way}
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...fts.terms, ...values, take) as unknown as { body: string }[];
      return { records: rows.map(row => recordOf(row.body)), method: 'fts' };
    }
    // Literal fallback (single-char CJK, punctuation-only, turnId browsing, or while FTS5 finishes initial build).
    const ranked = terms.length > 1 && !params.turnId;
    const { where, values } = findFilter(params, sessions, upTo, { preferOrderIndex: !params.turnId && !ranked });
    const rowScore = `(${terms.map(() => `(${HAS_TERM})`).join('+')})`;
    const turnScore = `(${terms.map(() => `(${TURN_HAS_TERM})`).join('+')})`;
    const order = params.turnId ? `sourceSeq ${way}, sequence ${way}` : `${ranked ? `${turnScore} DESC, ${rowScore} DESC, ` : ''}${SQL_INSTANT} ${way}, recordId ${way}`;
    const rows = db.prepare(`SELECT body FROM records WHERE ${where} ORDER BY ${order} LIMIT ?`).all(...values, ...(ranked ? [...terms, ...terms] : []), take) as unknown as { body: string }[];
    return { records: rows.map(row => recordOf(row.body)), method: terms.length ? 'scan' : 'browse' };
  }
  /** The matching lines of the given sessions in the asked order, at most `take` of them, never past `upTo`. */
  function find(params: FindParams, sessions: readonly string[], upTo: number, take: number): ConversationRecord[] {
    return findWithMethod(params, sessions, upTo, take).records;
  }
  /** Which query terms match each record (by recordId) using FTS5 when ready, so stemmed English hits keep their score. */
  function lineHitsByRecord(recordIds: readonly string[], terms: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!recordIds.length || !terms.length) return out;
    const unique = [...new Set(recordIds)];
    const rows = db.prepare(`SELECT sequence, recordId, json_extract(body, '$.content') AS content FROM records WHERE recordId IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(unique)) as unknown as { sequence: number; recordId: string; content: string }[];
    const fts = ftsReady() ? ftsMatchExpression(terms) : undefined;
    if (!fts) {
      for (const row of rows) out.set(row.recordId, terms.filter(term => row.content.includes(term)));
      return out;
    }
    const seqToId = new Map(rows.map(row => [row.sequence, row.recordId]));
    for (const row of rows) out.set(row.recordId, []);
    const seqList = JSON.stringify([...seqToId.keys()]);
    const stmt = db.prepare('SELECT rowid FROM recordsFts WHERE rowid IN (SELECT value FROM json_each(?)) AND recordsFts MATCH ?');
    for (let i = 0; i < terms.length; i++) {
      const matches = stmt.all(seqList, fts.terms[i]!) as unknown as { rowid: number }[];
      for (const m of matches) {
        const id = seqToId.get(m.rowid);
        if (id) out.get(id)!.push(terms[i]!);
      }
    }
    return out;
  }
  /** Which query terms appear anywhere inside a turn's non-blank messages (for turn-aware ranking and `missing`). */
  function turnHits(turnIds: readonly string[], terms: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!turnIds.length || !terms.length) return out;
    const unique = [...new Set(turnIds)];
    const fts = ftsReady() ? ftsMatchExpression(terms) : undefined;
    if (!fts) {
      const rows = db.prepare(`SELECT turnId, json_extract(body, '$.content') AS content FROM records WHERE turnId IN (SELECT value FROM json_each(?)) AND ${NON_BLANK_CONTENT}`)
        .all(JSON.stringify(unique)) as unknown as { turnId: string; content: string }[];
      const joined = new Map<string, string[]>();
      for (const row of rows) {
        const list = joined.get(row.turnId);
        if (list) list.push(row.content); else joined.set(row.turnId, [row.content]);
      }
      for (const id of unique) {
        const texts = joined.get(id) ?? [];
        out.set(id, terms.filter(term => texts.some(text => text.includes(term))));
      }
      return out;
    }
    const rows = db.prepare(`SELECT sequence, turnId FROM records WHERE turnId IN (SELECT value FROM json_each(?)) AND ${NON_BLANK_CONTENT}`)
      .all(JSON.stringify(unique)) as unknown as { sequence: number; turnId: string }[];
    const seqToTurn = new Map(rows.map(row => [row.sequence, row.turnId]));
    const hitSets = new Map<string, Set<string>>();
    for (const id of unique) hitSets.set(id, new Set());
    const seqList = JSON.stringify([...seqToTurn.keys()]);
    const stmt = db.prepare('SELECT rowid FROM recordsFts WHERE rowid IN (SELECT value FROM json_each(?)) AND recordsFts MATCH ?');
    for (let i = 0; i < terms.length; i++) {
      const matches = stmt.all(seqList, fts.terms[i]!) as unknown as { rowid: number }[];
      for (const m of matches) {
        const turnId = seqToTurn.get(m.rowid);
        if (turnId) hitSets.get(turnId)!.add(terms[i]!);
      }
    }
    for (const id of unique) out.set(id, terms.filter(term => hitSets.get(id)!.has(term)));
    return out;
  }
  function between(fromMs: number, toMs: number, sessions: readonly string[]): ConversationRecord[] {
    if (!sessions.length) return [];
    const rows = db.prepare(`SELECT body FROM records WHERE ${SESSION} IN (SELECT value FROM json_each(?)) AND ${NON_BLANK_CONTENT} AND ${SQL_INSTANT}>=? AND ${SQL_INSTANT}<? ORDER BY ${SQL_INSTANT} ASC, sourceSeq ASC, recordId ASC`)
      .all(JSON.stringify(sessions), instant(fromMs), instant(toMs)) as unknown as { body: string }[];
    return rows.map(row => recordOf(row.body));
  }
  /** Counts matching chat rows; pass `maxCount` to stop scanning once at least that many matches are found. */
  function count(params: FindParams, sessions: readonly string[], upTo: number, maxCount?: number): number {
    const terms = params.terms ?? [];
    const fts = !params.turnId && terms.length ? (ftsReady() ? ftsMatchExpression(terms) : undefined) : undefined;
    if (fts) {
      const { where, values } = findFilter(params, sessions, upTo, { prefix: 'r', includeTerms: false });
      const sql = maxCount !== undefined
        ? `SELECT COUNT(*) AS n FROM (SELECT 1 FROM recordsFts f JOIN records r ON r.sequence = f.rowid WHERE recordsFts MATCH ? AND ${where} LIMIT ?)`
        : `SELECT COUNT(*) AS n FROM recordsFts f JOIN records r ON r.sequence = f.rowid WHERE recordsFts MATCH ? AND ${where}`;
      return Number(db.prepare(sql).get(fts.or, ...values, ...(maxCount !== undefined ? [maxCount] : []))?.n);
    }
    const { where, values } = findFilter(params, sessions, upTo);
    const sql = maxCount !== undefined
      ? `SELECT COUNT(*) AS n FROM (SELECT 1 FROM records WHERE ${where} LIMIT ?)`
      : `SELECT COUNT(*) AS n FROM records WHERE ${where}`;
    return Number(db.prepare(sql).get(...values, ...(maxCount !== undefined ? [maxCount] : []))?.n);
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
  return { find, findWithMethod, lineHitsByRecord, turnHits, between, count, has, earliest, item, byRecordId, refSession, read, sessionIds, snapshot, ftsStatus, syncFtsBatch, rebuildFts };
}
export type MemoryStore = ReturnType<typeof createMemoryStore>;
