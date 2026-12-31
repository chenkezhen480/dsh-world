import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';

const execute = promisify(execFile);
async function command(file, args, options = {}) {
  try { return await execute(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options }); }
  catch (error) {
    // pnpm prints why it failed to stdout, which the error message leaves out: without it a failure names only the command.
    const said = String(error.stdout ?? '').trim();
    if (said) error.message += `\n${said.slice(-2000)}`;
    throw error;
  }
}
// GNU tar (the one Git Bash puts first) reads the `C:` of an archive path as a remote host; naming the archive from its own folder works with every tar.
const readArchive = (run, archive, args, options = {}) => run('tar', [args[0], basename(archive), ...args.slice(1)], { ...options, cwd: dirname(archive) });
const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function digest(file, algorithm = 'sha256', encoding = 'hex') {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}
const registry = 'https://registry.npmjs.org/dsh-world';
const isVersion = version => typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version);

async function downloadRelease(fetcher, version, current, dir, log) {
  const request = async (url, timeout, headers) => {
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(timeout), headers });
    if (!response.ok) throw new Error(`npm returned HTTP ${response.status} for ${url}`);
    return response;
  };
  const release = await (await request(`${registry}/${version}`, 15_000, { accept: 'application/json' })).json();
  if (release?.name !== 'dsh-world' || !isVersion(release.version) || (version !== 'latest' && release.version !== version)) throw new Error('npm did not return the requested dsh-world version');
  if (version === 'latest') {
    if (release.version.includes('-')) throw new Error('npm latest is a prerelease; use --version to select it explicitly');
    if (isVersion(current) && release.version.localeCompare(current.split('-')[0], 'en', { numeric: true }) < 0) {
      throw new Error(`npm latest (${release.version}) is older than the installed version (${current}); use --version to select it explicitly`);
    }
  }
  const filename = `dsh-world-${release.version}.tgz`;
  const url = `${registry}/-/${filename}`;
  if (release.dist?.tarball !== url) throw new Error('Invalid npm tarball address for dsh-world');
  const integrity = release.dist.integrity;
  if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) throw new Error('Missing or invalid npm SHA-512 integrity digest');
  const archive = join(dir, filename);
  log(`Downloading dsh-world ${release.version} from npm`);
  const response = await request(url, 5 * 60_000);
  if (!response.body) throw new Error('npm returned an empty download');
  await pipeline(response.body, createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
  if (`sha512-${await digest(archive, 'sha512', 'base64')}` !== integrity) throw new Error('npm download failed integrity verification');
  return { archive, version: release.version };
}
const BROWSER_ROOT_CACHES = new Set([
  'GrShaderCache', 'GPUPersistentCache', 'ShaderCache',
  'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'component_crx_cache', 'extensions_crx_cache', 'Crashpad', 'BrowserMetrics',
]);
const BROWSER_PROFILE_CACHES = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
]);
const BROWSER_SW_CACHES = new Set(['CacheStorage', 'ScriptCache']);

/** Disposable Chromium caches inside `<world>/browser/` and re-downloadable shared runtimes/weights under `worlds/.senses/`. */
function isSkippedWorldData(key) {
  const parts = key.split(sep);
  if (parts[0] === '.senses') return true;
  if (parts.length < 3 || parts[1] !== 'browser') return false;
  if (parts.length === 3) return BROWSER_ROOT_CACHES.has(parts[2]);
  if (parts.length === 4) return BROWSER_PROFILE_CACHES.has(parts[3]);
  return parts.length === 5 && parts[3] === 'Service Worker' && BROWSER_SW_CACHES.has(parts[4]);
}

