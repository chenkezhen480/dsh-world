import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { errorText } from '../faults.ts';
import { realTimers, type LifeTimers } from '../life/alarmTimer.ts';
import { isNewerVersion, isVersion, type ProfileContext } from '../packageInstall.ts';
import { quotePowerShell } from '../powershell.ts';

/** npm's newest release of this plugin: `latest` is the dist tag a plain install takes, so pre-releases never show. */
const DEFAULT_PACKAGE = 'dsh-world';
const latestUrl = (packageName: string) => `https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`;
const DAY_MS = 24 * 60 * 60_000, TIMEOUT_MS = 15_000;
/** Where every release carries its updater (package.json `files`), inside the npm archive. */
const UPDATER_ENTRY = 'package/scripts/update-world.mjs';

/** What the console says about updates: the version running, the newest on npm, and whether that one is newer. */
export interface UpdateStatus {
  packageName?: string;
  current: string; latest?: string; newer: boolean; checkedAt?: string;
  /** Why the last look failed; the newest version found before it, if any, still stands. */
  error?: string;
  changelog: string; upgrade: string;
  /** For a newer release, what to paste once DSH is closed, and where; absent when this machine cannot say its own paths. */
  command?: string; shell?: string;
}

/** What the upgrade command needs from this machine: the profile, and DSH's own pnpm and Node. */
export interface UpgradeTools { platform: NodeJS.Platform; profileDir: string; pnpm: string; node: string; electron?: boolean }
/**
 * Use the host's Node-mode Electron launcher when reported by DSH Next. Other editions may ship Node beside pnpm.
 * Undefined when DSH does not say where its pnpm is, and then the partner fills the command in from the instructions.
 */
export function upgradeTools(profile: ProfileContext | undefined, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): UpgradeTools | undefined {
  const pnpm = profile?.packageManager?.args?.find(arg => /pnpm\.(c|m)?js$/i.test(arg));
  if (!profile?.dir || !pnpm) return undefined;
  const manager = profile.packageManager;
  if (manager?.command && manager.env?.ELECTRON_RUN_AS_NODE === '1') {
    return { platform, profileDir: profile.dir, pnpm, node: manager.command, electron: true };
  }
  const path = platform === 'win32' ? win32 : posix;
  const bundled = path.join(path.dirname(path.dirname(path.dirname(pnpm))), 'node', 'bin', platform === 'win32' ? 'node.exe' : 'node');
  return { platform, profileDir: profile.dir, pnpm, node: exists(bundled) ? bundled : 'node' };
}
const quoteSh = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
/**
 * The upgrade the instructions describe, filled in for this machine: download the new package, take its own updater out
 * of it, and run that, which backs everything up first and restores it if anything fails. The installed updater would be
 * the old release's, so a fix to the updater would only reach the upgrade after the one that brings it.
 */
export function upgradeCommand(tools: UpgradeTools, version: string, tarball: string): { command: string; shell: string } {
  const archive = `dsh-world-${version}.tgz`;
  if (tools.platform === 'win32') {
    const q = quotePowerShell;
    const invoke = `& ${q(tools.node)} (Join-Path $work ${q(UPDATER_ENTRY)}) --profile ${q(tools.profileDir)} --package $archive --pnpm ${q(tools.pnpm)}`;
    return {
      shell: 'PowerShell',
      command: [
        '# 先从应用菜单正常退出 DSH（微信适配器会一起退出），再把下面整段粘贴到 PowerShell 里运行。',
        '& {',
        "  $ErrorActionPreference = 'Stop'",
        "  $work = Join-Path $env:TEMP ('dsh-world-update-' + [guid]::NewGuid().ToString('N'))",
        `  $archive = Join-Path $work ${q(archive)}`,
        '  New-Item -ItemType Directory -Force -Path $work | Out-Null',
        '  try {',
        `    Invoke-WebRequest -UseBasicParsing -Uri ${q(tarball)} -OutFile $archive`,
        // GNU tar (first on PATH for some) reads the `C:` of an archive path as a remote host; from its own folder every tar works.
        '    Push-Location $work',
        `    try { tar -xzf ${q(archive)} ${UPDATER_ENTRY} } finally { Pop-Location }`,
        "    if ($LASTEXITCODE -ne 0) { throw '无法解压更新脚本，请重新下载更新包。' }",
        ...(tools.electron ? [
          '    $previousNodeMode = $env:ELECTRON_RUN_AS_NODE',
          '    try {',
          "      $env:ELECTRON_RUN_AS_NODE = '1'",
          // Piping output makes Windows PowerShell wait for the GUI executable to finish.
          `      ${invoke} | Out-Host`,
          '    } finally { $env:ELECTRON_RUN_AS_NODE = $previousNodeMode }',
        ] : [`    ${invoke}`]),
        '  } finally { Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $work }',
        '}',
      ].join('\n'),
    };
  }
  const q = quoteSh;
  return {
    shell: '终端',
    command: [
      '# 先从应用菜单正常退出 DSH，再把下面整段粘贴到终端里运行。',
      '(',
      '  work=$(mktemp -d -- "${TMPDIR:-/tmp}/dsh-world-update.XXXXXXXXXX") || exit 1',
      '  trap \'rm -rf -- "$work"\' EXIT',
      "  trap 'exit 129' HUP",
      "  trap 'exit 130' INT",
      "  trap 'exit 143' TERM",
      `  archive="$work"/${q(archive)}`,
      `  curl -fL -o "$archive" ${q(tarball)} &&`,
      `  tar -xzf "$archive" -C "$work" ${UPDATER_ENTRY} &&`,
      `  ${tools.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${q(tools.node)} "$work/${UPDATER_ENTRY}" --profile ${q(tools.profileDir)} --package "$archive" --pnpm ${q(tools.pnpm)}`,
      ')',
    ].join('\n'),
  };
}

