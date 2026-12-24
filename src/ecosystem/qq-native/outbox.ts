import { readJsonState, writeJsonState } from './jsonFile.ts';

interface Pending<T> { item: T; tries: number; since: number }

/** Retries work that was not sent, and optionally saves pending work for the next channel instance. */
export function createOutbox<T>(options: {
  /** 真正发出去的那一下；返回值（比如 messageId）会原样交给本次 `send` 的回调。 */
  send(item: T): Promise<unknown>;
  retryable?(error: unknown): boolean;
  /** Check current policy before both initial sends and retries. */
  stillAllowed?(item: T): boolean;
  dropped(item: T, reason?: 'ttl' | 'stop' | 'cancelled' | 'error', error?: unknown): void;
  intervalMs?: number; ttlMs?: number; restoreTtlMs?: number; maxTries?: number;
  file?: string;
  onPersistError?(error: unknown): void;
}) {
  const ttlMs = options.ttlMs ?? 5 * 60_000, maxTries = options.maxTries ?? 40;
  const canRetry = options.retryable ?? (() => true);
  const waiting: Pending<T>[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let flushing = false;
  let epoch = 0, stopped = false, persistFailed = false;

  function persist(): boolean {
    if (!options.file) return true;
    try {
      writeJsonState(options.file, waiting);
      persistFailed = false;
      return true;
    } catch (error) {
      if (!persistFailed) {
        persistFailed = true;
        options.onPersistError?.(error);
      }
      return false;
    }
  }

  function restore(): void {
    if (!options.file) return;
    const saved = readJsonState(options.file, (value): value is Pending<T>[] => Array.isArray(value));
    if (!saved.ok || !saved.found) return;
    const now = Date.now();
    for (const entry of saved.data) {
      if (!entry || entry.item == null || !Number.isFinite(entry.since) || !Number.isInteger(entry.tries)) continue;
      if (now - entry.since > (options.restoreTtlMs ?? ttlMs) || entry.tries >= maxTries) options.dropped(entry.item, 'ttl');
      else waiting.push(entry);
    }
    persist();
  }

  async function flush(): Promise<void> {
    if (flushing || stopped) return;
    const current = epoch;
    flushing = true;
    try {
      for (const entry of [...waiting]) {
        if (current !== epoch) return;
        const index = waiting.indexOf(entry);
        if (index < 0) continue;
        waiting.splice(index, 1);
        // A replacement sender must never restore a message already in flight.
        if (!persist()) {
          waiting.splice(index, 0, entry);
          return;
        }
        if (Date.now() - entry.since > ttlMs || entry.tries >= maxTries) { options.dropped(entry.item, 'ttl'); continue; }
        if (options.stillAllowed && !options.stillAllowed(entry.item)) { options.dropped(entry.item, 'cancelled'); continue; }
        try { await options.send(entry.item); }
        catch (error) {
          if (current !== epoch) return;
          if (!canRetry(error)) { options.dropped(entry.item, 'error', error); continue; }
          waiting.push({ ...entry, tries: entry.tries + 1 });
          persist();
        }
      }
    } finally { flushing = false; }
  }

  return {
    /**
     * Sends immediately. When the transport has not sent it and can retry, queues it.
     * `onSent` fires only for this call's own result, so concurrent retries can never hand back someone else's id.
     */
    async send(item: T, onSent?: (result: unknown) => void): Promise<boolean> {
      if (stopped) return false;
      if (options.stillAllowed && !options.stillAllowed(item)) {
        options.dropped(item, 'cancelled');
        return false;
      }
      const current = epoch;
      try {
        const result = await options.send(item);
        onSent?.(result);
        return true;
      } catch (error) {
        if (current !== epoch) return false;
        if (!canRetry(error)) { options.dropped(item, 'error', error); return false; }
        waiting.push({ item, tries: 1, since: Date.now() });
        persist();
        return false;
      }
    },
    get size() { return waiting.length; },
    start(): void {
      if (timer) return;
      stopped = false;
      restore();
      timer = setInterval(() => { void flush(); }, options.intervalMs ?? 3_000);
      timer.unref?.();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      epoch += 1;
      if (timer) { clearInterval(timer); timer = undefined; }
      if (options.file) { persist(); waiting.length = 0; return; }
      for (const entry of waiting.splice(0)) options.dropped(entry.item, 'stop');
    },
  };
}
