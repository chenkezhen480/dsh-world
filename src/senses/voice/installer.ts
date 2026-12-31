import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { defaultEnsureUv } from 'dsh-world-core/internal/senses/cfc/installer';
import { sharedCfcPaths } from 'dsh-world-core/internal/senses/cfc/env';
import { downloadToFile } from 'dsh-world-core/internal/senses/cfc/modelDownload';
import { resolveVoiceModel, VOICE_DENOISE_ASSET, VOICE_SPEAKER_ASSET, VOICE_VAD_ASSET, type VoiceAsset } from './manifest.ts';

const execFileAsync = promisify(execFile);

export type VoiceEnvStatus = 'missing' | 'checking' | 'installing' | 'ready' | 'failed';

export interface VoiceEnvSnapshot {
  status: VoiceEnvStatus;
  modelId: string;
  modelsReady: boolean;
  vadReady?: boolean;
  denoiseReady?: boolean;
  speakerReady?: boolean;
  pythonReady: boolean;
  stage?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
  sharedDir: string;
}

export interface VoicePaths {
  sharedDir: string;
  modelsDir: string;
  archivesDir: string;
  binDir: string;
  venvDir: string;
  venvPython: string;
  uvBin: string;
  vadFile: string;
  denoiseFile: string;
  speakerFile: string;
  modelDir(modelId: string): string;
}

export function defaultVoiceSharedDir(): string {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return join(dshHome, 'dsh-world', 'voice');
}

export function voicePaths(sharedDir = defaultVoiceSharedDir()): VoicePaths {
  const cfcLike = sharedCfcPaths(sharedDir);
  const modelsDir = join(sharedDir, 'models');
  return {
    sharedDir,
    modelsDir,
    archivesDir: join(sharedDir, 'archives'),
    binDir: cfcLike.binDir,
    venvDir: cfcLike.venvDir,
    venvPython: cfcLike.venvPython,
    uvBin: cfcLike.uvBin,
    vadFile: join(modelsDir, VOICE_VAD_ASSET.filename),
    denoiseFile: join(modelsDir, VOICE_DENOISE_ASSET.filename),
    speakerFile: join(modelsDir, VOICE_SPEAKER_ASSET.filename),
    modelDir: (modelId: string) => join(modelsDir, resolveVoiceModel(modelId).archive.extractDir!),
  };
}

export function findTransducerFiles(dir: string): { encoder: string; decoder: string; joiner: string; tokens: string } | undefined {
  if (!existsSync(dir)) return undefined;
  let names: string[];
  try { names = readdirSync(dir); } catch { return undefined; }
  const pick = (re: RegExp) => names.find(name => re.test(name));
  const encoder = pick(/^encoder.*\.onnx$/i);
  const decoder = pick(/^decoder.*\.onnx$/i);
  const joiner = pick(/^joiner.*\.onnx$/i);
  const tokens = pick(/^tokens\.txt$/i);
  if (!encoder || !decoder || !joiner || !tokens) return undefined;
  return {
    encoder: join(dir, encoder),
    decoder: join(dir, decoder),
    joiner: join(dir, joiner),
    tokens: join(dir, tokens),
  };
}

async function fileValidSize(file: string, expectedSize: number): Promise<boolean> {
  try {
    const info = await stat(file);
    return info.isFile() && info.size === expectedSize;
  } catch {
    return false;
  }
}

export interface VoiceInstallerDeps {
  sharedDir?: string;
  fetcher?: typeof fetch;
  onChange?(): void;
}

/**
 * Switch-triggered installer for local 0-VRAM Sherpa-ONNX streaming ASR.
 * Keeps models and Python venv isolated under `~/.dsh/dsh-world/voice/`, reusing
 * the existing `downloadToFile` and `defaultEnsureUv` helpers from `dsh-world-core`.
 */
