import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPackageInstaller, meetsRange, readPackageManifest, type HostInstaller } from 'dsh-world-core/internal/packageInstall';
import { installedRoom, roomStatus } from '../src/console/room.ts';

const worldPeers = readPackageManifest(new URL('../package.json', import.meta.url)).peerDependencies;
const PKG = { name: 'dsh-world-room', label: '小屋', peers: worldPeers };

test('package availability needs no package operation, while a missing package is installed only once and needs restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-')); t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), '{"dependencies":{"dsh-world":"1.0.0"}}');
  let exists = true, calls = 0; const args: string[][] = [];
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(), writeFileAtomic: async (file, bytes) => { await writeFile(file, bytes); },
    runProfilePnpm: async (_profile, values, options) => { calls++; args.push(values); if (values[0] === 'add') exists = true; assert.equal((options.env as Record<string, string>).npm_config_ignore_scripts, 'true'); return { exitCode: 0, output: '', incompatible: [] }; },
  };
  const pkg = createPackageInstaller({ ...PKG, available: () => exists, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node', args: ['host-pnpm.mjs'] } }), loadHost: async () => host, signal: new AbortController().signal });
  assert.equal(await pkg.ensure(), false); assert.equal(calls, 0);
  exists = false;
  const [a, b] = await Promise.all([pkg.ensure(), pkg.ensure()]);
  assert.equal(a, true); assert.equal(b, true); assert.equal(calls, 2); assert.equal(pkg.needsRestart(), true);
  assert.deepEqual(args[0], ['--version']);
  assert.deepEqual(args[1]!.slice(0, 2), ['add', 'dsh-world-room@^0.2.0']);
  assert.ok(args[1]!.includes('--ignore-scripts')); assert.ok(args[1]!.includes('--config.engine-strict=true'));
});
test('a retry waits for the pending install even if pnpm has already linked a ready-looking package', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-pending-')); t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), '{"private":true}');
  let linked!: () => void, finish!: () => void;
  const linkedPromise = new Promise<void>(resolve => { linked = resolve; });
  const finishPromise = new Promise<void>(resolve => { finish = resolve; });
  let available = false;
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(), writeFileAtomic: async (path, bytes) => { await writeFile(path, bytes); },
    runProfilePnpm: async (_profile, args) => {
      if (args[0] === '--version') return { exitCode: 0, output: '10' };
      available = true;
      linked();
      await finishPromise;
      return { exitCode: 1, output: 'late install error' };
    },
  };
  const pkg = createPackageInstaller({ ...PKG, available: () => available, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }), loadHost: async () => host, signal: new AbortController().signal });
  const first = assert.rejects(pkg.ensure(), /late install error/);
  await linkedPromise;
  const retry = assert.rejects(pkg.ensure(), /late install error/);
  finish();
  await Promise.all([first, retry]);
});

test('a rejected or cancelled install restores the profile and does not mark package ready', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-fail-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'package.json'), original = '{"dependencies":{"dsh-world":"1.0.0"}}'; await writeFile(file, original);
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(), writeFileAtomic: async (path, bytes, options) => { assert.equal(options.mode, 0o600); await writeFile(path, bytes); },
    runProfilePnpm: async (_profile, args) => { if (args[0] === '--version') return { exitCode: 0, output: '10' }; await writeFile(file, '{}'); await writeFile(join(root, 'pnpm-lock.yaml'), 'failed'); return { exitCode: 1, output: 'package requires another Node runtime' }; },
  };
  const pkg = createPackageInstaller({ ...PKG, available: () => false, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }), loadHost: async () => host, signal: new AbortController().signal });
  await assert.rejects(pkg.ensure(), /package requires another Node/);
  assert.equal(await readFile(file, 'utf8'), original); assert.equal(pkg.needsRestart(), false);
  await assert.rejects(readFile(join(root, 'pnpm-lock.yaml')), { code: 'ENOENT' });
  const cancelled = new AbortController(); cancelled.abort(new Error('disposed'));
  const stopped = createPackageInstaller({ ...PKG, available: () => false, profile: () => ({ dir: root, name: 'test' }), loadHost: async () => host, signal: cancelled.signal });
  await assert.rejects(stopped.ensure(), /disposed/);
});