async function copyDirectory(from, to, excluded = () => false) {
  await cp(from, to, {
    recursive: true, verbatimSymlinks: true, preserveTimestamps: true,
    filter: async (source, dest) => {
      const key = relative(from, source);
      if (!key) return true;
      if (excluded(key)) return false;
      if (process.platform !== 'win32' || !(await lstat(source)).isSymbolicLink()) return true;
      const target = await readlink(source);
      const absolute = isAbsolute(target) ? target : resolve(dirname(source), target);
      const info = await stat(absolute).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info && !info.isDirectory()) return true;
      // Junctions need no symlink privilege. Internal links must read the copy, while external plugins stay in place.
      await symlink(copiedTarget(absolute, from, to), dest, 'junction');
      return false;
    },
  });
}
/** Readable package links in node_modules and one level into @scopes, as resolved by DSH at startup. */
async function packageLinks(modules, unverified = () => {}) {
  const links = new Map();
  const check = async name => {
    const path = join(modules, name);
    if (!(await lstat(path)).isSymbolicLink()) return;
    try { links.set(name, await realpath(path)); }
    catch (error) { if (error.code !== 'ENOENT') unverified(error); }
  };
  if (!await exists(modules)) return links;
  for (const entry of await readdir(modules, { withFileTypes: true })) {
    if (entry.name.startsWith('@') && entry.isDirectory()) for (const inner of await readdir(join(modules, entry.name))) await check(join(entry.name, inner));
    else await check(entry.name);
  }
  return links;
}
const samePath = (a, b) => relative(a, b) === '';
function within(parent, file) {
  const below = relative(parent, file);
  return below !== '..' && !below.startsWith('..' + sep) && !isAbsolute(below);
}
function copiedTarget(target, from, to) {
  return within(from, target) ? resolve(to, relative(from, target)) : target;
}
async function verifyPackageLinks(before, from, to) {
  const after = await packageLinks(join(to, 'node_modules'));
  const changed = [];
  for (const [name, target] of before) {
    const actual = after.get(name);
    if (!actual || relative(copiedTarget(target, from, to), actual)) changed.push(name);
  }
  if (changed.length) throw new Error(`These package links do not open at their expected locations in ${to}: ${changed.join(', ')}`);
}
async function fingerprint(root, excluded = []) {
  const skip = typeof excluded === 'function' ? excluded : key => excluded.includes(key);
  const files = Object.create(null);
  if (!await exists(root)) return files;
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(directory, entry.name), key = relative(root, file);
      if (skip(key)) continue;
      if (entry.isSymbolicLink()) files[key] = 'link:' + await readlink(file);
      else if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) files[key] = await digest(file);
      else throw new Error(`Unsupported filesystem entry: ${file}`);
    }
  }
  await visit(root);
  return files;
}

async function profileDirs(home) {
  const root = join(home, 'profiles');
  if (!await exists(root)) return [];
  const entries = await readdir(root, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory()).map(entry => join(root, entry.name));
}

/** The snapshot's package file keeps the original paths, which take effect at its restore location. */
async function manifestBackupTargets(manifestFile, profile) {
  const manifest = await json(manifestFile);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error(`Invalid profile manifest: ${manifestFile}`);
  const targets = [];
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const specs = manifest[group];
    if (specs === undefined) continue;
    if (!specs || typeof specs !== 'object' || Array.isArray(specs)) throw new Error(`Invalid ${group} in ${manifestFile}`);
    for (const spec of Object.values(specs)) {
      if (typeof spec !== 'string') throw new Error(`Invalid ${group} in ${manifestFile}`);
      if (!spec.startsWith('file:') && !spec.startsWith('link:')) continue;
      const target = spec.startsWith('file://') ? fileURLToPath(spec) : resolve(profile, spec.slice(5));
      targets.push(target, await realpath(target).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return target;
      }));
    }
  }
  return targets;
}

async function referencedBackupTargets(profiles) {
  const targets = [];
  for (const dir of profiles) {
    const manifest = join(dir, 'package.json');
    if (await exists(manifest)) targets.push(...await manifestBackupTargets(manifest, dir));
    const links = await packageLinks(join(dir, 'node_modules'), error => { throw error; });
    targets.push(...links.values());
  }
  return targets;
}

