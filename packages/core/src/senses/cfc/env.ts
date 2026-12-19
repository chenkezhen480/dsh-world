import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfcWeightsDir } from '../../cfc/weights.ts';
import { fileSha256, QWEN_MODEL_SAFETENSORS_SHA256, VA_CFC_ENGINE_WEIGHTS_MANIFEST, VA_CFC_WEIGHTS_MANIFEST, type WeightManifestEntry } from './modelDownload.ts';

export type ExecProbe = (
  command: string, args: readonly string[], options?: { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv },
) => Promise<string>;

const REQUIRED_MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'model.safetensors'] as const;

export function sharedCfcDir(dshHome: string): string {
  return join(dshHome, 'worlds', '.senses', 'cfc');
}

export function sharedCfcPaths(sharedDir: string) {
  const win = process.platform === 'win32';
  const venvDir = join(sharedDir, 'venv');
  return {
    sharedDir,
    binDir: join(sharedDir, 'bin'),
    pythonDir: join(sharedDir, 'python'),
    venvDir,
    venvPython: win ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python'),
    uvBin: join(sharedDir, 'bin', win ? 'uv.exe' : 'uv'),
    modelDir: join(sharedDir, 'models', 'Qwen3-Embedding-0.6B'),
    modelTmpDir: join(sharedDir, 'models', 'Qwen3-Embedding-0.6B.tmp'),
    weightsDir: cfcWeightsDir(sharedDir),
  };
}

export function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => child.kill('SIGKILL'));
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    child.kill('SIGKILL');
  }
}

