import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { validDebuggerUrl } from './cdp.ts';

/**
 * Edge first: every Windows has it, and it speaks the same DevTools protocol as Chrome. Machine-wide installs live
 * under Program Files, per-user ones under LocalAppData. Ported from dsh-inner-browser-use (MIT, see ../NOTICE.md).
 */
export function browserCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const roots = [env['PROGRAMFILES(X86)'], env['PROGRAMFILES'], env['LOCALAPPDATA']].filter((root): root is string => typeof root === 'string' && root !== '');
  if (roots.length > 0 || platform === 'win32') {
    return [
      ...roots.map(root => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
      ...roots.map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ];
  }
  if (platform === 'linux') {
    return [
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ];
  }
  return [];
}

export const findBrowser = (candidates = browserCandidates(), exists: (path: string) => boolean = existsSync) => candidates.find(path => exists(path));

const portFile = (profileDir: string) => join(profileDir, 'DevToolsActivePort');
/** The profile file records both the port and the browser's random debugger endpoint. Match both. */
export async function runningPort(profileDir: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  try {
    const [portText, path] = readFileSync(portFile(profileDir), 'utf8').split(/\r?\n/);
    const port = Number(portText);
    if (!/^\d+$/.test(portText ?? '') || port < 1 || port > 65535 || !path || !/^\/devtools\/browser\/[a-z0-9-]+$/i.test(path)) return 0;
    const response = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    if (!response.ok) return 0;
    const version = await response.json() as { webSocketDebuggerUrl?: unknown } | null;
    return validDebuggerUrl(version?.webSocketDebuggerUrl, port, path) ? port : 0;
  } catch { return 0; }
}

/**
 * A visible window on its own profile: her logins stay in it, and it is never the person's own browser. Behind other
 * windows it keeps running at full speed. No `--remote-allow-origins`: only this process connects, web pages must not.
 */
export const launchArgs = (profileDir: string) => [
  `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--hide-crash-restore-bubble', '--lang=zh-CN',
  // Edge may sign a new profile in with the Windows account and sync the partner's extensions and data into it; those
  // extensions open welcome windows on every start and inject into the pages she reads.
  '--disable-extensions', '--disable-sync',
  'about:blank',
];

/** Starts the browser detached (it outlives a plugin reload and is adopted again) and waits for its debugging port; callers adopt a running one via `runningPort` first. */
export async function launchBrowser(binary: string, profileDir: string, timeoutMs = 15_000): Promise<number> {
  mkdirSync(profileDir, { recursive: true });
  rmSync(portFile(profileDir), { force: true });
  let failed: Error | undefined;
  const child = spawn(binary, launchArgs(profileDir), { detached: true, stdio: 'ignore' });
  let exitedAt = 0;
  child.once('error', error => { failed = error; });
  // Edge may hand the window to another process and exit, so an early exit only starts a short grace period.
  child.once('exit', () => { exitedAt = Date.now(); });
  child.unref();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (failed) throw new Error(`浏览器没能启动：${failed.message}`);
    const port = await runningPort(profileDir);
    if (port) return port;
    if (exitedAt && Date.now() - exitedAt > 2000) throw new Error('浏览器进程启动后就退出了（同一个配置目录可能已有窗口在运行，或这个浏览器拒绝了启动参数）');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('浏览器启动了，但十五秒内没有打开调试端口');
}
