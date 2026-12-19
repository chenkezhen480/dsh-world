import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { closeSharedQwenEmbeddingsUnder } from '../../cfc/embedding.ts';
import { detectSystemPython, probeCfcEnvironment, probeCfcWeights, runCommand, sharedCfcPaths, type ConfiguredCfcPaths, type ExecProbe } from './env.ts';
import { downloadCfcWeights, downloadQwenEmbeddingModel, downloadToFile, VA_CFC_ENGINE_WEIGHTS_MANIFEST } from './modelDownload.ts';

export type CfcInstallerMode = 'full' | 'weights-only';

export interface CfcEnvSnapshot {
  status: 'missing' | 'checking' | 'installing' | 'uninstalling' | 'ready' | 'failed';
  mode?: CfcInstallerMode;
  weightsReady?: boolean;
  fullReady?: boolean;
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

export interface CfcUninstallOptions {
  ownerId?: string;
  scope?: CfcInstallerMode;
}

export interface CfcInstaller {
  snapshot(): CfcEnvSnapshot;
  configure?(ownerId: string, cfg?: ConfiguredCfcPaths): void;
  setMode?(ownerId: string, mode?: CfcInstallerMode, weightsDir?: string): void;
  recheck(requestedMode?: CfcInstallerMode): Promise<CfcEnvSnapshot>;
  install(requestedMode?: CfcInstallerMode): Promise<CfcEnvSnapshot>;
  uninstall(options?: CfcUninstallOptions): Promise<CfcEnvSnapshot>;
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
  mode?: CfcInstallerMode;
  weightsDir?: string;
  worldId?: string;
  registry?: Map<string, CfcInstaller>;
  exec?: ExecProbe;
  probeSystemPython?: () => Promise<string | undefined>;
  ensureUv?: (paths: ReturnType<typeof sharedCfcPaths>, signal: AbortSignal) => Promise<string>;
  downloadModel?: (opts: { modelDir: string; tmpDir: string; signal: AbortSignal; onProgress(p: { downloadedBytes: number; totalBytes: number; file: string }): void }) => Promise<void>;
  downloadWeights?: (opts: { weightsDir: string; manifest?: typeof VA_CFC_ENGINE_WEIGHTS_MANIFEST; signal: AbortSignal; onProgress(p: { downloadedBytes: number; totalBytes: number; file: string }): void }) => Promise<void>;
  verifyReady?: (signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof probeCfcEnvironment>>>;
  verifyWeights?: (signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof probeCfcWeights>>>;
  removeDir?: (target: string) => Promise<void>;
}): CfcInstaller {
  const key = resolve(options.sharedDir);
  const existing = options.registry?.get(key);
  if (existing) {
    if (options.worldId && options.configured?.modelPath) existing.configure?.(options.worldId, options.configured);
    if (options.worldId) existing.setMode?.(options.worldId, options.mode ?? 'full', options.weightsDir);
    return existing;
  }

  const paths = sharedCfcPaths(key);
  const exec = options.exec ?? runCommand;
  const removeDir = options.removeDir ?? (target => rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const listeners = new Set<() => void>();
  const configuredMap = new Map<string, ConfiguredCfcPaths>();
  const modeMap = new Map<string, { mode: CfcInstallerMode; weightsDir?: string }>();
  if (options.configured?.modelPath?.trim()) {
    configuredMap.set(options.worldId ?? '__default__', options.configured);
  }
  if (options.worldId) {
    modeMap.set(options.worldId, { mode: options.mode ?? 'full', weightsDir: options.weightsDir });
  } else if (options.mode) {
    modeMap.set('__default__', { mode: options.mode, weightsDir: options.weightsDir });
  }
  const effectiveMode = (): CfcInstallerMode => {
    if (!modeMap.size) return options.mode ?? 'full';
    for (const entry of modeMap.values()) {
      if (entry.mode === 'full') return 'full';
    }
    return 'weights-only';
  };
  const effectiveWeightsDir = (): string | undefined => {
    for (const entry of modeMap.values()) {
      if (entry.weightsDir?.trim()) return entry.weightsDir.trim();
    }
    return options.weightsDir?.trim() || undefined;
  };
  const otherOwnersOf = (ownerId?: string): string[] => {
    if (!ownerId) return [];
    return [...modeMap.keys()].filter(id => id !== ownerId);
  };

  /** Verified capability state kept separate from transient operation progress so progress events never clobber sibling worlds. */
  const caps: {
    weightsReady: boolean;
    fullReady: boolean;
    weightsDir?: string;
    modelPath?: string;
    pythonPath?: string;
    source?: 'shared' | 'configured';
  } = { weightsReady: false, fullReady: false };

  const buildSnapshot = (patch: {
    status: CfcEnvSnapshot['status'];
    mode?: CfcInstallerMode;
    stage?: string;
    downloadedBytes?: number;
    totalBytes?: number;
    error?: string;
  }): CfcEnvSnapshot => ({
    status: patch.status,
    mode: patch.mode ?? effectiveMode(),
    weightsReady: caps.weightsReady,
    fullReady: caps.fullReady,
    ...(caps.source ? { source: caps.source } : {}),
    ...(caps.modelPath ? { modelPath: caps.modelPath } : {}),
    ...(caps.pythonPath ? { pythonPath: caps.pythonPath } : {}),
    ...(caps.weightsDir ? { weightsDir: caps.weightsDir } : {}),
    ...(patch.stage !== undefined ? { stage: patch.stage } : {}),
    ...(patch.downloadedBytes !== undefined ? { downloadedBytes: patch.downloadedBytes } : {}),
    ...(patch.totalBytes !== undefined ? { totalBytes: patch.totalBytes } : {}),
    ...(patch.error !== undefined ? { error: patch.error } : {}),
    sharedDir: key,
  });

  const isSatisfied = (mode: CfcInstallerMode): boolean =>
    mode === 'weights-only' ? caps.weightsReady === true : caps.fullReady === true;

  type OpKind = 'recheck' | 'install' | 'uninstall';
  let state: CfcEnvSnapshot = buildSnapshot({ status: 'missing' });
  /** Tail queued/running op with indivisible (kind, mode, promise) binding so interleaved calls never receive another mode's promise. */
  let inflightTail: { kind: OpKind; mode: CfcInstallerMode; promise: Promise<CfcEnvSnapshot> } | undefined;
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
  const verifyFull = (signal?: AbortSignal) => options.verifyReady
    ? options.verifyReady(signal)
    : probeCfcEnvironment({ sharedDir: key, configured: [...configuredMap.values()], weightsDir: effectiveWeightsDir(), runProbe: exec, signal });
  const verifyWeightsOnly = (signal?: AbortSignal) => options.verifyWeights
    ? options.verifyWeights(signal)
    : probeCfcWeights({ sharedDir: key, weightsDir: effectiveWeightsDir(), signal });

  function configure(ownerId: string, cfg?: ConfiguredCfcPaths): void {
    if (cfg?.modelPath?.trim()) configuredMap.set(ownerId, cfg);
    else configuredMap.delete(ownerId);
  }

  function setMode(ownerId: string, mode?: CfcInstallerMode, weightsDir?: string): void {
    if (mode) {
      modeMap.set(ownerId, { mode, weightsDir });
      // Abort a pending uninstall only BEFORE irreversible disk deletion has started; once deleting=true let rm finish and publish true post-delete state.
      if (pendingUninstall?.ownerId && pendingUninstall.ownerId !== ownerId && !pendingUninstall.deleting) {
        pendingUninstall.abortedByNewOwner = true;
        pendingUninstall.controller?.abort(new Error(`其他世界（${ownerId}）已接入此共享目录，已中止卸载`));
      }
    } else {
      modeMap.delete(ownerId);
    }
  }

  /** Serialize state-mutating operations so queued ops always read live capabilities and never overwrite sibling worlds. */
  function enqueueOp(
    kind: OpKind,
    requestedMode: CfcInstallerMode | undefined,
    buildInitial: (mode: CfcInstallerMode) => CfcEnvSnapshot,
    fn: (signal: AbortSignal, mode: CfcInstallerMode, abort: AbortController) => Promise<CfcEnvSnapshot>,
  ): Promise<CfcEnvSnapshot> {
    if (disposed) return Promise.resolve(state);
    const initialMode = requestedMode ?? effectiveMode();
    if (inflightTail && inflightTail.kind === kind && inflightTail.mode === initialMode) return inflightTail.promise;
    if (!inflightTail && kind === 'install' && isSatisfied(initialMode)) {
      const readySnap = buildSnapshot({ status: 'ready', mode: initialMode });
      return Promise.resolve(state.status === 'ready' && state.mode === initialMode ? state : update(readySnap));
    }
    if (kind === 'uninstall' && activeOp) activeOp.controller.abort(new Error('正在卸载'));
    const idle = !inflightTail;
    if (idle) {
      update(buildInitial(initialMode));
    }
    const nextRun = opQueue.catch(() => {}).then(async () => {
      let current: { kind: OpKind; controller: AbortController } | undefined;
      try {
        if (disposed) return state;
        const mode = requestedMode ?? effectiveMode();
        if (kind === 'install' && isSatisfied(mode)) {
          return update(buildSnapshot({ status: 'ready', mode }));
        }
        const abort = new AbortController();
        current = activeOp = { kind, controller: abort };
        if (!idle) update(buildInitial(mode));
        return await fn(abort.signal, mode, abort);
      } finally {
        if (current && activeOp === current) activeOp = undefined;
        if (inflightTail?.promise === nextRun) {
          inflightTail = undefined;
        }
      }
    });
    opQueue = nextRun;
    inflightTail = { kind, mode: initialMode, promise: nextRun };
    return nextRun;
  }

  async function recheck(requestedMode?: CfcInstallerMode): Promise<CfcEnvSnapshot> {
    if (disposed) return state;
    const mode = requestedMode ?? effectiveMode();
    if (inflightTail && inflightTail.kind === 'recheck' && inflightTail.mode === mode) return inflightTail.promise;
    return enqueueOp(
      'recheck',
      mode,
      m => buildSnapshot({ status: 'checking', mode: m, stage: m === 'weights-only' ? '正在检查情绪权重' : '正在检查环境' }),
      async (signal, activeMode) => {
        try {
          if (activeMode === 'weights-only') {
            const w = await verifyWeightsOnly(signal);
            if (disposed || signal.aborted) return state;
            if (w.ready) {
              caps.weightsReady = true;
              caps.weightsDir = w.weightsDir;
              if (!caps.fullReady) caps.source = w.source;
              return update(buildSnapshot({ status: 'ready', mode: 'weights-only' }));
            }
            caps.weightsReady = false;
            caps.fullReady = false;
            caps.weightsDir = undefined;
            caps.modelPath = undefined;
            caps.pythonPath = undefined;
            caps.source = undefined;
            return update(buildSnapshot({
              status: w.reason ? 'failed' : 'missing',
              mode: 'weights-only',
              ...(w.reason ? { error: w.reason } : {}),
            }));
          }
          const res = await verifyFull(signal);
          if (disposed || signal.aborted) return state;
          if (res.ready) {
            caps.weightsReady = true;
            caps.fullReady = true;
            caps.weightsDir = res.weightsDir;
            caps.modelPath = res.modelPath;
            caps.pythonPath = res.pythonPath;
            caps.source = res.source;
            return update(buildSnapshot({ status: 'ready', mode: 'full' }));
          }
          const w = await verifyWeightsOnly(signal).catch(() => ({ ready: false as const }));
          if (disposed || signal.aborted) return state;
          caps.fullReady = false;
          caps.modelPath = undefined;
          caps.pythonPath = undefined;
          caps.weightsReady = w.ready;
          caps.weightsDir = w.ready ? w.weightsDir : undefined;
          caps.source = w.ready ? w.source : undefined;
          return update(buildSnapshot({
            status: res.reason ? 'failed' : 'missing',
            mode: 'full',
            ...(res.reason ? { error: res.reason } : {}),
          }));
        } catch (error) {
          if (disposed || signal.aborted) return state;
          if (activeMode === 'full') {
            caps.fullReady = false;
            caps.modelPath = undefined;
            caps.pythonPath = undefined;
          }
          return update(buildSnapshot({
            status: 'failed',
            mode: activeMode,
            error: error instanceof Error ? error.message : String(error),
          }));
        }
      },
    );
  }

  async function install(requestedMode?: CfcInstallerMode): Promise<CfcEnvSnapshot> {
    const mode = requestedMode ?? effectiveMode();
    return enqueueOp(
      'install',
      mode,
      m => buildSnapshot({ status: 'installing', mode: m, stage: m === 'weights-only' ? '正在检查情绪权重' : '正在检查已有环境' }),
      async (signal, activeMode) => {
        try {
          if (activeMode === 'weights-only') {
            const initial = await verifyWeightsOnly(signal);
            if (initial.ready) {
              caps.weightsReady = true;
              caps.weightsDir = initial.weightsDir;
              if (!caps.fullReady) caps.source = initial.source;
              return update(buildSnapshot({ status: 'ready', mode: 'weights-only' }));
            }
            update(buildSnapshot({ status: 'installing', mode: 'weights-only', stage: '正在下载 VA-CfC 动力学权重（约 513 KB，无需 Python）', downloadedBytes: 0 }));
            const weightsDownloader = options.downloadWeights ?? (opts => downloadCfcWeights(opts));
            await weightsDownloader({
              weightsDir: paths.weightsDir,
              manifest: VA_CFC_ENGINE_WEIGHTS_MANIFEST,
              signal,
              onProgress: p => update(buildSnapshot({
                status: 'installing',
                mode: 'weights-only',
                stage: `正在下载 VA-CfC 权重（${p.file}）`,
                downloadedBytes: p.downloadedBytes,
                totalBytes: p.totalBytes,
              })),
            });
            const finalW = await verifyWeightsOnly(signal);
            if (!finalW.ready) throw new Error(finalW.reason || 'VA-CfC 权重校验未通过');
            caps.weightsReady = true;
            caps.weightsDir = finalW.weightsDir;
            if (!caps.fullReady) caps.source = finalW.source;
            return update(buildSnapshot({ status: 'ready', mode: 'weights-only' }));
          }

          const initial = await verifyFull(signal);
          if (initial.ready) {
            caps.weightsReady = true;
            caps.fullReady = true;
            caps.weightsDir = initial.weightsDir;
            caps.modelPath = initial.modelPath;
            caps.pythonPath = initial.pythonPath;
            caps.source = initial.source;
            return update(buildSnapshot({ status: 'ready', mode: 'full' }));
          }

          update(buildSnapshot({ status: 'installing', mode: 'full', stage: '正在探测 Python' }));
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
              update(buildSnapshot({ status: 'installing', mode: 'full', stage: '正在准备独立 Python' }));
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

          update(buildSnapshot({ status: 'installing', mode: 'full', stage: '正在安装推理依赖（torch / transformers）' }));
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

          update(buildSnapshot({ status: 'installing', mode: 'full', stage: '正在下载向量模型', downloadedBytes: 0 }));
          const downloader = options.downloadModel ?? (opts => downloadQwenEmbeddingModel(opts));
          await downloader({
            modelDir: paths.modelDir, tmpDir: paths.modelTmpDir, signal,
            onProgress: p => update(buildSnapshot({
              status: 'installing',
              mode: 'full',
              stage: `正在下载向量模型（${p.file}）`,
              downloadedBytes: p.downloadedBytes,
              totalBytes: p.totalBytes,
            })),
          });

          update(buildSnapshot({ status: 'installing', mode: 'full', stage: '正在下载 VA-CfC 权重', downloadedBytes: 0 }));
          const weightsDownloader = options.downloadWeights ?? (opts => downloadCfcWeights(opts));
          await weightsDownloader({
            weightsDir: paths.weightsDir, signal,
            onProgress: p => update(buildSnapshot({
              status: 'installing',
              mode: 'full',
              stage: `正在下载 VA-CfC 权重（${p.file}）`,
              downloadedBytes: p.downloadedBytes,
              totalBytes: p.totalBytes,
            })),
          });

          update(buildSnapshot({ status: 'installing', mode: 'full', stage: '正在离线自检' }));
          const finalCheck = await verifyFull(signal);
          if (!finalCheck.ready) throw new Error(finalCheck.reason || '离线自检未通过');
          caps.weightsReady = true;
          caps.fullReady = true;
          caps.weightsDir = finalCheck.weightsDir;
          caps.modelPath = finalCheck.modelPath;
          caps.pythonPath = finalCheck.pythonPath;
          caps.source = finalCheck.source;
          return update(buildSnapshot({ status: 'ready', mode: 'full' }));
        } catch (error) {
          if (disposed) return state;
          const message = signal.aborted ? '安装已取消' : error instanceof Error ? error.message : String(error);
          if (activeMode === 'full') {
            caps.fullReady = false;
            caps.modelPath = undefined;
            caps.pythonPath = undefined;
          } else if (caps.weightsReady !== true) {
            caps.weightsReady = false;
          }
          return update(buildSnapshot({ status: 'failed', mode: activeMode, error: message }));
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
    const scope = uninstallOpts?.scope ?? effectiveMode();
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

    const waitAbortable = (ms: number, signal: AbortSignal) => new Promise<void>(resolveWait => {
      if (signal.aborted) { resolveWait(); return; }
      const onAbort = () => { clearTimeout(timer); resolveWait(); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolveWait(); }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });

    return enqueueOp(
      'uninstall',
      scope,
      m => buildSnapshot({ status: 'uninstalling', mode: m, stage: m === 'weights-only' ? '正在停止服务并清理共享权重' : '正在停止服务并清理本地环境' }),
      async (signal, activeScope, abort) => {
        uninstallToken.controller = abort;
        try {
          const conflictBefore = checkExclusive();
          if (conflictBefore) {
            return update(buildSnapshot({ status: 'failed', mode: activeScope, error: `卸载失败：${conflictBefore}` }));
          }
          if (activeScope === 'weights-only' && ownerId) {
            if (existsSync(paths.weightsDir)) {
              const conflictBeforeRm = checkExclusive();
              if (conflictBeforeRm || signal.aborted) {
                return update(buildSnapshot({ status: 'failed', mode: activeScope, error: `卸载失败：${conflictBeforeRm ?? '卸载已取消'}` }));
              }
              uninstallToken.deleting = true;
              await removeDir(paths.weightsDir);
            }
            caps.weightsReady = false;
            caps.fullReady = false;
            caps.weightsDir = undefined;
            caps.modelPath = undefined;
            caps.pythonPath = undefined;
            caps.source = undefined;
            if (disposed) return state;
            const w = await verifyWeightsOnly(signal);
            if (disposed) return state;
            if (w.ready) {
              caps.weightsReady = true;
              caps.weightsDir = w.weightsDir;
              caps.source = w.source;
              return update(buildSnapshot({ status: 'ready', mode: 'weights-only' }));
            }
            return update(buildSnapshot({ status: 'missing', mode: 'weights-only' }));
          }
          // Close only shared embedding workers backed by this sharedDir (never unrelated sharedDirs).
          closeSharedQwenEmbeddingsUnder(key);
          if (existsSync(key)) {
            await waitAbortable(100, signal);
            const conflictAfterWait = checkExclusive();
            if (conflictAfterWait || signal.aborted) {
              return update(buildSnapshot({ status: 'failed', mode: activeScope, error: `卸载失败：${conflictAfterWait ?? '卸载已取消'}` }));
            }
            uninstallToken.deleting = true;
            await removeDir(key);
          }
          caps.weightsReady = false;
          caps.fullReady = false;
          caps.weightsDir = undefined;
          caps.modelPath = undefined;
          caps.pythonPath = undefined;
          caps.source = undefined;
          if (disposed) return state;
          if (effectiveMode() === 'weights-only') {
            const w = await verifyWeightsOnly(signal);
            if (disposed) return state;
            if (w.ready) {
              caps.weightsReady = true;
              caps.weightsDir = w.weightsDir;
              caps.source = w.source;
              return update(buildSnapshot({ status: 'ready', mode: 'weights-only' }));
            }
            return update(buildSnapshot({ status: 'missing', mode: 'weights-only' }));
          }
          if (configuredMap.size > 0) {
            const res = await verifyFull(signal);
            if (disposed) return state;
            if (res.ready) {
              caps.weightsReady = true;
              caps.fullReady = true;
              caps.weightsDir = res.weightsDir;
              caps.modelPath = res.modelPath;
              caps.pythonPath = res.pythonPath;
              caps.source = res.source;
              return update(buildSnapshot({ status: 'ready', mode: 'full' }));
            }
          }
          return update(buildSnapshot({ status: 'missing' }));
        } catch (error) {
          if (disposed) return state;
          return update(buildSnapshot({ status: 'failed', mode: activeScope, error: `卸载失败：${error instanceof Error ? error.message : String(error)}` }));
        } finally {
          if (pendingUninstall === uninstallToken) pendingUninstall = undefined;
        }
      },
    );
  }

  const instance: CfcInstaller = {
    snapshot: () => state,
    configure,
    setMode,
    recheck,
    install,
    uninstall,
    cancel: () => { if (activeOp?.kind === 'install') activeOp.controller.abort(new Error('安装已取消')); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { disposed = true; activeOp?.controller.abort(new Error('插件已卸载')); options.registry?.delete(key); },
  };
  options.registry?.set(key, instance);
  return instance;
}