export function createVoiceInstaller(deps: VoiceInstallerDeps = {}) {
  const paths = voicePaths(deps.sharedDir);
  let activeModelId = resolveVoiceModel().id;
  let current: VoiceEnvSnapshot = {
    status: 'missing',
    modelId: activeModelId,
    modelsReady: false,
    pythonReady: false,
    sharedDir: paths.sharedDir,
  };
  let running: Promise<VoiceEnvSnapshot> | undefined;
  let abortCtrl: AbortController | undefined;

  function setState(patch: Partial<VoiceEnvSnapshot>): VoiceEnvSnapshot {
    const next: VoiceEnvSnapshot = { ...current, ...patch };
    if (patch.stage === undefined && 'stage' in patch) delete next.stage;
    if (patch.error === undefined && 'error' in patch) delete next.error;
    current = next;
    deps.onChange?.();
    return { ...current };
  }

  async function probe(modelId = activeModelId, options?: { denoise?: boolean; voiceprint?: boolean }): Promise<VoiceEnvSnapshot> {
    if (running) return { ...current };
    activeModelId = resolveVoiceModel(modelId).id;
    const modelFiles = findTransducerFiles(paths.modelDir(activeModelId));
    const vadReady = await fileValidSize(paths.vadFile, VOICE_VAD_ASSET.size);
    const denoiseReady = await fileValidSize(paths.denoiseFile, VOICE_DENOISE_ASSET.size);
    const speakerReady = await fileValidSize(paths.speakerFile, VOICE_SPEAKER_ASSET.size);
    // Only the transducer files loaded by voice_worker.py gate readiness; auxiliary models are tracked separately.
    const modelsReady = Boolean(modelFiles);
    let pythonReady = false;
    if (existsSync(paths.venvPython)) {
      try {
        await execFileAsync(paths.venvPython, ['-c', 'import sherpa_onnx, numpy, sounddevice'], { timeout: 10_000, windowsHide: true });
        pythonReady = true;
      } catch {
        pythonReady = false;
      }
    }
    if (running) return { ...current };
    const ready = modelsReady && pythonReady;
    return setState({
      status: ready ? 'ready' : 'missing',
      modelId: activeModelId,
      modelsReady,
      vadReady,
      denoiseReady,
      speakerReady,
      pythonReady,
      stage: undefined,
      error: undefined,
    });
  }

  async function downloadAssets(modelId: string, opts: { denoise?: boolean; voiceprint?: boolean }, signal: AbortSignal): Promise<void> {
    const model = resolveVoiceModel(modelId);
    const singles: Array<{ asset: VoiceAsset; dest: string }> = [
      { asset: VOICE_VAD_ASSET, dest: paths.vadFile },
      ...(opts.denoise === false ? [] : [{ asset: VOICE_DENOISE_ASSET, dest: paths.denoiseFile }]),
      ...(opts.voiceprint === true ? [{ asset: VOICE_SPEAKER_ASSET, dest: paths.speakerFile }] : []),
    ];
    const needArchive = !findTransducerFiles(paths.modelDir(model.id));
    const pendingSingles: Array<{ asset: VoiceAsset; dest: string }> = [];
    for (const item of singles) {
      if (!(await fileValidSize(item.dest, item.asset.size))) pendingSingles.push(item);
    }
    const totalBytes = (needArchive ? model.archive.size : 0) + pendingSingles.reduce((sum, item) => sum + item.asset.size, 0);
    let finishedBytes = 0;

    await mkdir(paths.modelsDir, { recursive: true });
    await mkdir(paths.archivesDir, { recursive: true });

    for (const item of pendingSingles) {
      signal.throwIfAborted();
      setState({ stage: `正在下载 ${item.asset.label}`, downloadedBytes: finishedBytes, totalBytes });
      await downloadToFile({
        url: item.asset.url,
        dest: item.dest,
        label: item.asset.label,
        signal,
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
        expectedSize: item.asset.size,
        expectedSha256: item.asset.sha256,
        onBytes: bytes => setState({ downloadedBytes: finishedBytes + bytes, totalBytes }),
      });
      finishedBytes += item.asset.size;
    }

    if (needArchive) {
      signal.throwIfAborted();
      const archivePath = join(paths.archivesDir, model.archive.filename);
      setState({ stage: `正在下载 ${model.archive.label}`, downloadedBytes: finishedBytes, totalBytes });
      await downloadToFile({
        url: model.archive.url,
        dest: archivePath,
        label: model.archive.label,
        signal,
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
        expectedSize: model.archive.size,
        expectedSha256: model.archive.sha256,
        onBytes: bytes => setState({ downloadedBytes: finishedBytes + bytes, totalBytes }),
      });
      finishedBytes += model.archive.size;
      setState({ stage: `正在解压 ${model.archive.label}`, downloadedBytes: finishedBytes, totalBytes });
      try {
        await execFileAsync('tar', ['-xf', archivePath, '-C', paths.modelsDir], { timeout: 120_000, windowsHide: true, signal });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`解压 ${model.archive.filename} 失败：${msg}（若在精简 Linux 环境，请确认已安装 bzip2）`);
      }
      if (!findTransducerFiles(paths.modelDir(model.id))) {
        throw new Error(`解压 ${model.archive.filename} 后未找到完整的 encoder/decoder/joiner/tokens 文件`);
      }
      await rm(archivePath, { force: true }).catch(() => {});
    }
  }

  async function ensurePythonEnv(signal: AbortSignal): Promise<void> {
    const cfcLike = sharedCfcPaths(paths.sharedDir);
    const runProbe = async (bin: string, args: readonly string[], options?: { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv }): Promise<string> => {
      const res = await execFileAsync(bin, args, {
        timeout: options?.timeoutMs ?? 60_000,
        windowsHide: true,
        signal: options?.signal ?? signal,
        ...(options?.env ? { env: options.env } : {}),
      });
      return String(res.stdout);
    };
    const uv = await defaultEnsureUv(cfcLike, signal, runProbe, deps.fetcher);
    if (!existsSync(paths.venvPython)) {
      setState({ stage: '正在准备隔离 Python 环境（uv）' });
      await execFileAsync(uv, ['venv', '--python', '3.11', paths.venvDir], { timeout: 180_000, windowsHide: true, signal });
    }
    setState({ stage: '正在安装 sherpa-onnx / numpy / sounddevice（仅隔离环境）' });
    await execFileAsync(uv, ['pip', 'install', '--python', paths.venvPython, 'sherpa-onnx', 'numpy', 'sounddevice'], { timeout: 300_000, windowsHide: true, signal });
  }

  function install(modelId = activeModelId, opts: { denoise?: boolean; voiceprint?: boolean } = {}): Promise<VoiceEnvSnapshot> {
    if (running) return running;
    activeModelId = resolveVoiceModel(modelId).id;
    const ctrl = new AbortController();
    abortCtrl = ctrl;
    setState({ status: 'installing', modelId: activeModelId, stage: '正在检查本地语音环境', downloadedBytes: 0, totalBytes: 0, error: undefined });
    running = (async () => {
      try {
        await downloadAssets(activeModelId, opts, ctrl.signal);
        await ensurePythonEnv(ctrl.signal);
        if (abortCtrl === ctrl) running = undefined;
        return await probe(activeModelId, opts);
      } catch (error) {
        const message = ctrl.signal.aborted ? '已取消安装' : (error instanceof Error ? error.message : String(error));
        return setState({ status: 'failed', stage: undefined, error: message });
      } finally {
        if (abortCtrl === ctrl) abortCtrl = undefined;
        running = undefined;
      }
    })();
    return running;
  }

  return {
    paths,
    snapshot: (): VoiceEnvSnapshot => ({ ...current }),
    probe,
    install,
    cancel: () => { abortCtrl?.abort(new Error('用户取消了语音模型下载')); },
  };
}
