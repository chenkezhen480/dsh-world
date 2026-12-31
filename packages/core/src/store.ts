import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readSync, statSync, writeSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import type { ArchiveCursor, ConversationRecord, DeliveryState, PageQuery, RecordPage, WorldConfig } from './types.ts';
import { formatLocalTime } from './timeContext.ts';
import { partnerChannel, type PartnerWords } from './life/partner.ts';
import type { ChannelRegistry } from './channelRegistry.ts';
import type { SpeakerIdentity } from './channelIdentity.ts';
import { createMemoryStore } from './memoryStore.ts';
import { FTS_VERSION, tokenizeForFts } from './memoryFts.ts';
import { NON_BLANK_CONTENT } from './archiveContent.ts';
import { validWorldId } from './worldRoutes.ts';
import { errorText, type Faults } from './faults.ts';

export interface ExportProgress { sessionId: string; nextSeq: number; turn: number; turnFlags?: number }
interface StoredRow { sequence: number; day: string; body: string }
const pageSize = 128;

export function createArchiveStore(config: WorldConfig & { root: string }, faults?: Faults, channels?: ChannelRegistry) {
  // The world id becomes a directory name.
  if (!validWorldId(config.worldId)) throw new TypeError('dsh-world: invalid worldId');
  const worldRoot = join(config.root, 'worlds', config.worldId);
  const directory = join(worldRoot, 'conversations');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(worldRoot, 'archive.sqlite'));
  let closed = false;
  db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS records (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, recordId TEXT NOT NULL UNIQUE,
      day TEXT NOT NULL, occurredAt TEXT NOT NULL, turnId TEXT NOT NULL, sourceSeq INTEGER NOT NULL,
      body TEXT NOT NULL, fileOffset INTEGER, fileBytes INTEGER
    );
    CREATE INDEX IF NOT EXISTS recordOrder ON records(day DESC, occurredAt DESC, recordId DESC);
    CREATE INDEX IF NOT EXISTS recordInstantOrder ON records(strftime('%Y-%m-%dT%H:%M:%f', occurredAt) DESC, recordId DESC);
    CREATE INDEX IF NOT EXISTS exportOrder ON records(day, sequence);
    CREATE INDEX IF NOT EXISTS turnOrder ON records(turnId, sourceSeq);
    CREATE INDEX IF NOT EXISTS pendingExports ON records(day, sequence) WHERE fileOffset IS NULL;
    CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, exportedBytes INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS archiveMeta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT OR IGNORE INTO archiveMeta VALUES ('revision', 0);
    CREATE TABLE IF NOT EXISTS progress (sessionId TEXT PRIMARY KEY, nextSeq INTEGER NOT NULL, turn INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sourceAdmissions (sessionId TEXT PRIMARY KEY REFERENCES progress(sessionId) ON DELETE CASCADE, admittedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS channelSessions (conversationKey TEXT PRIMARY KEY, sessionId TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS channelDeliveries (recordId TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS turnStates (sessionId TEXT PRIMARY KEY REFERENCES progress(sessionId) ON DELETE CASCADE, flags INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notes (sequence INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL UNIQUE, retiredAt TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS recordsFts USING fts5(text, tokenize='porter unicode61 remove_diacritics 2');`);
  const storedFtsVersion = Number(db.prepare("SELECT value FROM archiveMeta WHERE key='ftsVersion'").get()?.value ?? 0);
  if (storedFtsVersion !== FTS_VERSION) {
    db.exec(`DELETE FROM recordsFts;
      INSERT OR REPLACE INTO archiveMeta(key, value) VALUES ('ftsVersion', ${FTS_VERSION});
      INSERT OR REPLACE INTO archiveMeta(key, value) VALUES ('ftsSeq', 0);`);
  }
  db.exec("INSERT OR IGNORE INTO archiveMeta(key, value) VALUES ('ftsSeq', 0);");

  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const memory = createMemoryStore(db, { timeZone: config.timeZone });
  const decode = (row: StoredRow) => JSON.parse(row.body) as ConversationRecord;
  const dayOf = (record: ConversationRecord) => formatLocalTime(new Date(record.occurredAt), config.timeZone).slice(0, 10);
  const checkedExports = new Map<string, string>();
  const pendingDay = db.prepare('SELECT 1 FROM records WHERE day=? AND fileOffset IS NULL LIMIT 1');
  const fileFor = (day: string) => join(directory, `${day}.jsonl`);
  const stamp = ({ ino, size, mtimeMs, ctimeMs }: Stats) => `${ino}:${size}:${mtimeMs}:${ctimeMs}`;
  function matchesExport(fd: number, day: string, size: number): boolean {
    let byte = 0, sequence = 0;
    const page = db.prepare('SELECT sequence, body FROM records WHERE day=? AND fileOffset IS NOT NULL AND sequence>? ORDER BY sequence LIMIT ?');
    while (byte < size) {
      const rows = page.all(day, sequence, pageSize) as unknown as StoredRow[];
      if (!rows.length) return false;
      for (const row of rows) {
        const expected = Buffer.from(row.body + '\n');
        const actual = Buffer.allocUnsafe(expected.length);
        if (readSync(fd, actual, 0, actual.length, byte) !== actual.length || !actual.equals(expected)) return false;
        sequence = row.sequence;
        byte += actual.length;
      }
    }
    return byte === size;
  }
  /**
   * Appends a day's unexported records to its JSONL file. The database is the canonical copy: anything past the
   * recorded size (a write cut short by a crash) is cut off and written again, and a file that was deleted or
   * shortened is exported again from the start.
   */
  function flushDay(day: string, verify = false): void {
    let verified: string | undefined;
    transaction(() => {
      const file = fileFor(day);
      const fd = openSync(file, existsSync(file) ? 'r+' : 'wx+', 0o600);
      try {
        let offset = Number(db.prepare('SELECT exportedBytes FROM days WHERE day=?').get(day)?.exportedBytes ?? 0);
        const stats = fstatSync(fd);
        if (!stats.isFile()) throw new Error('导出路径不是普通文件');
        const known = checkedExports.get(day) === stamp(stats);
        const matches = verify && stats.size === offset && matchesExport(fd, day, offset);
        if (matches && !pendingDay.get(day)) { verified = stamp(stats); return; }
        const rebuild = stats.size < offset || (verify && !matches);
        if (rebuild) {
          db.prepare('UPDATE records SET fileOffset=NULL, fileBytes=NULL WHERE day=?').run(day);
          offset = 0;
        }
        const verifiedPrefix = verify || known || offset === 0;
        ftruncateSync(fd, offset);
        let sequence = 0;
        while (true) {
          const pending = db.prepare('SELECT sequence, body FROM records WHERE day=? AND fileOffset IS NULL AND sequence>? ORDER BY sequence LIMIT ?').all(day, sequence, pageSize) as unknown as StoredRow[];
          if (!pending.length) break;
          for (const row of pending) {
            const bytes = Buffer.from(row.body + '\n');
            let written = 0;
            while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written, offset + written);
            db.prepare('UPDATE records SET fileOffset=?, fileBytes=? WHERE sequence=?').run(offset, bytes.length, row.sequence);
            offset += bytes.length;
            sequence = row.sequence;
          }
        }
        fsyncSync(fd);
        db.prepare('UPDATE days SET exportedBytes=? WHERE day=?').run(offset, day);
        if (verifiedPrefix) verified = stamp(fstatSync(fd));
      } finally { closeSync(fd); }
    });
    if (verified !== undefined) checkedExports.set(day, verified);
    faults?.clear(`archive-export:${day}`);
  }
  function checkExports(rows: readonly StoredRow[]): void {
    for (const day of new Set(rows.map(row => row.day))) {
      try {
        const stats = statSync(fileFor(day), { throwIfNoEntry: false });
        const verify = !stats || checkedExports.get(day) !== stamp(stats);
        if (verify || pendingDay.get(day)) flushDay(day, verify);
      } catch (error) {
        faults?.set(`archive-export:${day}`, `${day} 的聊天归档导出修复失败：${errorText(error)}`);
      }
    }
  }
  function flushExports(): void {
    let after = '';
    while (true) {
      const rows = db.prepare('SELECT DISTINCT day FROM records WHERE fileOffset IS NULL AND day>? ORDER BY day LIMIT ?').all(after, pageSize);
      if (!rows.length) break;
      for (const row of rows) { after = String(row.day); flushDay(after); }
    }
  }
  async function commitRecords(records: readonly ConversationRecord[], progress?: ExportProgress): Promise<void> {
    try {
      transaction(() => {
        const beforeHead = lastSequence();
        const ftsSeq = Number(db.prepare("SELECT value FROM archiveMeta WHERE key='ftsSeq'").get()?.value ?? 0);
        const ftsCaughtUp = ftsSeq >= beforeHead;
        const insertRecord = db.prepare('INSERT OR IGNORE INTO records(recordId, day, occurredAt, turnId, sourceSeq, body) VALUES (?,?,?,?,?,?)');
        const insertDay = db.prepare('INSERT OR IGNORE INTO days(day) VALUES (?)');
        const insertFts = ftsCaughtUp ? db.prepare('INSERT OR REPLACE INTO recordsFts(rowid, text) VALUES (?,?)') : undefined;
        let maxInserted = beforeHead;
        for (const record of records) {
          const day = dayOf(record);
          const inserted = insertRecord.run(record.recordId, day, record.occurredAt, record.turnId, record.sourceSeq, JSON.stringify(record));
          insertDay.run(day);
          if (inserted.changes) {
            const seq = Number(inserted.lastInsertRowid);
            if (seq > maxInserted) maxInserted = seq;
            insertFts?.run(seq, tokenizeForFts(record.content));
          }
        }
        if (ftsCaughtUp && maxInserted > ftsSeq) {
          db.prepare("UPDATE archiveMeta SET value=? WHERE key='ftsSeq'").run(maxInserted);
        }
        if (progress) {
          const { sessionId, nextSeq, turn, turnFlags = 0 } = progress;
          const inserted = db.prepare('INSERT INTO progress VALUES (?,?,?) ON CONFLICT(sessionId) DO NOTHING').run(sessionId, nextSeq, turn);
          const updated = inserted.changes ? { changes: 0 } : db.prepare('UPDATE progress SET nextSeq=?, turn=? WHERE sessionId=? AND nextSeq<=?').run(nextSeq, turn, sessionId, nextSeq);
          if (inserted.changes) db.prepare('INSERT INTO sourceAdmissions VALUES (?,?)').run(sessionId, Date.now());
          if (inserted.changes || updated.changes) db.prepare('INSERT INTO turnStates VALUES (?,?) ON CONFLICT(sessionId) DO UPDATE SET flags=excluded.flags').run(sessionId, turnFlags);
        }
      });
      // Records and progress commit together; the JSONL export is retried on the next write or read.
      flushExports();
    } catch (error) { throw new Error(`dsh-world: archive write failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
  }
  async function readPage(query: PageQuery): Promise<RecordPage> {
    const before = query.before;
    const maxSequence = before?.maxSequence ?? lastSequence();
    const rows = (before
      ? db.prepare(`SELECT * FROM records WHERE sequence<=? AND ${NON_BLANK_CONTENT} AND (day, occurredAt, recordId)<(?,?,?) ORDER BY day DESC, occurredAt DESC, recordId DESC LIMIT ?`).all(maxSequence, before.date, before.occurredAt, before.recordId, query.limit + 1)
      : db.prepare(`SELECT * FROM records WHERE sequence<=? AND ${NON_BLANK_CONTENT} ORDER BY day DESC, occurredAt DESC, recordId DESC LIMIT ?`).all(maxSequence, query.limit + 1)) as unknown as StoredRow[];
    const page = rows.slice(0, query.limit);
    checkExports(page);
    const records = page.map(decode);
    const last = page.at(-1); const lastRecord = records.at(-1);
    const nextCursor: ArchiveCursor | undefined = rows.length > query.limit && last && lastRecord ? { date: last.day, occurredAt: lastRecord.occurredAt, recordId: lastRecord.recordId, maxSequence } : undefined;
    return { records, ...(nextCursor ? { nextCursor } : {}) };
  }
  async function updateRecord(recordId: string, revise: (record: ConversationRecord) => Pick<ConversationRecord, 'content' | 'delivery' | 'wechatDelivery'> & Partial<SpeakerIdentity>): Promise<void> {
    transaction(() => {
      const row = db.prepare('SELECT sequence, day, body FROM records WHERE recordId=? LIMIT 1').get(recordId) as unknown as StoredRow | undefined;
      if (!row) throw new Error('Archive record not found');
      const record = decode(row);
      const updated = { ...record, ...revise(record) };
      const body = JSON.stringify(updated);
      const deliveryState = updated.delivery ?? updated.wechatDelivery;
      if (deliveryState) db.prepare('UPDATE channelDeliveries SET body=? WHERE recordId=?').run(JSON.stringify(deliveryState), recordId);
      if (body === row.body) return;
      db.prepare('UPDATE records SET body=? WHERE recordId=?').run(body, recordId);
      const ftsSeq = Number(db.prepare("SELECT value FROM archiveMeta WHERE key='ftsSeq'").get()?.value ?? 0);
      if (updated.content !== record.content && row.sequence <= ftsSeq) {
        db.prepare('DELETE FROM recordsFts WHERE rowid=?').run(row.sequence);
        db.prepare('INSERT INTO recordsFts(rowid, text) VALUES (?,?)').run(row.sequence, tokenizeForFts(updated.content));
      }
      db.prepare("UPDATE archiveMeta SET value=value+1 WHERE key='revision'").run();
      // A changed line invalidates later byte offsets; rebuild this day from the canonical database.
      db.prepare('UPDATE records SET fileOffset=NULL, fileBytes=NULL WHERE day=?').run(row.day);
      db.prepare('UPDATE days SET exportedBytes=0 WHERE day=?').run(row.day);
    });
    flushExports();
  }
  function lastSequence(): number {
    return Number(db.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM records').get()?.n);
  }
  /** Backfill archived DSH/bridge input and recognized external speakers, private chats only. Legacy QQ group batches mix speakers. */
  function latestPartnerMessage(accounts: ReadonlySet<string>, now: Date): PartnerWords | undefined {
    const partnerChannels = channels?.partnerChannelIds() ?? [];
    const row = db.prepare(`SELECT body, COALESCE(json_extract(body,'$.sentAt'),occurredAt) AS messageTime
      FROM records WHERE messageTime<=? AND ${NON_BLANK_CONTENT} AND json_extract(body,'$.role')='user'
      AND ((json_extract(body,'$.channel') IS NULL AND json_extract(body,'$.speakerId') IS NULL)
        OR (json_extract(body,'$.channel') IN (SELECT value FROM json_each(?)) AND json_extract(body,'$.conversationType')='private'
          AND json_extract(body,'$.speakerId') IN (SELECT value FROM json_each(?))))
      ORDER BY messageTime DESC, recordId DESC LIMIT 1`).get(now.toISOString(), JSON.stringify(partnerChannels), JSON.stringify([...accounts]));
    if (!row) return;
    const record = JSON.parse(String(row.body)) as ConversationRecord;
    return { at: Date.parse(String(row.messageTime)), text: record.content, channel: partnerChannel(record.channel ?? record.speakerId?.split(':')[0], channels) };
  }
  /** Records in the order they were archived, after a point: what is new since then. */
  function readSince(sequence: number, limit = pageSize): { sequence: number; record: ConversationRecord }[] {
    return (db.prepare('SELECT * FROM records WHERE sequence>? ORDER BY sequence LIMIT ?').all(sequence, limit) as unknown as StoredRow[]).map(row => ({ sequence: Number(row.sequence), record: decode(row) }));
  }
  async function readTurn(turnId: string, afterSeq = -1, limit = pageSize): Promise<ConversationRecord[]> {
    const rows = db.prepare(`SELECT * FROM records WHERE turnId=? AND sourceSeq>? AND ${NON_BLANK_CONTENT} ORDER BY sourceSeq LIMIT ?`).all(turnId, afterSeq, limit) as unknown as StoredRow[];
    checkExports(rows);
    return rows.map(decode);
  }
  function progress(sessionId: string): ExportProgress & { admittedAt?: number } {
    // Older databases already followed any source with progress, even without an admission time.
    const row = db.prepare('SELECT nextSeq, turn, COALESCE(admittedAt, 0) AS admittedAt, COALESCE(flags, 0) AS turnFlags FROM progress LEFT JOIN sourceAdmissions USING (sessionId) LEFT JOIN turnStates USING (sessionId) WHERE sessionId=?').get(sessionId);
    return row ? { sessionId, nextSeq: Number(row.nextSeq), turn: Number(row.turn), admittedAt: Number(row.admittedAt), ...(row.turnFlags ? { turnFlags: Number(row.turnFlags) } : {}) } : { sessionId, nextSeq: 0, turn: 0 };
  }
  /** The host no longer has this session; only the place to resume from goes, never what it archived. */
  function forgetProgress(sessionId: string): void {
    db.prepare('DELETE FROM progress WHERE sessionId=?').run(sessionId);
  }
  function sourcePage(afterId = '', limit = pageSize): string[] {
    return db.prepare('SELECT sessionId FROM progress WHERE sessionId>? ORDER BY sessionId LIMIT ?').all(afterId, limit).map(row => String(row.sessionId));
  }
  /**
   * Her notes that left `note.md`, in the order they left, each once: a line kept again after a rewrite that failed is
   * not a second note. Nothing reads them back yet.
   */
  function retireNotes(lines: readonly string[]): void {
    const at = new Date().toISOString();
    transaction(() => { for (const line of lines) db.prepare('INSERT OR IGNORE INTO notes(line, retiredAt) VALUES (?,?)').run(line, at); });
  }
  function stats(): { records: number; sessions: number; retiredNotes: number } {
    const row = db.prepare("SELECT count(*) AS records, count(DISTINCT json_extract(body, '$.sourceSessionId')) AS sessions FROM records").get() as { records: number; sessions: number } | undefined;
    return { records: Number(row?.records ?? 0), sessions: Number(row?.sessions ?? 0), retiredNotes: Number(db.prepare('SELECT count(*) AS n FROM notes').get()?.n ?? 0) };
  }
  /** A consistent copy of the whole archive database (originals and index), for forking an experiment branch from one snapshot. */
  function snapshotTo(file: string): void {
    if (existsSync(file)) throw new Error('snapshot target already exists');
    db.prepare('VACUUM INTO ?').run(file);
  }
  function close(): void { if (!closed) { closed = true; db.close(); } }
  function hasRecord(recordId: string): boolean { return !!db.prepare('SELECT 1 FROM records WHERE recordId=? LIMIT 1').get(recordId); }
  function channelSession(key: string): string | undefined {
    return db.prepare('SELECT sessionId FROM channelSessions WHERE conversationKey=? LIMIT 1').get(key)?.sessionId as string | undefined;
  }
  /** The conversation a session belongs to (the other direction of `channelSession`); undefined for home and DSH windows. */
  function channelKey(sessionId: string): string | undefined {
    return db.prepare('SELECT conversationKey FROM channelSessions WHERE sessionId=? LIMIT 1').get(sessionId)?.conversationKey as string | undefined;
  }
  /** Whether a session is one of her channel conversations, and which kind; undefined for home and DSH windows. */
  function channelType(sessionId: string): 'private' | 'group' | undefined {
    const key = channelKey(sessionId);
    if (typeof key !== 'string') return undefined;
    return (JSON.parse(key) as unknown[])[2] === 'group' ? 'group' : 'private';
  }
  function bindChannelSession(key: string, sessionId: string): void {
    transaction(() => { db.prepare('INSERT INTO channelSessions VALUES (?,?) ON CONFLICT(conversationKey) DO UPDATE SET sessionId=excluded.sessionId').run(key, sessionId); });
  }
  function delivery(recordId: string): DeliveryState | undefined {
    const row = db.prepare('SELECT body FROM channelDeliveries WHERE recordId=? LIMIT 1').get(recordId);
    return row ? JSON.parse(String(row.body)) as DeliveryState : undefined;
  }
  function registerDelivery(recordId: string, total: number): void {
    transaction(() => { db.prepare('INSERT OR IGNORE INTO channelDeliveries VALUES (?,?)').run(recordId, JSON.stringify({ status: 'pending', confirmed: 0, total })); });
  }
  function updateDelivery(recordId: string, revise: (previous: DeliveryState) => DeliveryState): void {
    transaction(() => {
      const previous = delivery(recordId);
      if (!previous) throw new Error('Delivery record not found');
      db.prepare('UPDATE channelDeliveries SET body=? WHERE recordId=?').run(JSON.stringify(revise(previous)), recordId);
    });
  }
  return { commitRecords, hasRecord, updateRecord, readPage, readSince, lastSequence, latestPartnerMessage, readTurn, progress, forgetProgress, sourcePage, retireNotes, stats, close,
    channelSession, channelKey, channelType, bindChannelSession, delivery, registerDelivery, updateDelivery, memory, snapshotTo };
}
export type ArchiveStore = ReturnType<typeof createArchiveStore>;
