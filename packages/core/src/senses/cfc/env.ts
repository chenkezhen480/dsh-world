import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { cfcWeightsDir } from '../../cfc/weights.ts';
import { fileSha256, VA_CFC_WEIGHTS_MANIFEST, type WeightManifestEntry } from './modelDownload.ts';

export type ExecProbe = (
  command: string, args: readonly string[], options?: { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv },
) => Promise<string>;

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

export async function probeCfcWeights(options: {
  sharedDir: string;
  weightsDir?: string;
  expectedWeightsManifest?: readonly WeightManifestEntry[];
  signal?: AbortSignal;
}): Promise<{ ready: true; weightsDir: string; source: 'shared' | 'configured' } | { ready: false; reason?: string }> {
  const paths = sharedCfcPaths(options.sharedDir);
  const configuredDir = options.weightsDir?.trim() || process.env.DSH_CFC_WEIGHTS_DIR?.trim();
  const weightsDir = resolve(configuredDir || paths.weightsDir);
  const manifest = options.expectedWeightsManifest ?? VA_CFC_WEIGHTS_MANIFEST;
  const check = await verifyWeightsDirectory(weightsDir, manifest, options.signal);
  if (check.ok) {
    return { ready: true, weightsDir, source: configuredDir ? 'configured' : 'shared' };
  }
  return existsSync(weightsDir) ? { ready: false, reason: check.reason } : { ready: false };
}
