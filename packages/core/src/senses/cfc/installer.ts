import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { probeCfcWeights, sharedCfcPaths, type ExecProbe } from './env.ts';
import { downloadCfcWeights, downloadToFile, VA_CFC_WEIGHTS_MANIFEST } from './modelDownload.ts';

export interface CfcEnvSnapshot {
  status: 'missing' | 'checking' | 'installing' | 'uninstalling' | 'ready' | 'failed';
  weightsReady?: boolean;
  stage?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
  sharedDir: string;
  source?: 'shared' | 'configured';
  weightsDir?: string;
}

export interface CfcUninstallOptions {
  ownerId?: string;
}

export interface CfcInstaller {
  snapshot(): CfcEnvSnapshot;
  setOwner?(ownerId: string, weightsDir?: string): void;
  removeOwner?(ownerId: string): void;
  recheck(): Promise<CfcEnvSnapshot>;
  install(): Promise<CfcEnvSnapshot>;
  uninstall(options?: CfcUninstallOptions): Promise<CfcEnvSnapshot>;
  cancel(): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function uvJsonUrls(): string[] {
  const override = process.env.DSH_CFC_UV_JSON_URL?.trim();
  return [
    ...(override ? [override] : []),
    'https://pypi.org/pypi/uv/json',
    // Aliyun web JSON stays current (unlike stale TUNA 2024 snapshot); verified via wheel sha256 when provided.
    'https://mirrors.aliyun.com/pypi/web/json/uv',
  ];
}

function uvPlatformTag(): string {
  if (process.platform === 'win32') return process.arch === 'arm64' ? 'win_arm64' : 'win_amd64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macosx_11_0_arm64' : 'macosx_10_12_x86_64';
  return process.arch === 'arm64' ? 'manylinux_2_17_aarch64' : 'manylinux_2_17_x86_64';
}

export async function extractBinaryFromWheel(wheelFile: string, exeName: string, destFile: string): Promise<void> {
  const buf = await readFile(wheelFile);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('uv 压缩包格式无效（未找到目录表）');
  const cdCount = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('uv 压缩包目录项损坏');
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const uncompSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const entryName = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;
    if (entryName !== exeName && !entryName.endsWith('/' + exeName)) continue;
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('uv 压缩包本地文件头损坏');
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const payload = buf.subarray(dataStart, dataStart + compSize);
    const content = method === 0 ? payload : method === 8 ? inflateRawSync(payload) : (() => { throw new Error(`不支持的压缩方式 ${method}`); })();
    if (content.length !== uncompSize) throw new Error('uv 二进制解压长度不匹配');
    const tmp = `${destFile}.tmp`;
    await writeFile(tmp, content);
    if (process.platform !== 'win32') await chmod(tmp, 0o755);
    await rename(tmp, destFile);
    return;
  }
  throw new Error('解压 uv 失败，未找到可执行文件');
}