async function readBackupProfile(entryDir) {
  for (const name of ['manifest.json', 'result.json']) {
    const data = await json(join(entryDir, name)).catch(() => undefined);
    if (typeof data?.profile === 'string') return realpath(data.profile).catch(() => resolve(data.profile));
  }
  return undefined;
}

async function ownsBackup(entryDir, entryName, profile, otherProfileNames) {
  const recorded = await readBackupProfile(entryDir);
  if (recorded !== undefined) return samePath(recorded, profile);
  const name = basename(profile), prefix = `dsh-world-${name}-`;
  if (!entryName.startsWith(prefix)) return false;
  return !otherProfileNames.some(other => other.length > name.length && other.startsWith(`${name}-`) && entryName.startsWith(`dsh-world-${other}-`));
}

/** Removes superseded backups of this profile after a successful install; never deletes anything still referenced. */
async function pruneOldBackups(home, profile, currentBackup, linksBefore, log) {
  const backupParent = join(home, 'backups');
  if (!await exists(backupParent)) return [];
  const profiles = await profileDirs(home);
  const otherProfileNames = profiles.map(dir => basename(dir)).filter(name => name !== basename(profile));
  const referenced = await referencedBackupTargets(profiles);
  const rollback = join(currentBackup, 'profile', 'package.json');
  referenced.push(...await manifestBackupTargets(rollback, profile), ...linksBefore.values());
  const entries = await readdir(backupParent, { withFileTypes: true });
  const removed = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const entryDir = join(backupParent, entry.name);
    const entryReal = await realpath(entryDir).catch(() => entryDir);
    if (samePath(entryDir, currentBackup) || samePath(entryReal, currentBackup)) continue;
    if (!await ownsBackup(entryDir, entry.name, profile, otherProfileNames)) continue;
    if (referenced.some(target => within(entryDir, target) || within(entryReal, target))) continue;
    try {
      await rm(entryDir, { recursive: true, force: true });
      removed.push(entry.name);
    } catch (error) {
      log(`Warning: could not remove old backup ${entryDir}: ${error.message}`);
    }
  }
  if (removed.length) log(`Removed ${removed.length} old backup(s): ${removed.join(', ')}`);
  return removed;
}