for (const kind of ['new install', 'existing directory', 'existing link', 'missing page after pnpm success'] as const) test(`a failed room install rolls back the package entry and can retry (${kind})`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-room-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'package.json'), lock = join(root, 'pnpm-lock.yaml');
  const room = join(root, 'node_modules', PKG.name);
  const versionFile = join(room, 'package.json'), page = join(room, 'index.html');
  const linked = join(root, 'existing-local-room');
  const previousVersion = kind === 'existing directory' || kind === 'existing link' ? '0.0.9' : undefined;
  const profile = { dir: root, name: 'test', packageManager: { command: 'host-node' } };
  const original = JSON.stringify({ dependencies: previousVersion ? { [PKG.name]: previousVersion } : {} });
  await writeFile(file, original);
  await writeFile(lock, 'original-lock');
  if (previousVersion) {
    const previous = kind === 'existing link' ? linked : room;
    await mkdir(previous, { recursive: true });
    await writeFile(join(previous, 'package.json'), JSON.stringify({ version: previousVersion }));
    await writeFile(join(previous, 'index.html'), 'original room');
    if (kind === 'existing link') {
      await mkdir(join(root, 'node_modules'));
      await symlink(linked, room, 'junction');
    }
  }
  let attempts = 0;
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(),
    writeFileAtomic: async (path, bytes) => { await writeFile(path, bytes); },
    runProfilePnpm: async (_profile, args) => {
      if (args[0] === '--version') return { exitCode: 0, output: '10' };
      attempts++;
      await writeFile(file, JSON.stringify({ dependencies: { [PKG.name]: '^0.2.0' } }));
      await writeFile(lock, 'changed-lock');
      await mkdir(room, { recursive: true });
      await writeFile(versionFile, '{"version":"0.2.0"}');
      if (attempts === 1 && kind === 'missing page after pnpm success') return { exitCode: 0, output: '' };
      await writeFile(page, 'new room');
      return attempts === 1 ? { exitCode: 1, output: 'pnpm failed after updating node_modules' } : { exitCode: 0, output: '' };
    },
  };
  const status = () => roomStatus(() => installedRoom(root));
  const installer = () => createPackageInstaller({ ...PKG, available: () => status().current, profile: () => profile, signal: new AbortController().signal, loadHost: async () => host });
  await assert.rejects(installer().ensure(), kind === 'missing page after pnpm success' ? /未就绪/ : /pnpm failed/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(await readFile(lock, 'utf8'), 'original-lock');
  assert.equal(status().current, false);
  assert.equal(status().version, previousVersion);
  if (previousVersion) assert.equal(await readFile(page, 'utf8'), 'original room');
  if (kind === 'existing link') assert.ok(await readlink(room));
  assert.equal(await installer().ensure(), true, 'a fresh installer retries after the failure');
  assert.equal(attempts, 2);
  assert.equal(status().version, '0.2.0');
  assert.equal(await readFile(page, 'utf8'), 'new room');
  if (kind === 'existing link') assert.equal(await readFile(join(linked, 'index.html'), 'utf8'), 'original room', 'the link target is untouched');
});

test('cancellation after the package operation restores both manifest and existing lockfile', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-abort-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'package.json'), lock = join(root, 'pnpm-lock.yaml');
  await writeFile(file, '{"private":true}'); await writeFile(lock, 'original-lock');
  const controller = new AbortController();
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(),
    writeFileAtomic: async (path, bytes, options) => { assert.equal(options.mode, 0o600); await writeFile(path, bytes); },
    runProfilePnpm: async (_profile, args) => { if (args[0] === '--version') return { exitCode: 0, output: '10' }; await writeFile(file, '{}'); await writeFile(lock, 'changed'); controller.abort(new Error('disposed')); return { exitCode: 0, output: '' }; },
  };
  const pkg = createPackageInstaller({ ...PKG, available: () => false, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }), loadHost: async () => host, signal: controller.signal });
  await assert.rejects(pkg.ensure(), /disposed/);
  assert.equal(await readFile(file, 'utf8'), '{"private":true}'); assert.equal(await readFile(lock, 'utf8'), 'original-lock');
  assert.equal(pkg.needsRestart(), false);
});