/** Shared uv bootstrapper kept here because src/senses/listen_song/prepare.ts reuses it. */
export async function defaultEnsureUv(
  paths: ReturnType<typeof sharedCfcPaths>, signal: AbortSignal, _exec: ExecProbe, fetcher: typeof fetch = fetch,
): Promise<string> {
  if (existsSync(paths.uvBin)) return paths.uvBin;
  await mkdir(paths.binDir, { recursive: true });
  const tag = uvPlatformTag();
  let lastError: unknown;
  for (const metaUrl of uvJsonUrls()) {
    signal.throwIfAborted();
    try {
      const metaRes = await fetcher(metaUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
      if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status}`);
      const meta = await metaRes.json() as { urls?: Array<{ packagetype?: string; filename?: string; url?: string; digests?: { sha256?: string } }> };
      const wheel = meta.urls?.find(u => u.packagetype === 'bdist_wheel' && u.filename?.includes(tag) && u.url);
      if (!wheel?.url) throw new Error(`未找到匹配架构 ${tag} 的 uv 包`);
      const wheelFile = join(paths.binDir, 'uv.whl');
      await downloadToFile({
        url: wheel.url, dest: wheelFile, label: 'uv', signal, fetcher,
        connectTimeoutMs: 30_000, stallTimeoutMs: 60_000,
        ...(wheel.digests?.sha256 ? { expectedSha256: wheel.digests.sha256 } : {}),
      });
      await extractBinaryFromWheel(wheelFile, process.platform === 'win32' ? 'uv.exe' : 'uv', paths.uvBin);
      await rm(wheelFile, { force: true });
      return paths.uvBin;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      lastError = error;
    }
  }
  throw new Error(`准备 uv 失败：${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

export function createCfcInstaller(options: {
  sharedDir: string;
  weightsDir?: string;
  worldId?: string;
  registry?: Map<string, CfcInstaller>;
  downloadWeights?: (opts: { weightsDir: string; manifest?: typeof VA_CFC_WEIGHTS_MANIFEST; signal: AbortSignal; onProgress(p: { downloadedBytes: number; totalBytes: number; file: string }): void }) => Promise<void>;
  verifyWeights?: (signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof probeCfcWeights>>>;
  removeDir?: (target: string) => Promise<void>;
}): CfcInstaller {
  const key = resolve(options.sharedDir);
  const existing = options.registry?.get(key);
  if (existing) {
    if (options.worldId) existing.setOwner?.(options.worldId, options.weightsDir);
    return existing;
  }

  const paths = sharedCfcPaths(key);
  const removeDir = options.removeDir ?? (target => rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const listeners = new Set<() => void>();
  const owners = new Map<string, string | undefined>();
  if (options.worldId) owners.set(options.worldId, options.weightsDir);
  else if (options.weightsDir) owners.set('__default__', options.weightsDir);

  const effectiveWeightsDir = (): string | undefined => {
    for (const dir of owners.values()) {
      if (dir?.trim()) return dir.trim();
    }
    return options.weightsDir?.trim() || undefined;
  };
  const otherOwnersOf = (ownerId?: string): string[] => {
    if (!ownerId) return [];
    return [...owners.keys()].filter(id => id !== ownerId);
  };

  let weightsReady = false;
  let weightsDir: string | undefined;
  let source: 'shared' | 'configured' | undefined;

  const buildSnapshot = (patch: {
    status: CfcEnvSnapshot['status'];
    stage?: string;
    downloadedBytes?: number;
    totalBytes?: number;
    error?: string;
  }): CfcEnvSnapshot => ({
    status: patch.status,
    weightsReady,
    ...(source ? { source } : {}),
    ...(weightsDir ? { weightsDir } : {}),
    ...(patch.stage !== undefined ? { stage: patch.stage } : {}),
    ...(patch.downloadedBytes !== undefined ? { downloadedBytes: patch.downloadedBytes } : {}),
    ...(patch.totalBytes !== undefined ? { totalBytes: patch.totalBytes } : {}),
    ...(patch.error !== undefined ? { error: patch.error } : {}),
    sharedDir: key,
  });

  type OpKind = 'recheck' | 'install' | 'uninstall';
  let state: CfcEnvSnapshot = buildSnapshot({ status: 'missing' });
  let inflightTail: { kind: OpKind; promise: Promise<CfcEnvSnapshot> } | undefined;
  let activeOp: { kind: OpKind; controller: AbortController } | undefined;
  let opQueue: Promise<unknown> = Promise.resolve();
  let pendingUninstall: { ownerId?: string; abortedByNewOwner: boolean; deleting: boolean; controller?: AbortController } | undefined;
  let disposed = false;

  const emit = () => { for (const listener of listeners) listener(); };
  const update = (next: CfcEnvSnapshot) => {
    if (disposed) return state;
    state = next;
    emit();
    return state;
  };
  const verify = (signal?: AbortSignal) => options.verifyWeights
    ? options.verifyWeights(signal)
    : probeCfcWeights({ sharedDir: key, weightsDir: effectiveWeightsDir(), signal });

  function setOwner(ownerId: string, dir?: string): void {
    owners.set(ownerId, dir);
    if (pendingUninstall?.ownerId && pendingUninstall.ownerId !== ownerId && !pendingUninstall.deleting) {
      pendingUninstall.abortedByNewOwner = true;
      pendingUninstall.controller?.abort(new Error(`其他世界（${ownerId}）已接入此共享目录，已中止卸载`));
    }
  }

  function removeOwner(ownerId: string): void {
    owners.delete(ownerId);
  }

  function enqueueOp(
    kind: OpKind,
    buildInitial: () => CfcEnvSnapshot,
    fn: (signal: AbortSignal, abort: AbortController) => Promise<CfcEnvSnapshot>,
  ): Promise<CfcEnvSnapshot> {
    if (disposed) return Promise.resolve(state);
    if (inflightTail && inflightTail.kind === kind) return inflightTail.promise;
    if (!inflightTail && kind === 'install' && weightsReady) {
      const readySnap = buildSnapshot({ status: 'ready' });
      return Promise.resolve(state.status === 'ready' ? state : update(readySnap));
    }
    if (kind === 'uninstall' && activeOp) activeOp.controller.abort(new Error('正在卸载'));
    const idle = !inflightTail;
    if (idle) update(buildInitial());
    const nextRun = opQueue.catch(() => {}).then(async () => {
      let current: { kind: OpKind; controller: AbortController } | undefined;
      try {
        if (disposed) return state;
        if (kind === 'install' && weightsReady) return update(buildSnapshot({ status: 'ready' }));
        const abort = new AbortController();
        current = activeOp = { kind, controller: abort };
        if (!idle) update(buildInitial());
        return await fn(abort.signal, abort);
      } finally {
        if (current && activeOp === current) activeOp = undefined;
        if (inflightTail?.promise === nextRun) inflightTail = undefined;
      }
    });
    opQueue = nextRun;
    inflightTail = { kind, promise: nextRun };
    return nextRun;
  }

  async function recheck(): Promise<CfcEnvSnapshot> {
    return enqueueOp(
      'recheck',
      () => buildSnapshot({ status: 'checking', stage: '正在检查情绪权重' }),
      async signal => {
        try {
          const w = await verify(signal);
          if (disposed || signal.aborted) return state;
          if (w.ready) {
            weightsReady = true;
            weightsDir = w.weightsDir;
            source = w.source;
            return update(buildSnapshot({ status: 'ready' }));
          }
          weightsReady = false;
          weightsDir = undefined;
          source = undefined;
          return update(buildSnapshot({ status: w.reason ? 'failed' : 'missing', ...(w.reason ? { error: w.reason } : {}) }));
        } catch (error) {
          if (disposed || signal.aborted) return state;
          return update(buildSnapshot({ status: 'failed', error: error instanceof Error ? error.message : String(error) }));
        }
      },
    );
  }

  async function install(): Promise<CfcEnvSnapshot> {
    return enqueueOp(
      'install',
      () => buildSnapshot({ status: 'installing', stage: '正在检查情绪权重' }),
      async signal => {
        try {
          const initial = await verify(signal);
          if (initial.ready) {
            weightsReady = true;
            weightsDir = initial.weightsDir;
            source = initial.source;
            return update(buildSnapshot({ status: 'ready' }));
          }
          update(buildSnapshot({ status: 'installing', stage: '正在下载 VA-CfC 动力学权重（无需 Python）', downloadedBytes: 0 }));
          const weightsDownloader = options.downloadWeights ?? (opts => downloadCfcWeights(opts));
          await weightsDownloader({
            weightsDir: paths.weightsDir,
            manifest: VA_CFC_WEIGHTS_MANIFEST,
            signal,
            onProgress: p => update(buildSnapshot({
              status: 'installing',
              stage: `正在下载 VA-CfC 权重（${p.file}）`,
              downloadedBytes: p.downloadedBytes,
              totalBytes: p.totalBytes,
            })),
          });
          const finalW = await verify(signal);
          if (!finalW.ready) throw new Error(finalW.reason || 'VA-CfC 权重校验未通过');
          weightsReady = true;
          weightsDir = finalW.weightsDir;
          source = finalW.source;
          return update(buildSnapshot({ status: 'ready' }));
        } catch (error) {
          if (disposed) return state;
          const message = signal.aborted ? '安装已取消' : error instanceof Error ? error.message : String(error);
          if (!weightsReady) weightsReady = false;
          return update(buildSnapshot({ status: 'failed', error: message }));
        }
      },
    );
  }

  async function uninstall(uninstallOpts?: CfcUninstallOptions): Promise<CfcEnvSnapshot> {
    const ownerId = uninstallOpts?.ownerId;
    const existingOthers = otherOwnersOf(ownerId);
    if (existingOthers.length > 0) {
      throw new Error(`其他世界（${existingOthers.join('、')}）正在共用此 VA-CfC 共享目录，无法从当前世界直接清理共享环境`);
    }
    const uninstallToken: { ownerId?: string; abortedByNewOwner: boolean; deleting: boolean; controller?: AbortController } = {
      ownerId,
      abortedByNewOwner: false,
      deleting: false,
    };
    pendingUninstall = uninstallToken;

    const checkExclusive = (): string | undefined => {
      const others = otherOwnersOf(ownerId);
      if (uninstallToken.abortedByNewOwner || others.length > 0) {
        return `其他世界（${others.length ? others.join('、') : '新世界'}）正在共用此 VA-CfC 共享目录，已中止卸载`;
      }
      return undefined;
    };

    return enqueueOp(
      'uninstall',
      () => buildSnapshot({ status: 'uninstalling', stage: '正在停止服务并清理共享目录' }),
      async (signal, abort) => {
        uninstallToken.controller = abort;
        try {
          const conflictBefore = checkExclusive();
          if (conflictBefore) {
            return update(buildSnapshot({ status: 'failed', error: `卸载失败：${conflictBefore}` }));
          }
          // Remove only our plugin's own sharedDir (which also cleans any legacy plugin-installed Python/Qwen files).
          if (existsSync(key)) {
            if (signal.aborted) return update(buildSnapshot({ status: 'failed', error: '卸载失败：卸载已取消' }));
            uninstallToken.deleting = true;
            await removeDir(key);
          }
          weightsReady = false;
          weightsDir = undefined;
          source = undefined;
          if (disposed) return state;
          const w = await verify(signal);
          if (disposed) return state;
          if (w.ready) {
            weightsReady = true;
            weightsDir = w.weightsDir;
            source = w.source;
            return update(buildSnapshot({ status: 'ready' }));
          }
          return update(buildSnapshot({ status: 'missing' }));
        } catch (error) {
          if (disposed) return state;
          return update(buildSnapshot({ status: 'failed', error: `卸载失败：${error instanceof Error ? error.message : String(error)}` }));
        } finally {
          if (pendingUninstall === uninstallToken) pendingUninstall = undefined;
        }
      },
    );
  }

  const instance: CfcInstaller = {
    snapshot: () => state,
    setOwner,
    removeOwner,
    recheck,
    install,
    uninstall,
    cancel() { if (activeOp && activeOp.kind !== 'uninstall') activeOp.controller.abort(new Error('用户取消')); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { disposed = true; activeOp?.controller.abort(new Error('插件卸载')); listeners.clear(); },
  };
  options.registry?.set(key, instance);
  return instance;
}
