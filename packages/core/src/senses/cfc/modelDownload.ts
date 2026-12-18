import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { insideDir } from '../../worldScope.ts';

export const QWEN_EMBEDDING_REPO = 'Qwen/Qwen3-Embedding-0.6B';
export const QWEN_EMBEDDING_REVISION = '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3';
export const QWEN_MODEL_SAFETENSORS_SHA256 = '0437e45c94563b09e13cb7a64478fc406947a93cb34a7e05870fc8dcd48e23fd';
export const DEFAULT_HF_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com'] as const;

export interface ModelManifestEntry {
  path: string;
  size: number;
  sha256?: string;
}

/** Immutable commit manifest for Qwen/Qwen3-Embedding-0.6B@97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3. */
export const QWEN_EMBEDDING_MANIFEST: readonly ModelManifestEntry[] = [
  { path: '1_Pooling/config.json', size: 313 },
  { path: 'config.json', size: 727 },
  { path: 'config_sentence_transformers.json', size: 215 },
  { path: 'generation_config.json', size: 117 },
  { path: 'merges.txt', size: 1_671_853 },
  { path: 'model.safetensors', size: 1_191_586_416, sha256: QWEN_MODEL_SAFETENSORS_SHA256 },
  { path: 'modules.json', size: 349 },
  { path: 'tokenizer.json', size: 11_423_705, sha256: 'def76fb086971c7867b829c23a26261e38d9d74e02139253b38aeb9df8b4b50a' },
  { path: 'tokenizer_config.json', size: 9_706 },
  { path: 'vocab.json', size: 2_776_833 },
];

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

async function alreadyValid(file: string, entry: ModelManifestEntry, signal: AbortSignal): Promise<boolean> {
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

export async function downloadQwenEmbeddingModel(options: {
  modelDir: string;
  tmpDir: string;
  hosts?: readonly string[];
  manifest?: readonly ModelManifestEntry[];
  revision?: string;
  fetch?: typeof fetch;
  signal: AbortSignal;
  connectTimeoutMs?: number;
  stallTimeoutMs?: number;
  onProgress?(progress: { downloadedBytes: number; totalBytes: number; file: string }): void;
}): Promise<void> {
  const hosts = options.hosts ?? DEFAULT_HF_HOSTS;
  const manifest = options.manifest ?? QWEN_EMBEDDING_MANIFEST;
  const revision = options.revision ?? QWEN_EMBEDDING_REVISION;
  const totalBytes = manifest.reduce((sum, entry) => sum + entry.size, 0);

  for (const entry of manifest) safeModelTarget(options.tmpDir, entry.path);
  await mkdir(options.tmpDir, { recursive: true });

  let completedBytes = 0;
  for (const entry of manifest) {
    options.signal.throwIfAborted();
    const target = safeModelTarget(options.tmpDir, entry.path);
    if (await alreadyValid(target, entry, options.signal)) {
      completedBytes += entry.size;
      options.onProgress?.({ downloadedBytes: completedBytes, totalBytes, file: entry.path });
      continue;
    }
    await rm(target, { force: true });

    let lastError: unknown;
    let downloaded = false;
    for (const host of hosts) {
      options.signal.throwIfAborted();
      const url = `${host.replace(/\/+$/, '')}/${QWEN_EMBEDDING_REPO}/resolve/${revision}/${entry.path}`;
      try {
        const bytes = await downloadToFile({
          url, dest: target, label: entry.path, signal: options.signal,
          fetcher: options.fetch,
          connectTimeoutMs: options.connectTimeoutMs,
          stallTimeoutMs: options.stallTimeoutMs,
          expectedSize: entry.size,
          expectedSha256: entry.sha256,
          onBytes: fileBytes => options.onProgress?.({ downloadedBytes: completedBytes + fileBytes, totalBytes, file: entry.path }),
        });
        completedBytes += bytes;
        downloaded = true;
        break;
      } catch (error) {
        if (options.signal.aborted) throw options.signal.reason;
        lastError = error;
      }
    }
    if (!downloaded) throw new Error(`下载 ${entry.path} 失败：${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  // Re-verify all required files before atomic promotion.
  for (const entry of manifest) {
    const target = safeModelTarget(options.tmpDir, entry.path);
    if (!await alreadyValid(target, entry, options.signal)) throw new Error(`模型校验失败：${entry.path}`);
  }
  const backup = `${options.modelDir}.old-${Date.now()}`;
  let movedOld = false;
  try {
    try { await rename(options.modelDir, backup); movedOld = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await mkdir(dirname(options.modelDir), { recursive: true });
    await rename(options.tmpDir, options.modelDir);
  } catch (error) {
    if (movedOld) await rename(backup, options.modelDir).catch(() => {});
    throw error;
  }
  if (movedOld) await rm(backup, { recursive: true, force: true }).catch(() => {});
}

export const VA_CFC_WEIGHTS_REPO = 'chenkezhen480/VA-CFC';
export const VA_CFC_WEIGHTS_REVISION = 'v4.0.0';
export const DEFAULT_WEIGHTS_BASES = [
  `https://raw.githubusercontent.com/${VA_CFC_WEIGHTS_REPO}/${VA_CFC_WEIGHTS_REVISION}`,
  `https://cdn.jsdelivr.net/gh/${VA_CFC_WEIGHTS_REPO}@${VA_CFC_WEIGHTS_REVISION}`,
] as const;

export interface WeightManifestEntry {
  localName: string;
  remotePath: string;
  size: number;
  sha256: string;
}

/** Immutable release manifest for chenkezhen480/VA-CFC@v4.0.0. */
export const VA_CFC_WEIGHTS_MANIFEST: readonly WeightManifestEntry[] = [
  {
    localName: 'va_cfc_v4_weights.json',
    remotePath: 'v4/data/va_cfc_v4.json',
    size: 163_558,
    sha256: 'b70856de6610b9bb6df9a81208c67757f61cfb7aad2f5a170b8d1a24cdc81efc',
  },
  {
    localName: 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json',
    remotePath: 'data/semantic_va_head_v4_4_ctx_qwen3_mrl128.json',
    size: 144_788,
    sha256: '66fc65df19fed39a5ff36b652f87c49c3b8b77fdbea6cd061b656aa1edd95633',
  },
  {
    localName: 'dream-replay.jsonl',
    remotePath: 'v4/data/trajectories_v4.jsonl',
    size: 361_528,
    sha256: '71f772b25816a48c98feac409b0fef4fbb21a9b9f850549dc0d886eabaea7907',
  },
];

/** Lightweight engine-only manifest (~513 KiB, zero Python / Qwen / Semantic VA Head) for llm-inline scorer. */
export const VA_CFC_ENGINE_WEIGHTS_MANIFEST: readonly WeightManifestEntry[] = [
  VA_CFC_WEIGHTS_MANIFEST[0]!,
  VA_CFC_WEIGHTS_MANIFEST[2]!,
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