test('a prior active host package process is rejected before rollback files are read or written', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-busy-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'package.json'); await writeFile(file, '{"private":true}');
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(),
    writeFileAtomic: async () => { assert.fail('must not restore files while a previous process is still writing'); },
    runProfilePnpm: async (_profile, args) => { assert.deepEqual(args, ['--version']); await writeFile(file, '{"changedByPreviousRun":true}'); return { exitCode: 1, output: 'previous package run is still active' }; },
  };
  const pkg = createPackageInstaller({ ...PKG, available: () => false, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }), loadHost: async () => host, signal: new AbortController().signal });
  await assert.rejects(pkg.ensure(), /previous package run/);
  assert.equal(await readFile(file, 'utf8'), '{"changedByPreviousRun":true}'); assert.equal(pkg.needsRestart(), false);
});

test('the room page installs the same way, at the version range dsh-world asks for', async t => {
  const root = await mkdtemp(join(tmpdir(), 'room-package-')); t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), '{"private":true}');
  const args: string[][] = [];
  let available = false;
  const host: HostInstaller = { withFileLock: async (_path, work) => work(), writeFileAtomic: async () => {}, runProfilePnpm: async (_profile, values) => { args.push(values); if (values[0] === 'add') available = true; return { exitCode: 0, output: '' }; } };
  const room = createPackageInstaller({ ...PKG, available: () => available, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }), loadHost: async () => host, signal: new AbortController().signal });
  assert.equal(await room.ensure(), true);
  assert.deepEqual(args[1]!.slice(0, 2), ['add', 'dsh-world-room@^0.2.0']);
  const missing = createPackageInstaller({ ...PKG, available: () => false, profile: () => undefined, loadHost: async () => host, signal: new AbortController().signal });
  await assert.rejects(missing.ensure(), /请手动安装小屋（dsh-world-room）/, 'no space before a Chinese label');
  assert.throws(() => createPackageInstaller({ name: 'left-pad', label: 'x', peers: worldPeers, available: () => true, profile: () => undefined, signal: new AbortController().signal }), /not a peer dependency/);
});

test('a caret range takes what npm would take', () => {
  for (const [version, range, fits] of [
    ['2.2.1', '^2.2.1', true], ['2.9.0', '^2.2.1', true], ['2.2.0', '^2.2.1', false], ['3.0.0', '^2.2.1', false],
    ['0.1.0', '^0.1.0', true], ['0.1.7', '^0.1.0', true], ['0.2.0', '^0.1.0', false], ['0.0.9', '^0.1.0', false],
    ['0.0.3', '^0.0.3', true], ['0.0.4', '^0.0.3', false], ['0.1.0-dev.1', '^0.1.0', true], ['not a version', '^0.1.0', false],
  ] as const) assert.equal(meetsRange(version, range), fits, `${version} in ${range}`);
  assert.throws(() => meetsRange('1.0.0', '>=1.0.0'), /unsupported/);
});