/** The pnpm major that laid out the profile's node_modules, from pnpm's own record (JSON or YAML); undefined when it has none. */
async function layoutMajor(profile) {
  const record = join(profile, 'node_modules', '.modules.yaml');
  if (!await exists(record)) return undefined;
  const match = /packageManager["']?\s*:\s*["']?pnpm@(\d+)\./.exec(await readFile(record, 'utf8'));
  return match ? Number(match[1]) : undefined;
}

const desktopName = /^(?:DeepSeek Harness|DSH NEXT)(?:\.exe)?$/i;
const desktopCommand = /(?:^|[/\\])(?:deepseek[- ]harness|dsh-desktop-next|dsh next)(?:\.exe)?(?=["\s]|$)/i;
const hostEntry = /(?:dsh-desktop-host|@deepseek-ai[/\\]dsh)[/\\]lib[/\\](?:index|cli|bin)\.js(?=["\s]|$)|(?:^|[/\\])dsh(?:\.(?:cmd|exe|mjs|cjs|js))?(?=["']?(?:\s+(?:web|tui|cli|start|serve|run|daemon|serve-web)\b|$))/i;
const adapterEntry = /dsh-world[/\\][^"]*?[/\\]adapter\.py(?=["\s]|$)/i;
const chromiumHelper = /(?:^|\s)"?--type=/;
const dataDirectory = /[/\\](?:profiles|worlds|sessions)[/\\]/i;

/** Require a normal exit for processes using the home being backed up. */
export async function runningProcesses(home, run = command) {
  const windows = process.platform === 'win32';
  const separator = String.raw`[\\/]`;
  const root = home.split(sep).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(separator);
  const homeData = new RegExp(String.raw`(?:^|[\s"'=])${root}${dataDirectory.source}`, windows ? 'i' : '');
  const worldBrowser = new RegExp(String.raw`--user-data-dir="?${root}${separator}worlds${separator}[^\\/"]+${separator}browser(?:["\s]|$)`, windows ? 'i' : '');
  let rows;
  if (windows) {
    const query = String.raw`$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $rows = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -in @('DeepSeek Harness.exe', 'DSH NEXT.exe') -or $_.CommandLine -match $env:DSH_WORLD_UPDATE_PROCESS_PATTERN
      } | Select-Object ProcessId, ParentProcessId, Name, CommandLine)
      ConvertTo-Json -InputObject $rows -Compress`;
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(query, 'utf16le').toString('base64')], {
      env: { ...process.env, DSH_WORLD_UPDATE_PROCESS_PATTERN: [hostEntry.source, adapterEntry.source, worldBrowser.source].join('|') },
    });
    rows = JSON.parse(stdout).map(({ ProcessId: pid, ParentProcessId: parent, Name: name, CommandLine: args }) => ({ pid, parent, name, args: args ?? '' }));
  } else {
    const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,args=']);
    rows = [...stdout.matchAll(/^\s*(\d+)\s+(\d+) +([^\r\n]+)$/gm)].map(([, pid, parent, args]) => ({ pid: Number(pid), parent: Number(parent), name: 'DSH process', args }));
  }
  const candidates = rows.filter(row => row.pid !== process.pid && !chromiumHelper.test(row.args));
  const hosts = candidates.filter(row => hostEntry.test(row.args));
  // The desktop shell has no profile argument. Its backend identifies the home and blocks updates on its behalf.
  const backendParents = new Set(hosts.filter(row => dataDirectory.test(row.args)).map(row => row.parent));
  const adapters = candidates.filter(row => adapterEntry.test(row.args));
  const byPid = new Map([...hosts, ...adapters].map(row => [row.pid, row]));
  const defaultPath = join(homedir(), '.dsh');
  const defaultHome = await realpath(defaultPath).catch(error => { if (error.code === 'ENOENT') return defaultPath; throw error; });

  function usesHome(row) {
    const seen = new Set();
    for (let owner = row; owner && !seen.has(owner.pid); owner = byPid.get(owner.parent)) {
      if (homeData.test(owner.args)) return true;
      if (dataDirectory.test(owner.args)) return false;
      seen.add(owner.pid);
    }
    // Legacy launchers without a visible home still block updates to the normal DSH home.
    return samePath(home, defaultHome);
  }

  return candidates.filter(row => {
    if (worldBrowser.test(row.args)) return true;
    if (byPid.has(row.pid)) return usesHome(row);
    const shell = windows ? desktopName.test(row.name) : desktopCommand.test(row.args);
    return shell && !backendParents.has(row.pid) && usesHome(row);
  }).map(({ name, pid }) => `${name} pid ${pid}`);
}

export async function updateWorld({ profile: profilePath, archive: archivePath, version, pnpm: pnpmPath }, { run = command, processes = runningProcesses, fetch: fetcher = fetch, log: print = console.log } = {}) {
  if (archivePath !== undefined && version !== undefined) throw new Error('Use either --version or --package, not both');
  if (version !== undefined && !isVersion(version)) throw new Error('--version must be an exact dsh-world version, such as 0.8.8');
  // Kept for update.log in the backup: what the updater said is evidence a closed window loses.
  const said = [];
  const log = message => { said.push(`${new Date().toISOString()} ${message}`); print(message); };
  const profile = await realpath(resolve(profilePath));
  if (basename(dirname(profile)) !== 'profiles') throw new Error('Profile must be under <DSH_HOME>/profiles/');
  const home = dirname(dirname(profile));
  if (within(profile, process.cwd())) throw new Error('Run the updater outside the profile directory');
  const original = await json(join(profile, 'package.json'));
  const modules = join(profile, 'node_modules'), installedRoot = join(modules, 'dsh-world');
  const oldSpecifier = original.dependencies?.['dsh-world'];
  const linked = await exists(installedRoot) && (await lstat(installedRoot)).isSymbolicLink();
  const externalLink = linked && !within(modules, resolve(modules, await readlink(installedRoot)));
  if (!oldSpecifier) {
    const bundles = original.dsh?.profile?.bundles;
    if (!externalLink || !Array.isArray(bundles) || !bundles.includes('dsh-world')) throw new Error('Install dsh-world in this profile before updating');
    if ((await json(join(installedRoot, 'package.json'))).name !== 'dsh-world') throw new Error('The linked directory is not a dsh-world package');
  }
  const localArchive = archivePath === undefined ? undefined : await realpath(resolve(archivePath));
  const pnpm = await realpath(resolve(pnpmPath));
  if (!/\.(?:c|m)?js$/i.test(pnpm)) throw new Error('--pnpm must point to the DSH pnpm.cjs or pnpm.mjs entry');
  const stopped = async () => {
    const active = await processes(home);
    if (active.length) throw new Error(`Please exit DSH, its WeChat adapter and her own browser window normally before updating: ${active.join(', ')}`);
  };
  await stopped();
  // node_modules laid out by another pnpm major is linked from that major's store, and DSH's pnpm then refuses to add
  // anything (ERR_PNPM_UNEXPECTED_STORE): profiles first installed by an older DSH, or by a pnpm found on PATH.
  const laidOutBy = await layoutMajor(profile);
  const nodeArgs = process.versions.electron ? ['--expose-internals'] : [];
  const runPnpm = args => run(process.execPath, [...nodeArgs, pnpm, ...args], { cwd: profile });
  const pnpmMajor = laidOutBy === undefined ? undefined : Number((await runPnpm(['--version'])).stdout.trim().split('.')[0]);
  if (pnpmMajor < laidOutBy) throw new Error(`This profile's node_modules was installed by pnpm ${laidOutBy}, but --pnpm is pnpm ${pnpmMajor}. Point --pnpm at the pnpm of the DSH you run now (its startup log names it)`);
  const relayout = pnpmMajor > laidOutBy;

  const lockPath = join(dirname(profile), `.dsh-world-update-${basename(profile)}.lock`);
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw new Error(`Another updater owns the lock: ${lockPath}`); throw error; }
  let backup, downloadDir, installing = false;
  let linksBefore, unverifiedLinks;
  try {
    await lock.writeFile(String(process.pid));
    let downloaded;
    if (localArchive === undefined) {
      downloadDir = await mkdtemp(join(tmpdir(), 'dsh-world-download-'));
      const manifest = join(installedRoot, 'package.json');
      const current = version === undefined && await exists(manifest) ? (await json(manifest)).version : undefined;
      downloaded = await downloadRelease(fetcher, version ?? 'latest', current, downloadDir, log);
      await stopped();
    }
    const archive = downloaded?.archive ?? localArchive;
    const { stdout: listing } = await readArchive(run, archive, ['-tzf']);
    const entries = listing.trim().split(/\r?\n/);
    if (entries.filter(file => file === 'package/package.json').length !== 1 || !entries.includes('package/lib/index.js')) throw new Error('A compiled dsh-world archive with lib/index.js is required');
    const { stdout: manifestText } = await readArchive(run, archive, ['-xOzf', 'package/package.json']);
    const target = JSON.parse(manifestText.replace(/^\uFEFF/, ''));
    if (target.name !== 'dsh-world' || !isVersion(target.version) || target.main !== 'lib/index.js') throw new Error('The archive must be a compiled dsh-world package');
    if (downloaded && target.version !== downloaded.version) throw new Error('The downloaded archive version does not match npm metadata');
    const backupParent = join(home, 'backups');
    await mkdir(backupParent, { recursive: true });
    backup = await mkdtemp(join(backupParent, `dsh-world-${basename(profile)}-`));
    linksBefore = await packageLinks(modules, error => { unverifiedLinks ??= error; });
    log(`Backing up profile and world data to ${backup}; browser caches and shared .senses runtimes are skipped, and every other file is copied, which can take a few minutes`);
    await copyDirectory(profile, join(backup, 'profile'));
    if (process.platform === 'win32') await verifyPackageLinks(linksBefore, profile, join(backup, 'profile'));
    log('Backed up the profile');
    const protectedFiles = new Map();
    const worldsRoot = join(home, 'worlds');
    const sessionsRoot = join(home, 'sessions');
    // pnpm deduplicates or removes nested peer dependencies (e.g. schemastery) inside other plugins during `pnpm add`;
    // only a protected plugin's own files must stay identical.
    const protectedExcluded = root => (
      root === profile ? ['node_modules', 'package.json', 'pnpm-lock.yaml']
        : root === worldsRoot ? isSkippedWorldData
          : root === sessionsRoot ? []
            : ['node_modules']
    );
    protectedFiles.set(profile, await fingerprint(profile, protectedExcluded(profile)));
    for (const name of ['worlds', 'sessions']) {
      const root = join(home, name);
      protectedFiles.set(root, await fingerprint(root, protectedExcluded(root)));
      if (await exists(root)) { await copyDirectory(root, join(backup, name), root === worldsRoot ? isSkippedWorldData : undefined); log(`Backed up ${name}`); }
    }
    for (const name of Object.keys(original.dependencies ?? {}).filter(name => name !== 'dsh-world' && name !== 'dsh-world-core')) {
      if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) throw new Error(`Invalid dependency name: ${name}`);
      const root = join(profile, 'node_modules', name);
      if (await exists(root)) protectedFiles.set(root, await fingerprint(root, protectedExcluded(root)));
    }
    const packages = join(backup, 'packages');
    await mkdir(packages);
    const savedArchive = join(packages, `dsh-world-${target.version}.tgz`);
    await cp(archive, savedArchive);
    const archiveSha256 = await digest(savedArchive);
    if (archiveSha256 !== await digest(archive)) throw new Error('Archive changed while backing up');
    await writeFile(join(backup, 'manifest.json'), JSON.stringify({ profile, archive: savedArchive, archiveSha256, version: target.version, protectedFiles: Object.fromEntries(protectedFiles) }, null, 2));
    await stopped();
    installing = true;
    const relink = () => runPnpm(['install', '--ignore-scripts', '--config.confirm-modules-purge=false']);
    let relinked = relayout;
    if (relinked) {
      // The same packages from the lockfile, linked anew; the checks below still require every other plugin unchanged.
      log(`node_modules was installed by pnpm ${laidOutBy}; reinstalling it with pnpm ${pnpmMajor} first`);
      await relink();
    }
    const changePackage = args => runPnpm(args).catch(async error => {
      const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
      if (relinked || !/\bERR_PNPM_UNEXPECTED_STORE\b/.test(output)) throw error;
      await stopped();
      log('pnpm is using a different store; relinking dependencies from the lockfile before retrying once');
      await relink();
      relinked = true;
      await stopped();
      return runPnpm(args);
    });
    // pnpm can retain a link: resolution even after add changes the manifest to file:.
    if (typeof oldSpecifier === 'string' && oldSpecifier.startsWith('link:')) {
      log('Removing the previous dsh-world link registration');
      await changePackage(['remove', 'dsh-world', '--config.ignore-scripts=true']);
    } else if (externalLink && await exists(installedRoot)) {
      await unlink(installedRoot);
    }
    log(`Installing compiled dsh-world ${target.version} into ${profile}`);
    // Bypass pnpm's minimumReleaseAge holdback so a freshly published matching dsh-world-core resolves immediately.
    const install = await changePackage(['add', savedArchive, '--ignore-scripts', '--config.minimum-release-age=0']);
    if (install.stdout?.trim()) log(install.stdout.trim());
    const installed = await json(join(installedRoot, 'package.json'));
    if (installed.name !== 'dsh-world' || installed.version !== target.version) throw new Error('Installed dsh-world version does not match the archive');
    for (const entry of ['lib/index.js', 'scripts/update-world.mjs'].filter(file => entries.includes('package/' + file))) {
      const { stdout } = await readArchive(run, savedArchive, ['-xOzf', 'package/' + entry], { encoding: 'buffer' });
      if (createHash('sha256').update(stdout).digest('hex') !== await digest(join(installedRoot, entry))) throw new Error(`Installed package content does not match: ${entry}`);
    }
    await run(process.execPath, ['--check', join(installedRoot, 'lib', 'index.js')], { cwd: profile });
    const updated = await json(join(profile, 'package.json'));
    const expected = structuredClone(original);
    (expected.dependencies ??= {})['dsh-world'] = updated.dependencies?.['dsh-world'];
    const specifier = expected.dependencies['dsh-world'];
    if (typeof specifier !== 'string' || !specifier.startsWith('file:') || resolve(profile, specifier.slice(5)) !== savedArchive) throw new Error('Installed package is not bound to the preserved archive');
    if (!isDeepStrictEqual(updated, expected)) throw new Error('Other profile configuration or dependency registrations changed');
    for (const [root, before] of protectedFiles) {
      const after = await fingerprint(root, protectedExcluded(root));
      if (!isDeepStrictEqual(before, after)) throw new Error(`Protected configuration or world files changed: ${root}`);
    }
    const result = { version: installed.version, profile, backup, archive: savedArchive, archiveSha256 };
    await writeFile(join(backup, 'result.json'), JSON.stringify(result, null, 2));
    if (unverifiedLinks) log(`Warning: old backup cleanup failed: ${unverifiedLinks.message}`);
    else await pruneOldBackups(home, profile, backup, linksBefore, log).catch(error => log(`Warning: old backup cleanup failed: ${error.message}`));
    log(`Updated dsh-world to ${installed.version}. Restart DSH when ready. Backup: ${backup}`);
    return result;
  } catch (error) {
    let failure;
    if (!installing) failure = new Error(`Update was not installed: ${error.message}. Backup: ${backup ?? 'not created'}`, { cause: error });
    else {
      try {
        await stopped();
        await rename(profile, join(backup, 'failed-profile'));
        await copyDirectory(join(backup, 'profile'), profile);
        await verifyPackageLinks(linksBefore, profile, profile);
        failure = new Error(`Update failed: ${error.message}. Old profile restored. Backup: ${backup}`, { cause: error });
      } catch (restoreError) {
        failure = new Error(`Update failed: ${error.message}. Profile restore failed: ${restoreError.message}. Keep DSH closed and restore from backup: ${backup}`, { cause: error });
      }
    }
    said.push(`${new Date().toISOString()} ${failure.message}`);
    throw failure;
  } finally {
    if (backup) await writeFile(join(backup, 'update.log'), said.join('\n') + '\n').catch(() => {});
    if (downloadDir) await rm(downloadDir, { recursive: true, force: true }).catch(error => print(`Warning: temporary download cleanup failed: ${error.message}`));
    await lock.close();
    await unlink(lockPath);
  }
}

if (process.argv[1] && await realpath(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { profile: { type: 'string' }, package: { type: 'string' }, version: { type: 'string' }, pnpm: { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) console.log('Usage: node update-world.mjs --profile <DSH_HOME/profiles/name> --pnpm <DSH pnpm.cjs or pnpm.mjs> [--version <exact version> | --package <compiled.tgz>]\nDownloads dsh-world@latest from the official npm registry by default. Use --package to supply a local archive instead.\nExit DSH first. The updater backs up the profile, worlds (skipping browser caches) and sessions, restores the old profile on failure, and cleans up older unreferenced backups after a successful update. No Git, npm CLI or TypeScript is needed.');
    else {
      if (!values.profile || !values.pnpm) throw new Error('--profile and --pnpm are required; see --help');
      const options = { profile: resolve(values.profile), archive: values.package === undefined ? undefined : resolve(values.package), version: values.version, pnpm: resolve(values.pnpm) };
      process.chdir(dirname(dirname(options.profile)));
      await updateWorld(options);
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
