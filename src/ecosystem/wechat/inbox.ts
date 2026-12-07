import { DatabaseSync } from 'node:sqlite';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-persistence';

interface Reservation { messageId: string; sessionId: string; fromSeq: number; accepted: number }
const PAGE_SIZE = 128;

/** A receipt survives lost HTTP responses and session changes. The session log resolves an interrupted handoff. */
export function createWechatInbox(ctx: Context, file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS inboundReceipts (
      deliveryId TEXT PRIMARY KEY, messageId TEXT NOT NULL, sessionId TEXT NOT NULL,
      fromSeq INTEGER NOT NULL, accepted INTEGER NOT NULL DEFAULT 0
    );`);
  const read = db.prepare('SELECT messageId,sessionId,fromSeq,accepted FROM inboundReceipts WHERE deliveryId=?');
  const reserve = db.prepare(`INSERT INTO inboundReceipts(deliveryId,messageId,sessionId,fromSeq) VALUES (?,?,?,?)
    ON CONFLICT(deliveryId) DO UPDATE SET messageId=excluded.messageId,sessionId=excluded.sessionId,fromSeq=excluded.fromSeq
    WHERE accepted=0`);
  const accept = db.prepare('UPDATE inboundReceipts SET accepted=1 WHERE deliveryId=?');
  return {
    reserve(deliveryId: string, agent: Agent, messageId: string): void {
      if (reserve.run(deliveryId, messageId, agent.id, agent.session.seq).changes !== 1) throw new Error('WeChat delivery was already accepted');
    },
    accept(deliveryId: string): void { accept.run(deliveryId); },
    async received(deliveryId: string, cancelled: Promise<never>): Promise<string | undefined> {
      const row = read.get(deliveryId) as Reservation | undefined;
      if (!row || row.accepted) return row?.messageId;
      const id = SessionId(row.sessionId);
      const live = ctx.sessions.get(id);
      if (live) await Promise.race([ctx.sessions.flush(live), cancelled]);
      const handle = await ctx.sessionPersistence.open(id, 'read');
      try {
        for (let fromSeq = row.fromSeq; ; ) {
          const { events } = await handle.read(fromSeq, PAGE_SIZE);
          if (events.some(event => event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => message.id === row.messageId))) {
            accept.run(deliveryId);
            return row.messageId;
          }
          if (events.length < PAGE_SIZE) return undefined;
          fromSeq = events.at(-1)!.seq + 1;
        }
      } finally { await handle.close(); }
    },
    close(): void { db.close(); },
  };
}