for (const kind of ['complete', 'wrong version', 'missing manifest', 'missing lock registration', 'missing snapshot', 'missing feature', 'timeout', 'incompatible', 'other error'] as const) test(`ignored-builds recovery: ${kind}`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-ignored-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'package.json'), lock = join(root, 'pnpm-lock.yaml'), room = join(root, 'node_modules', PKG.name);
  const original = '{"private":true}';
  await writeFile(file, original);
  await writeFile(lock, 'original-lock');
  const version = kind === 'wrong version' ? '0.0.9' : '0.2.0';
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(), writeFileAtomic: async (path, bytes) => { await writeFile(path, bytes); },
    runProfilePnpm: async (_profile, args) => {
      if (args[0] === '--version') return { exitCode: 0, output: '11' };
      await mkdir(room, { recursive: true });
      await writeFile(join(room, 'package.json'), JSON.stringify({ name: PKG.name, version }));
      if (kind !== 'missing feature') await writeFile(join(room, 'index.html'), 'room');
      if (kind !== 'missing manifest') await writeFile(file, JSON.stringify({ dependencies: { [PKG.name]: '^0.2.0' } }));
      if (kind !== 'missing lock registration') await writeFile(lock, `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      ${PKG.name}:\n        specifier: ^0.2.0\n        version: ${version}\npackages:\n  ${PKG.name}@${version}: {}\n` + (kind === 'missing snapshot' ? '' : `snapshots:\n  ${PKG.name}@${version}: {}\n`));
      return { exitCode: 1, output: kind === 'other error' ? 'ERR_PNPM_FETCH' : 'ERR_PNPM_IGNORED_BUILDS', timedOut: kind === 'timeout', incompatible: kind === 'incompatible' ? ['node'] : [] };
    },
  };
  const pkg = createPackageInstaller({ ...PKG, available: () => roomStatus(() => installedRoom(root)).current, profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }), signal: new AbortController().signal, loadHost: async () => host });
  if (kind === 'complete') {
    assert.equal(await pkg.ensure(), true);
    assert.equal(pkg.needsRestart(), true);
    assert.notEqual(await readFile(file, 'utf8'), original);
    assert.notEqual(await readFile(lock, 'utf8'), 'original-lock');
  } else {
    await assert.rejects(pkg.ensure());
    assert.equal(pkg.needsRestart(), false);
    assert.equal(await readFile(file, 'utf8'), original);
    assert.equal(await readFile(lock, 'utf8'), 'original-lock');
    await assert.rejects(readFile(join(room, 'package.json')), { code: 'ENOENT' });
  }
});

test('uninstall removes an installed room package from profile via pnpm remove, rolls back on failure, and handles manual-only installs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pkg-uninstall-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'package.json'), lock = join(root, 'pnpm-lock.yaml');
  const room = join(root, 'node_modules', PKG.name);
  const original = JSON.stringify({ dependencies: { 'dsh-world': '0.8.11', [PKG.name]: '^0.2.0' } });
  await writeFile(file, original);
  await writeFile(lock, 'lock-with-room');
  await mkdir(room, { recursive: true });
  await writeFile(join(room, 'package.json'), '{"version":"0.2.0"}');
  await writeFile(join(room, 'index.html'), 'room');

  let failRemove = true;
  const args: string[][] = [];
  const host: HostInstaller = {
    withFileLock: async (_path, work) => work(),
    writeFileAtomic: async (path, bytes) => { await writeFile(path, bytes); },
    runProfilePnpm: async (_profile, values) => {
      args.push(values);
      if (values[0] === '--version') return { exitCode: 0, output: '12' };
      await writeFile(file, JSON.stringify({ dependencies: { 'dsh-world': '0.8.11' } }));
      await writeFile(lock, 'lock-without-room');
      if (failRemove) return { exitCode: 1, output: 'remove failed mid-flight' };
      return { exitCode: 0, output: '' };
    },
  };
  const status = () => roomStatus(() => installedRoom(root));
  const pkg = createPackageInstaller({
    ...PKG,
    available: () => status().current,
    profile: () => ({ dir: root, name: 'test', packageManager: { command: 'host-node' } }),
    loadHost: async () => host,
    signal: new AbortController().signal,
  });

  // Failed pnpm remove must roll back package.json, lockfile, and node_modules/dsh-world-room.
  await assert.rejects(pkg.uninstall(), /remove failed mid-flight/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(await readFile(lock, 'utf8'), 'lock-with-room');
  assert.equal(status().installed, true);

  // Successful pnpm remove removes the package and returns true; second call returns false.
  failRemove = false;
  assert.equal(await pkg.uninstall(), true);
  assert.deepEqual(args[args.length - 1], ['remove', PKG.name, '--config.ignore-scripts=true']);
  assert.equal(status().installed, false);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).dependencies[PKG.name], undefined);
  assert.equal(await pkg.uninstall(), false);

  // Manual node_modules entry without package.json dependency is removed cleanly without invoking pnpm remove.
  const callsBefore = args.length;
  await mkdir(room, { recursive: true });
  await writeFile(join(room, 'package.json'), '{"version":"0.2.0"}');
  await writeFile(join(room, 'index.html'), 'room');
  assert.equal(await pkg.uninstall(), true);
  assert.equal(status().installed, false);
  assert.equal(args.slice(callsBefore).some(a => a[0] === 'remove'), false);
});
