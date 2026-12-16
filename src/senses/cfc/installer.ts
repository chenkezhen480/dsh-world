import { createWriteStream, existsSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { quotePowerShell } from '../../powershell.ts';
import { detectSystemPython, probeCfcEnvironment, runCommand, sharedCfcPaths, type ExecProbe } from './env.ts';
import { downloadQwenEmbeddingModel } from './modelDownload.ts';

export interface CfcEnvSnapshot {
  status: 'missing' | 'checking' | 'installing' | 'ready' | 'failed';
  stage?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
  sharedDir: string;
  source?: 'shared' | 'configured';
  modelPath?: string;
  pythonPath?: string;
}

export interface CfcInstaller {
  snapshot(): CfcEnvSnapshot;
  recheck(): Promise<CfcEnvSnapshot>;
  install(): Promise<CfcEnvSnapshot>;
  cancel(): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

const TORCH_INDEXES = [
  'https://download.pytorch.org/whl/cpu',
  'https://mirrors.tuna.tsinghua.edu.cn/pytorch-wheels/cpu',
  'https://mirrors.aliyun.com/pytorch-wheels/cpu',
] as const;
const PYPI_INDEXES = [
  'https://pypi.org/simple',
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://mirrors.aliyun.com/pypi/simple',
] as const;
const UV_JSON_URLS = [
  'https://pypi.org/pypi/uv/json',
  'https://pypi.tuna.tsinghua.edu.cn/pypi/uv/json',
  'https://mirrors.aliyun.com/pypi/web/json/uv',
] as const;

function uvPlatformTag(): string {
  if (process.platform === 'win32') return process.arch === 'arm64' ? 'win_arm64' : 'win_amd64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macosx_11_0_arm64' : 'macosx_10_12_x86_64';
  return process.arch === 'arm64' ? 'manylinux_2_17_aarch64' : 'manylinux_2_17_x86_64';
}

function findExecutable(dir: string, exeName: string): string | undefined {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findExecutable(full, exeName);
      if (nested) return nested;
    } else if (entry.name === exeName) {
      return full;
    }
  }
}

