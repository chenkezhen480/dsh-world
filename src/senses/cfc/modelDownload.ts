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
  } catch {
    return false;
  }
}

export async function downloadQwenEmbeddingModel(options: {
  modelDir: string;
  tmpDir: string;
  hosts?: readonly string[];
  manifest?: readonly ModelManifestEntry[];
  revision?: string;
  fetch?: typeof fetch;
  signal: AbortSignal;
  onProgress?(progress: { downloadedBytes: number; totalBytes: number; file: string }): void;
}): Promise<void> {
  const hosts = options.hosts ?? DEFAULT_HF_HOSTS;
  const manifest = options.manifest ?? QWEN_EMBEDDING_MANIFEST;
  const revision = options.revision ?? QWEN_EMBEDDING_REVISION;
  const fetcher = options.fetch ?? fetch;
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
    await mkdir(dirname(target), { recursive: true });

    let lastError: unknown;
    let downloaded = false;
    for (const host of hosts) {
      options.signal.throwIfAborted();
      const url = `${host.replace(/\/+$/, '')}/${QWEN_EMBEDDING_REPO}/resolve/${revision}/${entry.path}`;
      const part = target + '.part';
      try {
        const res = await fetcher(url, { signal: AbortSignal.any([options.signal, AbortSignal.timeout(60_000)]) });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const hash = createHash('sha256');
        let bytes = 0;
        const out = createWriteStream(part);
        try {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            options.signal.throwIfAborted();
            bytes += value.byteLength;
            hash.update(value);
            if (!out.write(value)) {
              await new Promise<void>((resolveWrite, rejectWrite) => {
                out.once('drain', resolveWrite);
                out.once('error', rejectWrite);
              });
            }
            options.onProgress?.({ downloadedBytes: completedBytes + bytes, totalBytes, file: entry.path });
          }
          await new Promise<void>((resolveEnd, rejectEnd) => {
            out.once('error', rejectEnd);
            out.end(() => resolveEnd());
          });
        } catch (error) {
          out.destroy();
          await rm(part, { force: true });
          throw error;
        }
        if (bytes !== entry.size) {
          await rm(part, { force: true });
          throw new Error(`${entry.path} 大小不匹配（预期 ${entry.size}，实际 ${bytes}）`);
        }
        if (entry.sha256 && hash.digest('hex') !== entry.sha256) {
          await rm(part, { force: true });
          throw new Error(`${entry.path} SHA-256 校验失败`);
        }
        await rename(part, target);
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
