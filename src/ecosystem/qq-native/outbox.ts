import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Messages that failed to go out wait here and are tried again every few seconds for a while, so a reply that
 * lands while the socket is reconnecting (a plugin reload stops it for a moment) is not simply lost.
 * When `file` is provided, pending items survive restarts instead of being dropped on stop().
 */
export function createOutbox<T>(options: {
  send(item: T): Promise<void>;
  /** Called once for an item given up on: `ttl` for too long in the queue, `stop` for the channel going away, `cancelled` when pre-send revalidation fails. */
  dropped(item: T, reason?: 'ttl' | 'stop' | 'cancelled'): void;
  /** Optional pre-send revalidation on retry; returning false cancels the queued item cleanly. */
  stillAllowed?(item: T): boolean;
  intervalMs?: number; ttlMs?: number; restoreTtlMs?: number; maxTries?: number;
  file?: string;
}) {
  const ttlMs = options.ttlMs ?? 5 * 60_000, maxTries = options.maxTries ?? 40;
  const waiting: { item: T; tries: number; since: number }[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let flushing = false;

  function persist(): void {
    if (!options.file) return;
    try { writeFileSync(options.file, JSON.stringify(waiting) + '\n', 'utf8'); } catch { /* best-effort persistence */ }
  }

  function restore(): void {
    if (!options.file || !existsSync(options.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(options.file, 'utf8'));
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      const restoreMaxAge = options.restoreTtlMs ?? ttlMs;
      for (const raw of parsed) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as { item?: T; tries?: unknown; since?: unknown };
        if (entry.item === undefined || typeof entry.tries !== 'number' || typeof entry.since !== 'number') continue;
        if (now - entry.since > restoreMaxAge || entry.tries >= maxTries) {
          options.dropped(entry.item, 'ttl');
        } else {
          waiting.push({ item: entry.item, tries: entry.tries, since: entry.since });
        }
      }
      persist();
    } catch { /* ignore corrupt outbox file */ }
  }

  async function flush(): Promise<void> {
    if (flushing) return;
    flushing = true;
    let changed = false;
    try {
      for (const entry of [...waiting]) {
        const remove = () => waiting.splice(waiting.indexOf(entry), 1);
        if (Date.now() - entry.since > ttlMs || entry.tries >= maxTries) { remove(); options.dropped(entry.item, 'ttl'); changed = true; continue; }
        if (options.stillAllowed && !options.stillAllowed(entry.item)) { remove(); options.dropped(entry.item, 'cancelled'); changed = true; continue; }
        try { await options.send(entry.item); remove(); changed = true; } catch { entry.tries += 1; changed = true; }
      }
    } finally {
      flushing = false;
      if (changed) persist();
    }
  }
  return {
    /** Sends now; a failure is queued for later instead of thrown. True when it went out. */
    async send(item: T): Promise<boolean> {
      try { await options.send(item); return true; }
      catch { waiting.push({ item, tries: 1, since: Date.now() }); persist(); return false; }
    },
    get size() { return waiting.length; },
    start(): void {
      if (timer) return;
      restore();
      timer = setInterval(() => { void flush(); }, options.intervalMs ?? 3_000);
      timer.unref?.();
    },
    /** Stopping drops what is still waiting (when ephemeral) or persists it for next restart (when `file` is set). */
    stop(): void {
      if (timer) { clearInterval(timer); timer = undefined; }
      if (options.file) {
        persist();
        waiting.length = 0;
        return;
      }
      for (const entry of waiting.splice(0)) options.dropped(entry.item, 'stop');
    },
  };
}
