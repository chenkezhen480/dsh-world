import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { closeAllSharedQwenEmbeddings } from '../../cfc/embedding.ts';
import { detectSystemPython, probeCfcEnvironment, runCommand, sharedCfcPaths, type ConfiguredCfcPaths, type ExecProbe } from './env.ts';
import { downloadCfcWeights, downloadQwenEmbeddingModel, downloadToFile } from './modelDownload.ts';

export interface CfcEnvSnapshot {
  status: 'missing' | 'checking' | 'installing' | 'uninstalling' | 'ready' | 'failed';
  stage?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
  sharedDir: string;
  source?: 'shared' | 'configured';
  modelPath?: string;
  pythonPath?: string;
  weightsDir?: string;
}

export interface CfcInstaller {
  snapshot(): CfcEnvSnapshot;
  configure?(ownerId: string, cfg?: ConfiguredCfcPaths): void;
  recheck(): Promise<CfcEnvSnapshot>;
  install(): Promise<CfcEnvSnapshot>;
  uninstall(): Promise<CfcEnvSnapshot>;
  cancel(): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function torchIndexes(): string[] {
  const override = process.env.DSH_CFC_TORCH_INDEX_URL?.trim();
  return [
    ...(override ? [override] : []),
    'https://download.pytorch.org/whl/cpu',
    // Keep working community/mirror fallbacks; old TUNA/Aliyun /pytorch-wheels/cpu paths return HTTP 404.
    'https://mirror.sjtu.edu.cn/pytorch-wheels/cpu',
  ];
}
function pypiIndexes(): string[] {
  const override = process.env.DSH_CFC_PYPI_INDEX_URL?.trim();
  return [
    ...(override ? [override] : []),
    'https://pypi.org/simple',
    'https://pypi.tuna.tsinghua.edu.cn/simple',
    'https://mirrors.aliyun.com/pypi/simple',
  ];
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

async function defaultEnsureUv(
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

async function pipInstallWithMirrors(
  runInstall: (indexUrl: string) => Promise<void>, indexes: readonly string[], signal: AbortSignal,
): Promise<void> {
  let lastError: unknown;
  for (const indexUrl of indexes) {
    signal.throwIfAborted();
    try { await runInstall(indexUrl); return; }
    catch (error) { if (signal.aborted) throw signal.reason; lastError = error; }
  }
  throw lastError;
}

export function createCfcInstaller(options: {
  sharedDir: string;
  configured?: ConfiguredCfcPaths;
  worldId?: string;
  registry?: Map<string, CfcInstaller>;
  exec?: ExecProbe;
  probeSystemPython?: () => Promise<string | undefined>;
  ensureUv?: (paths: ReturnType<typeof sharedCfcPaths>, signal: AbortSignal) => Promise<string>;
  downloadModel?: (opts: { modelDir: string; tmpDir: string; signal: AbortSignal; onProgress(p: { downloadedBytes: number; totalBytes: number; file: string }): void }) => Promise<void>;
  downloadWeights?: (opts: { weightsDir: string; signal: AbortSignal; onProgress(p: { downloadedBytes: number; totalBytes: number; file: string }): void }) => Promise<void>;
  verifyReady?: (signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof probeCfcEnvironment>>>;
}): CfcInstaller {
  const key = resolve(options.sharedDir);
  const existing = options.registry?.get(key);
  if (existing) {
    if (options.worldId && options.configured?.modelPath) existing.configure?.(options.worldId, options.configured);
    return existing;
  }

  const paths = sharedCfcPaths(key);
  const exec = options.exec ?? runCommand;
  const listeners = new Set<() => void>();
  const configuredMap = new Map<string, ConfiguredCfcPaths>();
  if (options.configured?.modelPath?.trim()) {
    configuredMap.set(options.worldId ?? '__default__', options.configured);
  }
  let state: CfcEnvSnapshot = { status: 'missing', sharedDir: key };
  let inflight: Promise<CfcEnvSnapshot> | undefined;
  let inflightKind: 'recheck' | 'install' | 'uninstall' | undefined;
  let opQueue: Promise<unknown> = Promise.resolve();
  let controller: AbortController | undefined;
  let disposed = false;

  const emit = () => { for (const listener of listeners) listener(); };
  const update = (next: CfcEnvSnapshot) => {
    if (disposed) return state;
    state = next;
    emit();
    return state;
  };
  const verify = (signal?: AbortSignal) => options.verifyReady
    ? options.verifyReady(signal)
    : probeCfcEnvironment({ sharedDir: key, configured: [...configuredMap.values()], runProbe: exec, signal });

  function configure(ownerId: string, cfg?: ConfiguredCfcPaths): void {
    if (cfg?.modelPath?.trim()) configuredMap.set(ownerId, cfg);
    else configuredMap.delete(ownerId);
  }

  /** Serialize state-mutating operations so concurrent callers waiting on a previous op never race into parallel installs. */
  function enqueueOp(
    kind: 'recheck' | 'install' | 'uninstall',
    initialSnapshot: CfcEnvSnapshot,
    fn: (signal: AbortSignal) => Promise<CfcEnvSnapshot>,
  ): Promise<CfcEnvSnapshot> {
    if (disposed) return Promise.resolve(state);
    if (inflight && inflightKind === kind) return inflight;
    if (kind === 'uninstall' && inflight) controller?.abort(new Error('正在卸载'));
    const idle = !inflight;
    if (idle) {
      inflightKind = kind;
      update(initialSnapshot);
    }
    const nextRun = opQueue.catch(() => {}).then(async () => {
      let abort: AbortController | undefined;
      try {
        if (disposed) return state;
        if (kind === 'install' && state.status === 'ready') return state;
        abort = controller = new AbortController();
        inflightKind = kind;
        if (!idle) update(initialSnapshot);
        return await fn(abort.signal);
      } finally {
        if (abort && controller === abort) controller = undefined;
        if (inflight === nextRun) { inflight = undefined; inflightKind = undefined; }
      }
    });
    opQueue = nextRun;
    inflight = nextRun;
    return nextRun;
  }

  async function recheck(): Promise<CfcEnvSnapshot> {
    if (disposed) return state;
    if (inflight) return inflight;
    return enqueueOp('recheck', { status: 'checking', stage: '正在检查环境', sharedDir: key }, async signal => {
      try {
        const res = await verify(signal);
        if (disposed || signal.aborted) return state;
        return res.ready
          ? update({ status: 'ready', sharedDir: key, source: res.source, modelPath: res.modelPath, pythonPath: res.pythonPath, weightsDir: res.weightsDir })
          : update({ status: res.reason ? 'failed' : 'missing', ...(res.reason ? { error: res.reason } : {}), sharedDir: key });
      } catch (error) {
        if (disposed || signal.aborted) return state;
        return update({ status: 'failed', error: error instanceof Error ? error.message : String(error), sharedDir: key });
      }
    });
  }

  async function install(): Promise<CfcEnvSnapshot> {
    return enqueueOp('install', { status: 'installing', stage: '正在检查已有环境', sharedDir: key }, async signal => {
      try {
        const initial = await verify(signal);
        if (initial.ready) return update({ status: 'ready', sharedDir: key, source: initial.source, modelPath: initial.modelPath, pythonPath: initial.pythonPath, weightsDir: initial.weightsDir });

        update({ status: 'installing', stage: '正在探测 Python', sharedDir: key });
        const sysPy = await (options.probeSystemPython ? options.probeSystemPython() : detectSystemPython(exec, undefined, signal));
        let useUv = false;
        let uvPath: string | undefined;
        const getUv = async () => uvPath ??= await (options.ensureUv ? options.ensureUv(paths, signal) : defaultEnsureUv(paths, signal, exec));

        // Rebuild missing or broken venv cleanly so partial/ensurepip-less leftovers never wedge retries.
        let venvUsable = existsSync(paths.venvPython);
        if (venvUsable) {
          try { await exec(paths.venvPython, ['-c', 'import sys'], { signal, timeoutMs: 10_000 }); }
          catch (err) { if (signal.aborted) throw err; venvUsable = false; }
        }
        if (!venvUsable) {
          await rm(paths.venvDir, { recursive: true, force: true });
          if (sysPy) {
            await mkdir(paths.sharedDir, { recursive: true });
            try {
              await exec(sysPy, ['-m', 'venv', '--clear', paths.venvDir], { signal, timeoutMs: 120_000 });
              await exec(paths.venvPython, ['-c', 'import pip'], { signal, timeoutMs: 15_000 });
            } catch (err) {
              if (signal.aborted) throw err;
              // System Python may lack ensurepip (e.g. Debian/Ubuntu): fall back cleanly to standalone uv + Python 3.11.
              await rm(paths.venvDir, { recursive: true, force: true });
              useUv = true;
            }
          } else {
            useUv = true;
          }
          if (useUv) {
            update({ status: 'installing', stage: '正在准备独立 Python', sharedDir: key });
            const uv = await getUv();
            await mkdir(paths.pythonDir, { recursive: true });
            const uvEnv: NodeJS.ProcessEnv = {
              ...process.env,
              UV_PYTHON_INSTALL_DIR: paths.pythonDir,
              ...(process.env.UV_PYTHON_INSTALL_MIRROR ? { UV_PYTHON_INSTALL_MIRROR: process.env.UV_PYTHON_INSTALL_MIRROR } : {}),
            };
            await exec(uv, ['python', 'install', '3.11'], { signal, timeoutMs: 300_000, env: uvEnv });
            await exec(uv, ['venv', '--clear', paths.venvDir, '--python', '3.11'], { signal, timeoutMs: 120_000, env: uvEnv });
          }
        } else if (!existsSync(paths.uvBin)) {
          try { await exec(paths.venvPython, ['-c', 'import pip'], { signal, timeoutMs: 15_000 }); }
          catch (err) { if (signal.aborted) throw err; useUv = true; }
        }

        update({ status: 'installing', stage: '正在安装推理依赖（torch / transformers）', sharedDir: key });
        const pip = async (args: string[]) => {
          if (useUv || existsSync(paths.uvBin)) {
            const uv = options.ensureUv ? await getUv() : existsSync(paths.uvBin) ? paths.uvBin : await getUv();
            await exec(uv, ['pip', 'install', '--python', paths.venvPython, ...args], { signal, timeoutMs: 900_000 });
          } else {
            await exec(paths.venvPython, ['-m', 'pip', 'install', ...args], { signal, timeoutMs: 900_000 });
          }
        };
        await pipInstallWithMirrors(idx => pip(['torch==2.7.1', '--index-url', idx]), torchIndexes(), signal);
        await pipInstallWithMirrors(idx => pip(['transformers==4.57.6', '--index-url', idx]), pypiIndexes(), signal);

        update({ status: 'installing', stage: '正在下载向量模型', downloadedBytes: 0, sharedDir: key });
        const downloader = options.downloadModel ?? (opts => downloadQwenEmbeddingModel(opts));
        await downloader({
          modelDir: paths.modelDir, tmpDir: paths.modelTmpDir, signal,
          onProgress: p => update({ status: 'installing', stage: `正在下载向量模型（${p.file}）`, downloadedBytes: p.downloadedBytes, totalBytes: p.totalBytes, sharedDir: key }),
        });

        update({ status: 'installing', stage: '正在下载 VA-CfC 权重', downloadedBytes: 0, sharedDir: key });
        const weightsDownloader = options.downloadWeights ?? (opts => downloadCfcWeights(opts));
        await weightsDownloader({
          weightsDir: paths.weightsDir, signal,
          onProgress: p => update({ status: 'installing', stage: `正在下载 VA-CfC 权重（${p.file}）`, downloadedBytes: p.downloadedBytes, totalBytes: p.totalBytes, sharedDir: key }),
        });

        update({ status: 'installing', stage: '正在离线自检', sharedDir: key });
        const finalCheck = await verify(signal);
        if (!finalCheck.ready) throw new Error(finalCheck.reason || '离线自检未通过');
        return update({ status: 'ready', sharedDir: key, source: finalCheck.source, modelPath: finalCheck.modelPath, pythonPath: finalCheck.pythonPath, weightsDir: finalCheck.weightsDir });
      } catch (error) {
        if (disposed) return state;
        const message = signal.aborted ? '安装已取消' : error instanceof Error ? error.message : String(error);
        return update({ status: 'failed', error: message, sharedDir: key });
      }
    });
  }

  async function uninstall(): Promise<CfcEnvSnapshot> {
    return enqueueOp('uninstall', { status: 'uninstalling', stage: '正在停止服务并清理本地环境', sharedDir: key }, async signal => {
      // Close shared workers so all worlds stop CfC clocks and release file handles.
      closeAllSharedQwenEmbeddings();
      try {
        if (existsSync(key)) {
          await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
          await rm(key, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
        if (disposed || signal.aborted) return state;
        if (configuredMap.size > 0) {
          const res = await verify(signal);
          if (disposed || signal.aborted) return state;
          if (res.ready) {
            return update({ status: 'ready', sharedDir: key, source: res.source, modelPath: res.modelPath, pythonPath: res.pythonPath, weightsDir: res.weightsDir });
          }
        }
        return update({ status: 'missing', sharedDir: key });
      } catch (error) {
        if (disposed) return state;
        return update({ status: 'failed', error: `卸载失败：${error instanceof Error ? error.message : String(error)}`, sharedDir: key });
      }
    });
  }

  const instance: CfcInstaller = {
    snapshot: () => state,
    configure,
    recheck,
    install,
    uninstall,
    cancel: () => { if (inflightKind === 'install') controller?.abort(new Error('安装已取消')); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { disposed = true; controller?.abort(new Error('插件已卸载')); options.registry?.delete(key); },
  };
  options.registry?.set(key, instance);
  return instance;
}