async function defaultEnsureUv(
  paths: ReturnType<typeof sharedCfcPaths>, signal: AbortSignal, exec: ExecProbe, fetcher: typeof fetch = fetch,
): Promise<string> {
  if (existsSync(paths.uvBin)) return paths.uvBin;
  await mkdir(paths.binDir, { recursive: true });
  const tag = uvPlatformTag();
  let lastError: unknown;
  for (const metaUrl of UV_JSON_URLS) {
    signal.throwIfAborted();
    try {
      const metaRes = await fetcher(metaUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
      if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status}`);
      const meta = await metaRes.json() as { urls?: Array<{ packagetype?: string; filename?: string; url?: string }> };
      const wheel = meta.urls?.find(u => u.packagetype === 'bdist_wheel' && u.filename?.includes(tag) && u.url);
      if (!wheel?.url) throw new Error(`未找到匹配架构 ${tag} 的 uv 包`);
      const wheelFile = join(paths.binDir, 'uv.whl');
      const binRes = await fetcher(wheel.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
      if (!binRes.ok || !binRes.body) throw new Error(`HTTP ${binRes.status}`);
      const out = createWriteStream(wheelFile);
      const reader = binRes.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          signal.throwIfAborted();
          if (!out.write(value)) await new Promise<void>((r, j) => { out.once('drain', r); out.once('error', j); });
        }
        await new Promise<void>((r, j) => { out.once('error', j); out.end(() => r()); });
      } finally {
        out.destroy();
      }
      const extractDir = join(paths.binDir, 'uv-extract');
      await rm(extractDir, { recursive: true, force: true });
      await mkdir(extractDir, { recursive: true });
      if (process.platform === 'win32') {
        await exec('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath ${quotePowerShell(wheelFile)} -DestinationPath ${quotePowerShell(extractDir)} -Force`], { signal, timeoutMs: 30_000 });
      } else {
        await exec('unzip', ['-o', wheelFile, '-d', extractDir], { signal, timeoutMs: 30_000 });
      }
      const found = findExecutable(extractDir, process.platform === 'win32' ? 'uv.exe' : 'uv');
      if (!found) throw new Error('解压 uv 失败，未找到可执行文件');
      await rename(found, paths.uvBin);
      await rm(wheelFile, { force: true });
      await rm(extractDir, { recursive: true, force: true });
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
  configured?: { modelPath?: string; pythonPath?: string };
  registry?: Map<string, CfcInstaller>;
  exec?: ExecProbe;
  probeSystemPython?: () => Promise<string | undefined>;
  ensureUv?: (paths: ReturnType<typeof sharedCfcPaths>, signal: AbortSignal) => Promise<string>;
  downloadModel?: (opts: { modelDir: string; tmpDir: string; signal: AbortSignal; onProgress(p: { downloadedBytes: number; totalBytes: number; file: string }): void }) => Promise<void>;
  verifyReady?: (signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof probeCfcEnvironment>>>;
}): CfcInstaller {
  const key = resolve(options.sharedDir);
  const existing = options.registry?.get(key);
  if (existing) return existing;

  const paths = sharedCfcPaths(key);
  const exec = options.exec ?? runCommand;
  const listeners = new Set<() => void>();
  let state: CfcEnvSnapshot = { status: 'missing', sharedDir: key };
  let inflight: Promise<CfcEnvSnapshot> | undefined;
  let controller: AbortController | undefined;
  let disposed = false;

  const emit = () => { for (const listener of listeners) listener(); };
  const update = (next: CfcEnvSnapshot) => { state = next; emit(); return state; };
  const verify = (signal?: AbortSignal) => options.verifyReady
    ? options.verifyReady(signal)
    : probeCfcEnvironment({ sharedDir: key, configured: options.configured, runProbe: exec, signal });

  async function recheck(): Promise<CfcEnvSnapshot> {
    if (inflight) return inflight;
    update({ status: 'checking', stage: '正在检查环境', sharedDir: key });
    const run = (async () => {
      try {
        const res = await verify();
        return res.ready
          ? update({ status: 'ready', sharedDir: key, source: res.source, modelPath: res.modelPath, pythonPath: res.pythonPath })
          : update({ status: res.reason ? 'failed' : 'missing', ...(res.reason ? { error: res.reason } : {}), sharedDir: key });
      } catch (error) {
        return update({ status: 'failed', error: error instanceof Error ? error.message : String(error), sharedDir: key });
      } finally { inflight = undefined; }
    })();
    return inflight = run;
  }

  async function install(): Promise<CfcEnvSnapshot> {
    if (inflight) return inflight;
    if (disposed) return state;
    const abort = controller = new AbortController();
    const signal = abort.signal;
    const run = (async () => {
      try {
        update({ status: 'installing', stage: '正在检查已有环境', sharedDir: key });
        const initial = await verify(signal);
        if (initial.ready) return update({ status: 'ready', sharedDir: key, source: initial.source, modelPath: initial.modelPath, pythonPath: initial.pythonPath });

        update({ status: 'installing', stage: '正在探测 Python', sharedDir: key });
        const sysPy = await (options.probeSystemPython ? options.probeSystemPython() : detectSystemPython(exec, undefined, signal));
        let useUv = false;
        let uvPath: string | undefined;
        if (sysPy && !existsSync(paths.venvPython)) {
          await mkdir(paths.sharedDir, { recursive: true });
          await exec(sysPy, ['-m', 'venv', paths.venvDir], { signal, timeoutMs: 120_000 });
        } else if (!existsSync(paths.venvPython)) {
          useUv = true;
          update({ status: 'installing', stage: '正在准备独立 Python', sharedDir: key });
          uvPath = await (options.ensureUv ? options.ensureUv(paths, signal) : defaultEnsureUv(paths, signal, exec));
          await mkdir(paths.pythonDir, { recursive: true });
          await exec(uvPath, ['python', 'install', '3.11'], { signal, timeoutMs: 300_000, env: { ...process.env, UV_PYTHON_INSTALL_DIR: paths.pythonDir } });
          await exec(uvPath, ['venv', paths.venvDir, '--python', '3.11'], { signal, timeoutMs: 120_000, env: { ...process.env, UV_PYTHON_INSTALL_DIR: paths.pythonDir } });
        }

        update({ status: 'installing', stage: '正在安装推理依赖（torch / transformers）', sharedDir: key });
        const pip = async (args: string[]) => {
          if (useUv || existsSync(paths.uvBin)) {
            uvPath ??= options.ensureUv ? await options.ensureUv(paths, signal) : paths.uvBin;
            await exec(uvPath, ['pip', 'install', '--python', paths.venvPython, ...args], { signal, timeoutMs: 900_000 });
          } else {
            await exec(paths.venvPython, ['-m', 'pip', 'install', ...args], { signal, timeoutMs: 900_000 });
          }
        };
        await pipInstallWithMirrors(idx => pip(['torch==2.7.1', '--index-url', idx]), TORCH_INDEXES, signal);
        await pipInstallWithMirrors(idx => pip(['transformers==4.57.6', '--index-url', idx]), PYPI_INDEXES, signal);

        update({ status: 'installing', stage: '正在下载向量模型', downloadedBytes: 0, sharedDir: key });
        const downloader = options.downloadModel ?? (opts => downloadQwenEmbeddingModel(opts));
        await downloader({
          modelDir: paths.modelDir, tmpDir: paths.modelTmpDir, signal,
          onProgress: p => update({ status: 'installing', stage: `正在下载向量模型（${p.file}）`, downloadedBytes: p.downloadedBytes, totalBytes: p.totalBytes, sharedDir: key }),
        });

        update({ status: 'installing', stage: '正在离线自检', sharedDir: key });
        const finalCheck = await verify(signal);
        if (!finalCheck.ready) throw new Error(finalCheck.reason || '离线自检未通过');
        return update({ status: 'ready', sharedDir: key, source: finalCheck.source, modelPath: finalCheck.modelPath, pythonPath: finalCheck.pythonPath });
      } catch (error) {
        const message = signal.aborted ? '安装已取消' : error instanceof Error ? error.message : String(error);
        return update({ status: 'failed', error: message, sharedDir: key });
      } finally {
        if (controller === abort) controller = undefined;
        inflight = undefined;
      }
    })();
    return inflight = run;
  }

  const instance: CfcInstaller = {
    snapshot: () => state,
    recheck,
    install,
    cancel: () => { controller?.abort(new Error('安装已取消')); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { disposed = true; controller?.abort(new Error('插件已卸载')); options.registry?.delete(key); },
  };
  options.registry?.set(key, instance);
  return instance;
}
