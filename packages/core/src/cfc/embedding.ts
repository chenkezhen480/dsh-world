import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

export const QWEN_EMBEDDING_DIMENSION = 128;
export type FormatEmbeddingPair = (prev: string, curr: string) => string;
export interface QwenEmbeddingOptions {
  /** Directory containing the locally downloaded stock Qwen/Qwen3-Embedding-0.6B files. */
  modelPath: string;
  pythonPath?: string;
  timeoutMs?: number;
  /** Longer timeout applied only to the very first cold-start inference of a freshly spawned worker. */
  coldStartTimeoutMs?: number;
  device?: 'auto' | 'cpu' | 'cuda';
  cpuDtype?: 'float32' | 'bfloat16';
  maxTokens?: number;
  /** Test seam for exercising the process boundary without loading the model. */
  workerPath?: string;
}
export interface QwenEmbedding {
  embedPair(prev: string, curr: string, formatForEmbedding: FormatEmbeddingPair, signal?: AbortSignal): Promise<number[]>;
  /** Release this lease (or kill the dedicated encoder); a later world start can open a new one. */
  close(): void;
  /** Sanitized trailing stderr diagnostic from the worker process, never containing prompt text. */
  lastDiagnostic?(): string | undefined;
}

type Failure = 'cancelled' | 'timeout' | 'worker' | 'vector' | 'format';

function failure(code: Failure) {
  // No upstream error, transcript, model output, path or abort reason crosses this boundary.
  return Object.assign(new Error(`CfC local embedding failed (${code})`), { code });
}

function splitPrompt(prev: string, curr: string, format: FormatEmbeddingPair) {
  const previous = prev.trim();
  if (!previous) return { prefix: format(prev, curr), previous: '', suffix: '' };
  // Locate the trusted formatter's Prev slot, never scan the transcript or Curr for labels.
  const sentinel = '\u0000';
  const marked = format(sentinel, curr);
  const index = marked.indexOf(sentinel);
  if (index === -1) throw failure('format');
  const prefix = marked.slice(0, index);
  const suffix = marked.slice(index + sentinel.length);
  if (prefix + previous + suffix !== format(prev, curr)) throw failure('format');
  return { prefix, previous, suffix };
}

function isValidVector(vector: unknown): vector is number[] {
  return Array.isArray(vector) && vector.length === QWEN_EMBEDDING_DIMENSION &&
    vector.every(value => typeof value === 'number' && Number.isFinite(value)) &&
    Math.abs(Math.hypot(...vector) - 1) <= 1e-4;
}

type Child = ChildProcessByStdio<Writable, Readable, Readable>;
type Finish = (error?: Error, vector?: number[]) => void;
type PendingRequest = {
  id: number;
  pair: { prefix: string; previous: string; suffix: string };
  finish: Finish;
  sent: boolean;
  aborted: boolean;
};
type Worker = {
  child: Child;
  warm: boolean;
  inFlightId?: number;
  orphanedId?: number;
  orphanWaiters: Array<() => void>;
  pending: Map<number, PendingRequest>;
  queue: PendingRequest[];
  stderrTail: string;
};