/** `git+https://github.com/owner/repo.git` → `https://github.com/owner/repo`. */
const webAddress = (repository: string) => repository.replace(/^git\+/, '').replace(/\.git$/, '');

/**
 * Whether a newer dsh-world is out: npm is asked when the plugin starts and once a day after, and the answer is kept
 * in memory only, for the console to show. It only tells; updating needs DSH closed (`scripts/update-world.mjs`).
 * Nothing about her or her partner is sent: the one request names the package and nothing else.
 */
export function createUpdateCheck(deps: { current: string; repository: string; packageName?: string; fetch?: typeof fetch; timers?: LifeTimers; clock?: () => Date; intervalMs?: number }) {
  const packageName = deps.packageName || DEFAULT_PACKAGE;
  const fetcher = deps.fetch ?? fetch, timers = deps.timers ?? realTimers, clock = deps.clock ?? (() => new Date()), every = deps.intervalMs ?? DAY_MS;
  const site = webAddress(deps.repository);
  let found: { latest?: string; tarball?: string; checkedAt?: string; error?: string } = {}, handle: unknown, stopped = true;
  /** The look in flight, so stopping (DSH closing) does not wait for npm to answer. */
  let looking: AbortController | undefined;

  async function check(): Promise<void> {
    const checkedAt = clock().toISOString(), mine = looking = new AbortController();
    try {
      const response = await fetcher(latestUrl(packageName), { headers: { accept: 'application/json' }, signal: AbortSignal.any([mine.signal, AbortSignal.timeout(TIMEOUT_MS)]) });
      if (!response.ok) throw new Error(`npm 回了 ${response.status}`);
      const { version, dist } = await response.json() as { version?: unknown; dist?: { tarball?: unknown } };
      if (typeof version !== 'string' || !isVersion(version)) throw new Error('npm 给的版本号认不出来');
      // The address npm gives for that version; only an https one on npm itself goes into a command she is asked to paste.
      const tarball = typeof dist?.tarball === 'string' && dist.tarball.startsWith('https://registry.npmjs.org/') ? dist.tarball : `https://registry.npmjs.org/${packageName}/-/${packageName}-${version}.tgz`;
      found = { latest: version, tarball, checkedAt };
    } catch (error) {
      if (mine.signal.aborted) return;
      const { latest, tarball } = found;
      found = { ...(latest && tarball ? { latest, tarball } : {}), checkedAt, error: errorText(error) };
    } finally {
      if (looking === mine) looking = undefined;
    }
  }
  // One look at a time: the next is set only once this one is done.
  function arm(): void { handle = timers.set(() => { handle = undefined; void check().finally(() => { if (!stopped) arm(); }); }, every); }
  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      void check().finally(() => { if (!stopped) arm(); });
    },
    stop(): void {
      stopped = true;
      if (handle !== undefined) { timers.clear(handle); handle = undefined; }
      looking?.abort();
    },
    check,
    /** `tools`: this machine's paths, for the command to copy; without them the instructions are the way. */
    status(tools?: UpgradeTools): UpdateStatus {
      const { tarball, ...shown } = found;
      const newer = found.latest !== undefined && isNewerVersion(found.latest, deps.current);
      return {
        ...(packageName !== DEFAULT_PACKAGE ? { packageName } : {}),
        current: deps.current, newer, ...shown, changelog: `${site}/blob/main/CHANGELOG.md`, upgrade: `${site}/blob/main/INSTALL.md#已有-world用编译包更新`,
        ...(newer && tools && tarball && packageName === DEFAULT_PACKAGE ? upgradeCommand(tools, found.latest!, tarball) : {}),
      };
    },
  };
}
export type UpdateCheck = ReturnType<typeof createUpdateCheck>;
