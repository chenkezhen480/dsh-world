/**
 * Messages of one conversation that arrive close together are asked as one: people send two or three lines in a
 * row, and asking her each half sentence on its own costs a turn apiece. The quiet window restarts with every
 * message but never stretches past `maxMs` from the first, so a busy group still gets its answer.
 */
/** The longest a batch waits from its first message, so a quiet window past it changes nothing. */
export const MAX_BATCH_MS = 30_000;
export function createBatcher<T>(options: { quietMs(): number; maxMs?: number; sentAt?(item: T): number | undefined; flush(key: string, items: T[]): void }) {
  const maxMs = options.maxMs ?? MAX_BATCH_MS;
  interface Batch { items: T[]; since: number; firstSentAt?: number; lastSentAt?: number; timer?: ReturnType<typeof setTimeout> }
  const open = new Map<string, Batch>();
  function finish(key: string, batch: Batch): void {
    clearTimeout(batch.timer);
    open.delete(key);
    options.flush(key, batch.items);
  }
  return {
    add(key: string, item: T): void {
      const now = Date.now();
      const quietMs = options.quietMs(), sentAt = options.sentAt?.(item);
      // QQ timestamps are rounded to seconds even when the quiet window is shorter.
      const sendGapMs = Math.ceil(quietMs / 1000) * 1000;
      let batch = open.get(key);
      if (batch && sentAt !== undefined && (
        (batch.lastSentAt !== undefined && Math.abs(sentAt - batch.lastSentAt) > sendGapMs)
        || (batch.firstSentAt !== undefined && Math.abs(sentAt - batch.firstSentAt) > maxMs)
      )) {
        finish(key, batch);
        batch = undefined;
      }
      batch ??= { items: [], since: now };
      if (sentAt !== undefined) {
        batch.firstSentAt ??= sentAt;
        batch.lastSentAt = sentAt;
      }
      batch.items.push(item);
      clearTimeout(batch.timer);
      batch.timer = setTimeout(finish, Math.max(0, Math.min(quietMs, maxMs - (now - batch.since))), key, batch);
      open.set(key, batch);
    },
    /** Conversations with words still gathering. */
    get size() { return open.size; },
    /** Finalize every open batch now (used by stop so pending items are not silently dropped). */
    flushAll(): void { for (const key of [...open.keys()]) { const batch = open.get(key); if (batch) { clearTimeout(batch.timer); finish(key, batch); } } },
    clear(): void { for (const batch of open.values()) clearTimeout(batch.timer); open.clear(); },
  };
}