export function createQwenEmbedding(options: QwenEmbeddingOptions): QwenEmbedding {
  if (!options.modelPath.trim()) throw failure('worker');
  const modelPath = resolve(options.modelPath);
  const workerPath = options.workerPath ?? fileURLToPath(new URL('../../assets/cfc/qwen-embedding.py', import.meta.url));
  const timeoutMs = options.timeoutMs ?? 30_000;
  const coldStartTimeoutMs = options.coldStartTimeoutMs ?? Math.max(timeoutMs, options.timeoutMs ? timeoutMs : 120_000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw failure('timeout');
  let worker: Worker | undefined;
  let lastStderr: string | undefined;
  let nextId = 0;

  function reset(current: Worker, error: Error) {
    if (worker !== current) return;
    worker = undefined;
    current.child.kill('SIGKILL');
    const waiters = current.orphanWaiters.splice(0);
    for (const wake of waiters) wake();
    for (const req of current.pending.values()) req.finish(error);
    current.pending.clear();
    current.queue.length = 0;
  }

  function pump(current: Worker) {
    if (worker !== current || current.inFlightId !== undefined || current.orphanedId !== undefined) return;
    while (current.queue.length) {
      const next = current.queue.shift()!;
      if (next.aborted || !current.pending.has(next.id)) continue;
      next.sent = true;
      current.inFlightId = next.id;
      try {
        current.child.stdin.write(JSON.stringify({ id: next.id, ...next.pair }) + '\n');
      } catch {
        reset(current, failure('worker'));
      }
      return;
    }
  }

  function start(): Worker {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      TOKENIZERS_PARALLELISM: 'false',
      ...(options.device ? { DSH_CFC_DEVICE: options.device } : {}),
      ...(options.cpuDtype ? { DSH_CFC_CPU_DTYPE: options.cpuDtype } : {}),
      ...(options.maxTokens ? { DSH_CFC_MAX_TOKENS: String(options.maxTokens) } : {}),
    };
    const child = spawn(options.pythonPath ?? (process.platform === 'win32' ? 'python' : 'python3'), ['-B', '-X', 'utf8', '-u', workerPath, modelPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    const current: Worker = { child, warm: false, orphanWaiters: [], pending: new Map(), queue: [], stderrTail: '' };
    const stop = () => reset(current, failure('worker'));
    child.stderr.on('data', chunk => {
      current.stderrTail = (current.stderrTail + String(chunk)).slice(-1024);
      lastStderr = current.stderrTail.trim() || undefined;
    });
    child.once('error', stop);
    child.stdin.on('error', stop);
    child.stdout.on('error', stop);
    child.once('close', stop);
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('error', stop).on('line', line => {
      try {
        const response: unknown = JSON.parse(line);
        if (!response || typeof response !== 'object' || !('id' in response) ||
            typeof response.id !== 'number') return stop();
        current.warm = true;
        if (current.orphanedId === response.id) {
          current.orphanedId = undefined;
          const waiters = current.orphanWaiters.splice(0);
          for (const wake of waiters) wake();
          pump(current);
          return;
        }
        if (current.inFlightId === response.id) current.inFlightId = undefined;
        const req = current.pending.get(response.id);
        if (req) {
          if ('vector' in response && isValidVector(response.vector)) req.finish(undefined, response.vector);
          else req.finish(failure('vector'));
        }
        pump(current);
      } catch {
        stop();
      }
    });
    return current;
  }

  return {
    async embedPair(prev, curr, format, signal) {
      if (signal?.aborted) throw failure('cancelled');
      let pair;
      try { pair = splitPrompt(prev, curr, format); }
      catch { throw failure('format'); }

      // If an earlier aborted request is still occupying the single-threaded worker, wait up to the
      // request's timeout budget so slow CPU/CUDA inference drains cleanly instead of thrashing the worker.
      if (worker?.orphanedId !== undefined && worker.pending.size === 0) {
        const stuck = worker;
        const drainBudgetMs = stuck.warm ? timeoutMs : coldStartTimeoutMs;
        await new Promise<void>(done => {
          const finishWait = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', finishWait);
            done();
          };
          const timer = setTimeout(finishWait, drainBudgetMs);
          signal?.addEventListener('abort', finishWait, { once: true });
          stuck.orphanWaiters.push(finishWait);
        });
        if (signal?.aborted) throw failure('cancelled');
        if (worker === stuck && stuck.orphanedId !== undefined && stuck.pending.size === 0) {
          reset(stuck, failure('timeout'));
        }
      }

      const id = ++nextId;
      let current: Worker;
      try { current = worker ??= start(); }
      catch { throw failure('worker'); }
      const effectiveTimeout = current.warm ? timeoutMs : coldStartTimeoutMs;
      return await new Promise<number[]>((resolveVector, reject) => {
        let settled = false;
        const cleanup = () => {
          current.pending.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
        };
        const finish: Finish = (error, vector) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error);
          else if (vector) resolveVector(vector);
        };
        const abort = () => {
          if (settled) return;
          req.aborted = true;
          if (current.inFlightId === id) {
            current.inFlightId = undefined;
            // Do NOT SIGKILL the worker on request-level abort; mark in-flight response orphaned to drain silently.
            current.orphanedId = id;
          }
          finish(failure('cancelled'));
        };
        const timer = setTimeout(() => {
          if (settled) return;
          if (current.inFlightId === id || current.orphanedId !== undefined) reset(current, failure('timeout'));
          else finish(failure('timeout'));
        }, effectiveTimeout);
        const req: PendingRequest = { id, pair, finish, sent: false, aborted: false };
        current.pending.set(id, req);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) {
          abort();
        } else {
          current.queue.push(req);
          pump(current);
        }
      });
    },
    close() { if (worker) reset(worker, failure('cancelled')); },
    lastDiagnostic: () => lastStderr,
  };
}

