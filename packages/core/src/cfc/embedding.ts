import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { resolve } from 'node:path';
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
  /** Test seam for exercising the process boundary without loading the model. */
  workerPath?: string;
}
export interface QwenEmbedding {
  embedPair(prev: string, curr: string, formatForEmbedding: FormatEmbeddingPair, signal?: AbortSignal): Promise<number[]>;
  /** Kill the current encoder and cancel all its work; a later world start can open a new one. */
  close(): void;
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

type Child = ChildProcessByStdio<Writable, Readable, null>;
type Finish = (error?: Error, vector?: number[]) => void;
type Worker = { child: Child; pending: Map<number, Finish> };

export function createQwenEmbedding(options: QwenEmbeddingOptions): QwenEmbedding {
  if (!options.modelPath.trim()) throw failure('worker');
  const modelPath = resolve(options.modelPath);
  const workerPath = options.workerPath ?? fileURLToPath(new URL('../../assets/cfc/qwen-embedding.py', import.meta.url));
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw failure('timeout');
  let worker: Worker | undefined;
  let nextId = 0;

  function reset(current: Worker, error: Error) {
    if (worker !== current) return;
    worker = undefined;
    current.child.kill('SIGKILL');
    for (const finish of current.pending.values()) finish(error);
    current.pending.clear();
  }

  function start() {
    const child = spawn(options.pythonPath ?? (process.platform === 'win32' ? 'python' : 'python3'), ['-B', '-X', 'utf8', '-u', workerPath, modelPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false' },
    });
    const current: Worker = { child, pending: new Map() };
    const stop = () => reset(current, failure('worker'));
    child.once('error', stop);
    child.stdin.on('error', stop);
    child.stdout.on('error', stop);
    child.once('close', stop);
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('error', stop).on('line', line => {
      try {
        const response: unknown = JSON.parse(line);
        if (!response || typeof response !== 'object' || !('id' in response) ||
            typeof response.id !== 'number') return stop();
        const finish = current.pending.get(response.id);
        if (!finish) return;
        if ('vector' in response && isValidVector(response.vector)) finish(undefined, response.vector);
        else finish(failure('vector'));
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
      const id = ++nextId;
      let current: Worker;
      try { current = worker ??= start(); }
      catch { throw failure('worker'); }
      return await new Promise<number[]>((resolveVector, reject) => {
        const abort = () => reset(current, failure('cancelled'));
        const timer = setTimeout(() => reset(current, failure('timeout')), timeoutMs);
        current.pending.set(id, (error, vector) => {
          current.pending.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          if (error) reject(error);
          else if (vector) resolveVector(vector);
        });
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        else current.child.stdin.write(JSON.stringify({ id, ...pair }) + '\n');
      });
    },
    close() { if (worker) reset(worker, failure('cancelled')); },
  };
}
