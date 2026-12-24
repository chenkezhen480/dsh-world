import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { cfcWeightFiles, VA_CFC_WEIGHTS_REVISION, type WeightManifestEntry } from '../../cfc/weights.ts';
import { insideDir } from '../../worldScope.ts';

interface SizeEntry {
  path: string;
  size: number;
  sha256?: string;
}

export async function fileSha256(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

function safeModelTarget(root: string, rel: string): string {
  if (!rel || rel.includes('\0') || rel.includes('\\') || isAbsolute(rel) || rel.split('/').some(seg => !seg || seg === '.' || seg === '..')) {
    throw new Error(`模型文件路径非法：${rel}`);
  }
  const absRoot = resolve(root);
  const absTarget = resolve(absRoot, ...rel.split('/'));
  if (!insideDir(absRoot, absTarget)) throw new Error(`模型文件路径越界：${rel}`);
  return absTarget;
}

async function alreadyValid(file: string, entry: SizeEntry, signal: AbortSignal): Promise<boolean> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size !== entry.size) return false;
    if (entry.sha256 && (await fileSha256(file, signal)) !== entry.sha256) return false;
    return true;
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  }
}

export async function downloadToFile(options: {
  url: string;
  dest: string;
  part?: string;
  label?: string;
  signal: AbortSignal;
  fetcher?: typeof fetch;
  connectTimeoutMs?: number;
  stallTimeoutMs?: number;
  expectedSize?: number;
  expectedSha256?: string;
  onBytes?(bytes: number): void;
}): Promise<number> {
  options.signal.throwIfAborted();
  const fetcher = options.fetcher ?? fetch;
  const connectMs = options.connectTimeoutMs ?? 30_000;
  const stallMs = options.stallTimeoutMs ?? 60_000;
  const part = options.part ?? `${options.dest}.part`;
  const label = options.label ?? options.dest;

  await mkdir(dirname(part), { recursive: true });
  const reqCtrl = new AbortController();
  const onParentAbort = () => reqCtrl.abort(options.signal.reason);
  options.signal.addEventListener('abort', onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetTimer = (ms: number, reasonText: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => reqCtrl.abort(new Error(reasonText)), ms);
  };

  let res: Response;
  try {
    resetTimer(connectMs, `连接超时（${label}）`);
    res = await fetcher(options.url, { signal: reqCtrl.signal });
    clearTimeout(timer);
  } catch (error) {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onParentAbort);
    if (options.signal.aborted) throw options.signal.reason;
    throw reqCtrl.signal.aborted ? (reqCtrl.signal.reason as Error) : error;
  }

  if (!res.ok || !res.body) {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onParentAbort);
    throw new Error(`HTTP ${res.status}`);
  }

  const hash = options.expectedSha256 ? createHash('sha256') : undefined;
  let bytes = 0;
  const out = createWriteStream(part);
  let streamErr: Error | undefined;
  let rejectRace: ((err: unknown) => void) | undefined;
  const abortedOrStreamFailed = new Promise<never>((_res, rej) => { rejectRace = rej; });
  out.on('error', err => {
    streamErr = err;
    rejectRace?.(err);
  });
  const onReqAbort = () => rejectRace?.(reqCtrl.signal.reason);
  if (reqCtrl.signal.aborted) onReqAbort();
  else reqCtrl.signal.addEventListener('abort', onReqAbort, { once: true });

  const reader = res.body.getReader();
  const closeDone = new Promise<void>(resolveClose => out.once('close', resolveClose));
  try {
    for (;;) {
      resetTimer(stallMs, `下载停滞超时（${label}）`);
      const next = await Promise.race([reader.read(), abortedOrStreamFailed]);
      if (streamErr) throw streamErr;
      if (next.done || !next.value) break;
      options.signal.throwIfAborted();
      reqCtrl.signal.throwIfAborted();
      bytes += next.value.byteLength;
      hash?.update(next.value);
      if (!out.write(next.value)) {
        await Promise.race([
          new Promise<void>(resolveDrain => out.once('drain', resolveDrain)),
          abortedOrStreamFailed,
        ]);
      }
      options.onBytes?.(bytes);
    }
    clearTimeout(timer);
    if (streamErr) throw streamErr;
    await Promise.race([
      new Promise<void>((resolveEnd, rejectEnd) => out.end((err?: Error | null) => err ? rejectEnd(err) : resolveEnd())),
      abortedOrStreamFailed,
    ]);
    await closeDone;
    if (streamErr) throw streamErr;
  } catch (error) {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
    out.destroy();
    await closeDone.catch(() => {});
    await rm(part, { force: true }).catch(() => {});
    if (options.signal.aborted) throw options.signal.reason;
    if (reqCtrl.signal.aborted && !streamErr) throw reqCtrl.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    reqCtrl.signal.removeEventListener('abort', onReqAbort);
    options.signal.removeEventListener('abort', onParentAbort);
  }

  if (options.expectedSize !== undefined && bytes !== options.expectedSize) {
    await rm(part, { force: true });
    throw new Error(`${label} 大小不匹配（预期 ${options.expectedSize}，实际 ${bytes}）`);
  }
  if (options.expectedSha256 && hash!.digest('hex') !== options.expectedSha256) {
    await rm(part, { force: true });
    throw new Error(`${label} SHA-256 校验失败`);
  }
  await rename(part, options.dest);
  return bytes;
}