interface PooledEmbedding {
  inner: QwenEmbedding;
  modelPath: string;
  pythonPath: string;
  leases: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  idleMs: number;
}

const sharedEmbeddingPool = new Map<string, PooledEmbedding>();

/**
 * Share one Python Qwen3-Embedding process across worlds using the exact same model/python/device/dtype/maxTokens,
 * with ref-counted leases and idle eviction after the last lease closes.
 */
export function acquireSharedQwenEmbedding(
  options: QwenEmbeddingOptions & { idleTimeoutMinutes?: number },
): QwenEmbedding {
  const resolvedModel = resolve(options.modelPath);
  const rawPython = options.pythonPath ?? (process.platform === 'win32' ? 'python' : 'python3');
  const resolvedPython = /[\\/]/.test(rawPython) ? resolve(rawPython) : rawPython;
  const key = JSON.stringify([
    resolvedModel,
    rawPython,
    options.device ?? 'auto',
    options.cpuDtype ?? 'float32',
    options.maxTokens ?? 128,
    options.workerPath ?? '',
  ]);
  const idleMs = Math.max(10_000, Math.floor((options.idleTimeoutMinutes ?? 15) * 60_000));
  let entry = sharedEmbeddingPool.get(key);
  if (!entry) {
    entry = { inner: createQwenEmbedding(options), modelPath: resolvedModel, pythonPath: resolvedPython, leases: 0, idleMs };
    sharedEmbeddingPool.set(key, entry);
  } else if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  entry.leases += 1;
  let closed = false;
  return {
    embedPair(prev, curr, format, signal) {
      if (closed) return Promise.reject(failure('cancelled'));
      return entry!.inner.embedPair(prev, curr, format, signal);
    },
    lastDiagnostic: () => entry!.inner.lastDiagnostic?.(),
    close() {
      if (closed) return;
      closed = true;
      const cur = sharedEmbeddingPool.get(key);
      if (cur !== entry) return;
      cur.leases = Math.max(0, cur.leases - 1);
      if (cur.leases === 0 && !cur.idleTimer) {
        cur.idleTimer = setTimeout(() => {
          const latest = sharedEmbeddingPool.get(key);
          if (latest === cur && latest.leases === 0) {
            sharedEmbeddingPool.delete(key);
            latest.inner.close();
          }
        }, cur.idleMs).unref();
      }
    },
  };
}

const isWithinDir = (target: string, base: string): boolean => {
  if (!target || !base) return false;
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const normBase = process.platform === 'win32' ? base.toLowerCase() : base;
  return normTarget === normBase || normTarget.startsWith(normBase + sep);
};

/** Stop and evict only shared embedding workers whose modelPath or pythonPath lives under `dir`. */
export function closeSharedQwenEmbeddingsUnder(dir: string): void {
  const base = resolve(dir);
  for (const [key, entry] of sharedEmbeddingPool) {
    if (isWithinDir(entry.modelPath, base) || isWithinDir(entry.pythonPath, base)) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.inner.close();
      sharedEmbeddingPool.delete(key);
    }
  }
}

/** Immediately stop and evict all idle/active shared embedding workers (used on shutdown). */
export function closeAllSharedQwenEmbeddings(): void {
  for (const [key, entry] of sharedEmbeddingPool) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.inner.close();
    sharedEmbeddingPool.delete(key);
  }
}