export const runCommand: ExecProbe = (command, args, options = {}) => {
  const signal = options.signal;
  signal?.throwIfAborted();
  return new Promise((resolveOut, rejectOut) => {
    const windows = process.platform === 'win32';
    const child = spawn(command, [...args], {
      windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
      env: options.env ?? process.env,
    });
    let out = '', err = '', done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) rejectOut(error);
      else resolveOut(out.trim());
    };
    const onAbort = () => { killProcessTree(child); finish(new Error('操作已取消')); };
    const timer = setTimeout(() => { killProcessTree(child); finish(new Error('命令执行超时')); }, options.timeoutMs ?? 60_000);
    child.stdout.on('data', chunk => { out = (out + chunk).slice(-32_000); });
    child.stderr.on('data', chunk => { err = (err + chunk).slice(-16_000); });
    child.once('error', error => finish(error));
    child.once('close', code => finish(code === 0 ? undefined : new Error((err.trim() || out.trim() || `退出码 ${code}`).slice(-1500))));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

export async function detectSystemPython(
  exec: ExecProbe = runCommand,
  candidates: readonly string[] = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'],
  signal?: AbortSignal,
): Promise<string | undefined> {
  const probeCode = 'import importlib.util, json, sys; print(json.dumps({"major": sys.version_info[0], "minor": sys.version_info[1], "venv": importlib.util.find_spec("venv") is not None, "exe": sys.executable}))';
  for (const cmd of candidates) {
    const args = cmd === 'py' ? ['-3', '-c', probeCode] : ['-c', probeCode];
    try {
      const raw = await exec(cmd, args, { signal, timeoutMs: 10_000 });
      const info = JSON.parse(raw) as { major?: number; minor?: number; venv?: boolean; exe?: string };
      if (info.major === 3 && typeof info.minor === 'number' && info.minor >= 10 && info.minor <= 13 && info.venv && typeof info.exe === 'string' && info.exe) {
        return info.exe;
      }
    } catch {
      // Try next Python candidate.
    }
  }
  return undefined;
}

export async function verifyModelDirectory(
  dir: string, expectedSha256 = QWEN_MODEL_SAFETENSORS_SHA256, signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const rootInfo = await stat(dir);
    if (!rootInfo.isDirectory()) return { ok: false, reason: '模型目录不存在' };
    for (const file of REQUIRED_MODEL_FILES) {
      const info = await stat(join(dir, file));
      if (!info.isFile() || info.size <= 0) return { ok: false, reason: `缺少模型文件 ${file}` };
    }
    const actual = await fileSha256(join(dir, 'model.safetensors'), signal);
    if (actual !== expectedSha256) return { ok: false, reason: 'model.safetensors SHA-256 校验不匹配' };
    return { ok: true };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function verifyWeightsDirectory(
  dir: string, manifest: readonly WeightManifestEntry[] = VA_CFC_WEIGHTS_MANIFEST, signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const rootInfo = await stat(dir);
    if (!rootInfo.isDirectory()) return { ok: false, reason: 'VA-CfC 权重目录不存在' };
    for (const entry of manifest) {
      // Support both flat installed layout (`localName`) and upstream VA-CFC repo layout (`remotePath`).
      const flatFile = join(dir, entry.localName);
      const repoFile = join(dir, entry.remotePath);
      const file = existsSync(flatFile) ? flatFile : existsSync(repoFile) ? repoFile : flatFile;
      const info = await stat(file);
      if (!info.isFile() || info.size !== entry.size) return { ok: false, reason: `VA-CfC 权重 ${entry.localName} 缺失或大小不匹配` };
      const actual = await fileSha256(file, signal);
      if (actual !== entry.sha256) return { ok: false, reason: `VA-CfC 权重 ${entry.localName} SHA-256 校验不匹配` };
    }
    return { ok: true };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function smokeProbePython(
  pythonPath: string, modelPath: string, signal?: AbortSignal, exec: ExecProbe = runCommand,
): Promise<void> {
  const script = fileURLToPath(new URL('../../../assets/cfc/qwen-embedding.py', import.meta.url));
  const code = [
    'import importlib.util, json, math, sys',
    'spec = importlib.util.spec_from_file_location("qwen_probe", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'enc = mod.load_encoder(sys.argv[2])',
    'vec = enc("Instruct: Check\\nQuery: Prev: a\\nCurr: ", "b", "")',
    'assert isinstance(vec, list) and len(vec) == 128',
    'assert all(isinstance(v, (int, float)) and math.isfinite(v) for v in vec)',
    'norm = math.sqrt(sum(v * v for v in vec))',
    'assert abs(norm - 1.0) <= 1e-3',
    'print(json.dumps({"ok": True}))',
  ].join('; ');
  const out = await exec(pythonPath, ['-B', '-X', 'utf8', '-c', code, script, resolve(modelPath)], {
    signal, timeoutMs: 120_000,
    env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false' },
  });
  const parsed = JSON.parse(out) as { ok?: boolean };
  if (parsed.ok !== true) throw new Error('离线向量探针未通过');
}

export interface ConfiguredCfcPaths {
  modelPath?: string;
  pythonPath?: string;
}

export async function probeCfcWeights(options: {
  sharedDir: string;
  weightsDir?: string;
  expectedWeightsManifest?: readonly WeightManifestEntry[];
  signal?: AbortSignal;
}): Promise<{ ready: true; weightsDir: string; source: 'shared' | 'configured' } | { ready: false; reason?: string }> {
  const paths = sharedCfcPaths(options.sharedDir);
  const configuredDir = options.weightsDir?.trim() || process.env.DSH_CFC_WEIGHTS_DIR?.trim();
  const weightsDir = resolve(configuredDir || paths.weightsDir);
  const manifest = options.expectedWeightsManifest ?? VA_CFC_ENGINE_WEIGHTS_MANIFEST;
  const check = await verifyWeightsDirectory(weightsDir, manifest, options.signal);
  if (check.ok) {
    return { ready: true, weightsDir, source: configuredDir ? 'configured' : 'shared' };
  }
  return existsSync(weightsDir) ? { ready: false, reason: check.reason } : { ready: false };
}

export async function probeCfcEnvironment(options: {
  sharedDir: string;
  configured?: ConfiguredCfcPaths | ReadonlyArray<ConfiguredCfcPaths>;
  expectedModelSha256?: string;
  expectedWeightsManifest?: readonly WeightManifestEntry[];
  weightsDir?: string;
  runProbe?: ExecProbe;
  signal?: AbortSignal;
}): Promise<{ ready: true; modelPath: string; pythonPath: string; weightsDir: string; source: 'shared' | 'configured' } | { ready: false; reason?: string }> {
  const paths = sharedCfcPaths(options.sharedDir);
  const weightsDir = resolve(options.weightsDir?.trim() || process.env.DSH_CFC_WEIGHTS_DIR?.trim() || paths.weightsDir);
  const configuredList = Array.isArray(options.configured)
    ? options.configured
    : options.configured ? [options.configured] : [];
  const candidates: Array<{ modelPath: string; pythonPath: string; source: 'shared' | 'configured' }> = [];
  const seen = new Set<string>();
  for (const cfg of configuredList) {
    if (!cfg?.modelPath?.trim()) continue;
    const modelPath = resolve(cfg.modelPath.trim());
    const pythonPath = cfg.pythonPath?.trim() || (process.platform === 'win32' ? 'python' : 'python3');
    const key = `${modelPath}\0${pythonPath}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ modelPath, pythonPath, source: 'configured' });
    }
  }
  if (existsSync(paths.modelDir) && existsSync(paths.venvPython)) {
    candidates.push({ modelPath: paths.modelDir, pythonPath: paths.venvPython, source: 'shared' });
  }
  let lastReason: string | undefined;
  for (const candidate of candidates) {
    options.signal?.throwIfAborted();
    const verified = await verifyModelDirectory(candidate.modelPath, options.expectedModelSha256, options.signal);
    if (!verified.ok) { lastReason = verified.reason; continue; }
    const weightsOk = await verifyWeightsDirectory(weightsDir, options.expectedWeightsManifest, options.signal);
    if (!weightsOk.ok) { lastReason = weightsOk.reason; continue; }
    try {
      await smokeProbePython(candidate.pythonPath, candidate.modelPath, options.signal, options.runProbe);
      return { ready: true, ...candidate, weightsDir };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      lastReason = error instanceof Error ? error.message : String(error);
    }
  }
  return lastReason ? { ready: false, reason: lastReason } : { ready: false };
}