export const VA_CFC_WEIGHTS_REPO = 'chenkezhen480/VA-CFC';
export { VA_CFC_WEIGHTS_REVISION, type WeightManifestEntry };
export const DEFAULT_WEIGHTS_BASES = [
  `https://raw.githubusercontent.com/${VA_CFC_WEIGHTS_REPO}/${VA_CFC_WEIGHTS_REVISION}`,
  `https://cdn.jsdelivr.net/gh/${VA_CFC_WEIGHTS_REPO}@${VA_CFC_WEIGHTS_REVISION}`,
] as const;

export const VA_CFC_WEIGHTS_MANIFEST: readonly WeightManifestEntry[] = Object.values(cfcWeightFiles);

/** Lightweight engine-only manifest (zero Python / Qwen / Semantic VA Head) for llm-inline scorer. */
export const VA_CFC_ENGINE_WEIGHTS_MANIFEST: readonly WeightManifestEntry[] = [
  cfcWeightFiles.engine,
  cfcWeightFiles.replay,
];

export async function downloadCfcWeights(options: {
  weightsDir: string;
  bases?: readonly string[];
  manifest?: readonly WeightManifestEntry[];
  fetch?: typeof fetch;
  signal: AbortSignal;
  connectTimeoutMs?: number;
  stallTimeoutMs?: number;
  onProgress?(progress: { downloadedBytes: number; totalBytes: number; file: string }): void;
}): Promise<void> {
  const bases = options.bases ?? DEFAULT_WEIGHTS_BASES;
  const manifest = options.manifest ?? VA_CFC_WEIGHTS_MANIFEST;
  const totalBytes = manifest.reduce((sum, entry) => sum + entry.size, 0);

  for (const entry of manifest) safeModelTarget(options.weightsDir, entry.localName);
  await mkdir(options.weightsDir, { recursive: true });

  let completedBytes = 0;
  for (const entry of manifest) {
    options.signal.throwIfAborted();
    const target = safeModelTarget(options.weightsDir, entry.localName);
    if (await alreadyValid(target, { path: entry.localName, size: entry.size, sha256: entry.sha256 }, options.signal)) {
      completedBytes += entry.size;
      options.onProgress?.({ downloadedBytes: completedBytes, totalBytes, file: entry.localName });
      continue;
    }
    await rm(target, { force: true });

    let lastError: unknown;
    let downloaded = false;
    for (const base of bases) {
      options.signal.throwIfAborted();
      const url = `${base.replace(/\/+$/, '')}/${entry.remotePath.replace(/^\/+/, '')}`;
      try {
        const bytes = await downloadToFile({
          url, dest: target, label: entry.localName, signal: options.signal,
          fetcher: options.fetch,
          connectTimeoutMs: options.connectTimeoutMs,
          stallTimeoutMs: options.stallTimeoutMs,
          expectedSize: entry.size,
          expectedSha256: entry.sha256,
          onBytes: fileBytes => options.onProgress?.({ downloadedBytes: completedBytes + fileBytes, totalBytes, file: entry.localName }),
        });
        completedBytes += bytes;
        downloaded = true;
        break;
      } catch (error) {
        if (options.signal.aborted) throw options.signal.reason;
        lastError = error;
      }
    }
    if (!downloaded) throw new Error(`下载 VA-CfC 权重 ${entry.localName} 失败：${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
}
