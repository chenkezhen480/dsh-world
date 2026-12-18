import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const coreManifest = JSON.parse(await readFile(join(root, 'packages', 'core', 'package.json'), 'utf8'));
const coreArchive = join(root, 'artifacts', `${coreManifest.name}-${coreManifest.version}.tgz`);
const worldArchive = join(root, 'artifacts', `${manifest.name}-${manifest.version}.tgz`);
assert.ok((await stat(coreArchive)).isFile(), 'Pack packages/core into artifacts/ first');
assert.ok((await stat(worldArchive)).isFile(), 'Pack the compiled dsh-world plugin into artifacts/ first');
assert.ok(process.env.npm_execpath, 'Run through npm run test:package');

const scratch = join(root, '.host');
await mkdir(scratch, { recursive: true });
const install = ['install', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'];

// 1. Standalone dsh-world-core package verification (zero ws / channel / heavy assets).
const coreConsumer = await mkdtemp(join(scratch, 'core-package-check-'));
try {
  await writeFile(join(coreConsumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  execFileSync(process.execPath, [process.env.npm_execpath, ...install, coreArchive, '--omit=dev'], { cwd: coreConsumer, stdio: 'inherit', timeout: 120_000 });
  const corePkg = join(coreConsumer, 'node_modules', 'dsh-world-core');
  await assert.rejects(lstat(join(coreConsumer, 'node_modules', 'ws')), { code: 'ENOENT' });
  await assert.rejects(lstat(join(coreConsumer, 'node_modules', 'dsh-world-room')), { code: 'ENOENT' });
  for (const excluded of [
    join(corePkg, 'assets', 'memory-starmap'),
    join(corePkg, 'assets', 'cfc', 'va_cfc_v4_weights.json'),
    join(corePkg, 'assets', 'cfc', 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json'),
    join(corePkg, 'assets', 'cfc', 'dream-replay.jsonl'),
    join(corePkg, 'src'),
  ]) {
    await assert.rejects(lstat(excluded), { code: 'ENOENT' });
  }
  for (const required of [
    join(corePkg, 'templates', 'world-prompt.md'),
    join(corePkg, 'templates', 'alarm.md'),
    join(corePkg, 'assets', 'cfc', 'qwen-embedding.py'),
    join(corePkg, 'client', 'index.js'),
    join(corePkg, 'cordis.patch.yml'),
  ]) {
    assert.ok((await stat(required)).isFile(), `core package missing required file: ${required}`);
  }
  execFileSync(process.execPath, ['--input-type=module', '--eval', "const m = await import('dsh-world-core'); if (m.name !== 'dsh-world-core' || typeof m.apply !== 'function') throw new Error('invalid core entry'); const c = await import('dsh-world-core/compaction'); if (typeof c.default !== 'function') throw new Error('invalid core compaction');"], { cwd: coreConsumer, stdio: 'inherit', timeout: 15_000 });
  process.stdout.write('Standalone dsh-world-core tarball passed without ws or channel assets.\n');
} finally {
  assert.equal(dirname(coreConsumer), scratch, 'Only remove the temporary consumer under this checkout');
  await rm(coreConsumer, { recursive: true, force: true });
}

// 2. Full dsh-world bundle package verification (installing dsh-world-core + dsh-world together offline).
const consumer = await mkdtemp(join(scratch, 'package-check-'));
try {
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  await copyFile(new URL('./package-smoke.mjs', import.meta.url), join(consumer, 'smoke.mjs'));
  execFileSync(process.execPath, [process.env.npm_execpath, ...install, coreArchive, worldArchive, '--omit=dev'], { cwd: consumer, stdio: 'inherit', timeout: 120_000 });
  await assert.rejects(lstat(join(consumer, 'node_modules', '@snowluma', 'sdk')), { code: 'ENOENT' });
  await assert.rejects(lstat(join(consumer, 'node_modules', 'dsh-world-room')), { code: 'ENOENT' });
  for (const excluded of ['va_cfc_v4_weights.json', 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json', 'dream-replay.jsonl']) {
    await assert.rejects(lstat(join(consumer, 'node_modules', 'dsh-world-core', 'assets', 'cfc', excluded)), { code: 'ENOENT' });
  }
  execFileSync(process.execPath, ['--input-type=module', '--eval', "await import('dsh-world'); await import('dsh-world/compaction');"], { cwd: consumer, stdio: 'inherit', timeout: 15_000 });
  const externalWeights = process.env.DSH_CFC_WEIGHTS_DIR || join(root, '..', 'va-cfc');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(consumer, 'smoke.mjs')], {
    cwd: consumer, stdio: 'inherit', timeout: 15_000,
    env: { ...process.env, DSH_SMOKE_EXTERNAL_WEIGHTS: externalWeights },
  });
  const kdeDir = join(consumer, 'node_modules', 'dsh-world', 'src', 'ecosystem', 'computer', 'desktop', 'kde-wayland');
  assert.ok((await stat(join(kdeDir, 'src', 'go.mod'))).isFile(), 'KDE Wayland Go source dir must be packed');
  assert.ok((await stat(join(kdeDir, 'src', 'main.go'))).isFile(), 'KDE Wayland Go main.go must be packed');
  const sumsText = await readFile(join(kdeDir, 'bin', 'SHA256SUMS'), 'utf8');
  const expectedSums = new Map(sumsText.trim().split(/\r?\n/).map(line => {
    const [hash, file] = line.trim().split(/\s+/);
    return [file, hash];
  }));
  for (const binName of ['dsh-kde-wayland-linux-amd64', 'dsh-kde-wayland-linux-arm64']) {
    const binPath = join(kdeDir, 'bin', binName);
    const info = await stat(binPath);
    assert.ok(info.isFile(), `${binName} must be packed`);
    const actualHash = createHash('sha256').update(await readFile(binPath)).digest('hex');
    assert.equal(actualHash, expectedSums.get(binName), `${binName} must match bin/SHA256SUMS`);
    if (process.platform === 'linux') {
      assert.notEqual(info.mode & 0o111, 0, `${binName} must preserve executable permission bits after npm install`);
    }
  }
  if (process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64')) {
    const goArch = process.arch === 'x64' ? 'amd64' : 'arm64';
    const helper = join(kdeDir, 'bin', `dsh-kde-wayland-linux-${goArch}`);
    const versionOut = execFileSync(helper, ['--version'], { encoding: 'utf8', timeout: 5_000 }).trim();
    assert.match(versionOut, /^dsh-kde-wayland \d+\.\d+\.\d+$/);
  }
} finally {
  assert.equal(dirname(consumer), scratch, 'Only remove the temporary consumer under this checkout');
  await rm(consumer, { recursive: true, force: true });
}
