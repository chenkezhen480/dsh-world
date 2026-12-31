import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const command = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/update-world.mjs', import.meta.url));

async function fixture(t, name = 'dsh-world', compiled = true) {
  // The updater works on real paths; a Windows temp folder may be an 8.3 short name (CI's RUNNER~1).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-update-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, 'profiles', 'desktop');
  const oldPackage = join(profile, 'node_modules', 'dsh-world');
  const contents = join(root, 'input', 'package');
  await mkdir(oldPackage, { recursive: true });
  await mkdir(join(profile, 'node_modules', 'other'), { recursive: true });
  await mkdir(contents, { recursive: true });
  await mkdir(join(root, 'worlds', 'one'), { recursive: true });
  await mkdir(join(root, 'sessions'), { recursive: true });
  const manifest = { name: 'profile', private: true, dependencies: { 'dsh-world': 'file:old.tgz', other: 'link:../my-plugin' }, dsh: { profile: { bundles: ['other', 'dsh-world'] } } };
  await writeFile(join(profile, 'package.json'), JSON.stringify(manifest));
  await writeFile(join(profile, 'pnpm-lock.yaml'), 'old lock');
  await writeFile(join(profile, 'cordis.patch.yml'), 'my original configuration');
  await writeFile(join(oldPackage, 'package.json'), JSON.stringify({ name: 'dsh-world', version: '0.5.7' }));
  await writeFile(join(oldPackage, 'index.js'), 'old implementation');
  await writeFile(join(profile, 'node_modules', 'other', 'index.js'), 'another plugin stays unchanged');
  await writeFile(join(root, 'worlds', 'one', 'persona.md'), 'her own persona');
  await writeFile(join(root, 'worlds', 'one', 'world-prompt.md'), 'her world line');
  await writeFile(join(root, 'sessions', 'history.jsonl'), 'original session events');
  await writeFile(join(contents, 'package.json'), JSON.stringify({ name, version: '0.6.0', main: 'lib/index.js' }));
  if (compiled) {
    await mkdir(join(contents, 'lib'));
    await writeFile(join(contents, 'lib', 'index.js'), 'export const version = "0.6.0";');
  }
  const archive = join(root, 'new package.tgz');
  await command('tar', ['-czf', 'new package.tgz', '-C', 'input', 'package'], { cwd: root });
  const options = { profile, archive, pnpm: join(root, 'pnpm.mjs') };
  await writeFile(options.pnpm, '');
  const runner = async (file, args, settings) => {
    if (args[0] !== options.pnpm) return command(file, args, settings);
    const updated = { ...manifest, dependencies: { ...manifest.dependencies, 'dsh-world': 'file:' + args[2].replaceAll('\\', '/') } };
    await writeFile(join(profile, 'package.json'), JSON.stringify(updated));
    await writeFile(join(profile, 'pnpm-lock.yaml'), 'new lock');
    await rm(oldPackage, { recursive: true, force: true });
    await cp(contents, oldPackage, { recursive: true });
    return { stdout: '', stderr: '' };
  };
  return { root, profile, oldPackage, options, runner, manifest };
}

const registry = 'https://registry.npmjs.org/dsh-world';
const tarball = `${registry}/-/dsh-world-0.6.0.tgz`;
function npmRelease(bytes, dist = {}, version = '0.6.0') {
  return { name: 'dsh-world', version, dist: { tarball, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`, ...dist } };
}

test('updater downloads from npm by default or by exact version, keeping the verified archive for rollback', async t => {
  for (const version of [undefined, '0.6.0']) {
    await t.test(version ?? 'latest', async t => {
      const f = await fixture(t);
      const bytes = await readFile(f.options.archive);
      const { updateWorld } = await import('../scripts/update-world.mjs');
      const { archive, ...options } = f.options;
      const calls = [];
      let downloaded;
      const result = await updateWorld({ ...options, version }, {
        processes: async () => [], log() {},
        fetch: async (url, init) => {
          calls.push(url);
          assert.equal(init.redirect, 'error');
          return url === tarball ? new Response(bytes) : Response.json(npmRelease(bytes));
        },
        run: async (file, args, settings) => {
          if (file === 'tar' && args[0] === '-tzf') downloaded = join(settings.cwd, args[1]);
          return f.runner(file, args, settings);
        },
      });
      assert.deepEqual(calls, [`${registry}/${version ?? 'latest'}`, tarball]);
      assert.equal(result.version, '0.6.0');
      assert.deepEqual(await readFile(result.archive), bytes);
      assert.notEqual(downloaded, result.archive);
      await assert.rejects(lstat(downloaded), { code: 'ENOENT' });
      assert.equal(await readFile(join(result.backup, 'profile', 'node_modules', 'dsh-world', 'index.js'), 'utf8'), 'old implementation');
    });
  }
});

test('npm failures leave the original profile untouched and do not leave a lock or backup', async t => {
  const cases = [
    ['unavailable', (_bytes) => new Response(null, { status: 503 }), /npm.*503/i, 1],
    ['incorrect tarball location', bytes => Response.json(npmRelease(bytes, { tarball: 'https://registry.npmjs.org/other/-/other.tgz' })), /invalid.*npm|npm.*tarball/i, 1],
    ['missing integrity', bytes => Response.json(npmRelease(bytes, { integrity: undefined })), /integrity/i, 1],
    ['latest would downgrade', bytes => Response.json(npmRelease(bytes, { tarball: `${registry}/-/dsh-world-0.5.6.tgz` }, '0.5.6')), /older/i, 1],
    ['corrupt download', bytes => Response.json(npmRelease(bytes)), /integrity/i, 2],
    ['different package version', bytes => Response.json(npmRelease(bytes, { tarball: `${registry}/-/dsh-world-0.6.1.tgz` }, '0.6.1')), /version/i, 2],
  ];
  for (const [name, metadata, message, count] of cases) {
    await t.test(name, async t => {
      const f = await fixture(t);
      const bytes = await readFile(f.options.archive);
      const { updateWorld } = await import('../scripts/update-world.mjs');
      const { archive, ...options } = f.options;
      let calls = 0;
      await assert.rejects(updateWorld(options, {
        processes: async () => [], log() {},
        fetch: async () => ++calls === 1 ? metadata(bytes) : new Response(name === 'corrupt download' ? 'truncated' : bytes),
        run: async (file, args, settings) => {
          assert.notEqual(args[0], options.pnpm, 'pnpm must not mutate the profile');
          return f.runner(file, args, settings);
        },
      }), message);
      assert.equal(calls, count);
      assert.deepEqual(JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8')), f.manifest);
      assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
      assert.deepEqual(await readdir(join(f.root, 'profiles')), ['desktop']);
      await assert.rejects(lstat(join(f.root, 'backups')), { code: 'ENOENT' });
    });
  }
});

test('the updater CLI rejects an invalid npm version or competing package sources without network access', async t => {
  const f = await fixture(t);
  const options = ['--profile', f.profile, '--pnpm', f.options.pnpm];
  await assert.rejects(command(process.execPath, [script, ...options, '--version', '^0.6.0']), /exact.*version/i);
  await assert.rejects(command(process.execPath, [script, ...options, '--package', f.options.archive, '--version', '0.6.0']), /--version.*--package|--package.*--version/);
});

test('the npm updater does not download while DSH is still running', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const { archive, ...options } = f.options;
  await assert.rejects(updateWorld(options, {
    processes: async () => ['DSH host pid 123'],
    fetch: async () => assert.fail('must not fetch while DSH is running'),
  }), /exit DSH/i);
});

test('updater backs up the profile and world data and preserves authored files and other registrations', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const result = await updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} });
  assert.equal(result.version, '0.6.0');
  assert.equal(await readFile(join(result.backup, 'profile', 'node_modules', 'dsh-world', 'index.js'), 'utf8'), 'old implementation');
  assert.equal(await readFile(join(result.backup, 'worlds', 'one', 'persona.md'), 'utf8'), 'her own persona');
  assert.equal(await readFile(join(result.backup, 'sessions', 'history.jsonl'), 'utf8'), 'original session events');
  assert.equal(await readFile(join(f.root, 'worlds', 'one', 'world-prompt.md'), 'utf8'), 'her world line');
  assert.equal(await readFile(join(f.profile, 'cordis.patch.yml'), 'utf8'), 'my original configuration');
  const installed = JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8'));
  assert.equal(installed.dependencies.other, 'link:../my-plugin');
  assert.deepEqual(installed.dsh, f.manifest.dsh);
  const savedArchive = installed.dependencies['dsh-world'].slice(5);
  assert.deepEqual(await readFile(savedArchive), await readFile(f.options.archive));
  assert.match(await readFile(join(f.oldPackage, 'lib', 'index.js'), 'utf8'), /0\.6\.0/);
  assert.equal((await readdir(join(f.root, 'profiles'))).some(name => name.endsWith('.lock')), false);
  // What the updater said stays with the backup, for when the window it ran in is gone.
  assert.match(await readFile(join(result.backup, 'update.log'), 'utf8'), /Backing up[\s\S]*Backed up the profile[\s\S]*Updated dsh-world to 0\.6\.0/);
});

test('node_modules from an older pnpm is reinstalled with DSH\'s pnpm before the add, which would otherwise refuse it', async t => {
  const f = await fixture(t);
  // pnpm 10 wrote JSON, older ones YAML; both name the pnpm that laid the folder out.
  for (const record of ['{\n  "packageManager": "pnpm@10.34.9",\n  "storeDir": "C:\\\\pnpm\\\\store\\\\v10"\n}', 'packageManager: pnpm@9.15.0\nstoreDir: /pnpm/store/v3\n']) {
    await t.test(record.slice(0, 20), async () => {
      await writeFile(join(f.profile, 'node_modules', '.modules.yaml'), record);
      const { updateWorld } = await import('../scripts/update-world.mjs');
      const calls = [];
      const result = await updateWorld(f.options, {
        processes: async () => [], log() {},
        run: async (file, args, settings) => {
          if (args[0] !== f.options.pnpm) return f.runner(file, args, settings);
          calls.push(args.slice(1, 2).join());
          if (args[1] === '--version') return { stdout: '11.28.5\n', stderr: '' };
          if (args[1] === 'install') { assert.deepEqual(args.slice(1), ['install', '--ignore-scripts', '--config.confirm-modules-purge=false']); assert.equal(settings.cwd, f.profile); return { stdout: '', stderr: '' }; }
          return f.runner(file, args, settings);
        },
      });
      assert.equal(result.version, '0.6.0');
      assert.deepEqual(calls, ['--version', 'install', 'add']);
      await writeFile(join(f.profile, 'package.json'), JSON.stringify(f.manifest));
    });
  }
});

test('a --pnpm older than the one that laid out node_modules is refused before anything is backed up', async t => {
  const f = await fixture(t);
  await writeFile(join(f.profile, 'node_modules', '.modules.yaml'), '{ "packageManager": "pnpm@11.28.5" }');
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => args[0] === f.options.pnpm ? (args[1] === '--version' ? { stdout: '10.34.9\n', stderr: '' } : assert.fail('nothing is installed')) : f.runner(file, args, settings),
  }), /installed by pnpm 11, but --pnpm is pnpm 10.*DSH you run now/);
  assert.equal((await readdir(f.root)).includes('backups'), false);
  assert.deepEqual(JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8')), f.manifest);
});

test('a different pnpm store triggers one relink and retry even when the pnpm major matches', async t => {
  const f = await fixture(t);
  await writeFile(join(f.profile, 'node_modules', '.modules.yaml'), 'packageManager: pnpm@11.20.0\n');
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const calls = [];
  const result = await updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      if (args[0] !== f.options.pnpm) return f.runner(file, args, settings);
      calls.push(args[1]);
      if (args[1] === '--version') return { stdout: '11.21.0\n' };
      if (args[1] === 'install') return { stdout: '' };
      if (calls.length === 2) {
        throw Object.assign(new Error('pnpm add exited with code 1'), {
          stdout: '[ERR_PNPM_UNEXPECTED_STORE] Unexpected store location',
        });
      }
      return f.runner(file, args, settings);
    },
  });
  assert.deepEqual(calls, ['--version', 'add', 'install', 'add']);
  assert.equal(result.version, '0.6.0');
  assert.match(await readFile(join(f.oldPackage, 'lib', 'index.js'), 'utf8'), /0\.6\.0/);
  assert.deepEqual(JSON.parse(await readFile(join(result.backup, 'profile', 'package.json'), 'utf8')), f.manifest);
});

test('external dsh-world links can be upgraded without writing to their source', async t => {
  for (const managed of [true, false]) {
    await t.test(managed ? 'pnpm link dependency' : 'junction registered as a bundle', async t => {
      const f = await fixture(t);
      const source = join(f.root, 'linked source');
      await cp(f.oldPackage, source, { recursive: true });
      await rm(f.oldPackage, { recursive: true });
      if (managed) {
        f.manifest.dependencies['dsh-world'] = 'link:../../linked source';
        // pnpm links a directory on Windows as a junction to its absolute path; a relative symlink needs a privilege most users lack.
        if (process.platform === 'win32') await symlink(source, f.oldPackage, 'junction');
        else await symlink('../../../linked source', f.oldPackage, 'dir');
      } else {
        delete f.manifest.dependencies['dsh-world'];
        await symlink(source, f.oldPackage, process.platform === 'win32' ? 'junction' : 'dir');
      }
      await writeFile(join(f.profile, 'package.json'), JSON.stringify(f.manifest));
      const oldTarget = await readlink(f.oldPackage);
      const { updateWorld } = await import('../scripts/update-world.mjs');
      let removed = false;
      const result = await updateWorld(f.options, {
        processes: async () => [], log() {},
        run: async (file, args, settings) => {
          if (args[0] === f.options.pnpm && args[1] === 'remove') {
            assert.equal(args[2], 'dsh-world');
            if ((await lstat(f.oldPackage).catch(() => undefined))?.isSymbolicLink()) await unlink(f.oldPackage);
            removed = true;
            return { stdout: '' };
          }
          if (args[0] === f.options.pnpm) {
            assert.equal(removed, managed);
            await assert.rejects(lstat(f.oldPackage), { code: 'ENOENT' });
          }
          return f.runner(file, args, settings);
        },
      });
      assert.equal(result.version, '0.6.0');
      assert.equal(await readlink(join(result.backup, 'profile/node_modules/dsh-world')), oldTarget);
      assert.equal(await readFile(join(source, 'index.js'), 'utf8'), 'old implementation');
    });
  }
});

test('a failed install restores the whole old profile and retains the failed profile for inspection', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      const result = await f.runner(file, args, settings);
      if (args[0] === f.options.pnpm) throw new Error('installation interrupted');
      return result;
    },
  }), /installation interrupted.*restored.*backup/is);
  assert.deepEqual(JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8')), f.manifest);
  assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
  assert.equal(await readFile(join(f.profile, 'pnpm-lock.yaml'), 'utf8'), 'old lock');
  const [backup] = await readdir(join(f.root, 'backups'));
  const failed = join(f.root, 'backups', backup, 'failed-profile');
  assert.equal(JSON.parse(await readFile(join(failed, 'node_modules', 'dsh-world', 'package.json'), 'utf8')).version, '0.6.0');
  assert.match(await readFile(join(f.root, 'backups', backup, 'update.log'), 'utf8'), /Update failed: installation interrupted[\s\S]*Old profile restored/);
});

test('unexpected changes to other profile configuration fail validation and restore the old profile', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      const result = await f.runner(file, args, settings);
      if (args[0] === f.options.pnpm) await writeFile(join(f.profile, 'cordis.patch.yml'), 'unexpected overwrite');
      return result;
    },
  }), /configuration.*restored/is);
  assert.equal(await readFile(join(f.profile, 'cordis.patch.yml'), 'utf8'), 'my original configuration');
  assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
});

test('unrelated or source-only archives are rejected before changing the profile', async t => {
  for (const [name, compiled] of [['another-package', true], ['dsh-world', false]]) {
    await t.test(`${name}, compiled=${compiled}`, async t => {
      const f = await fixture(t, name, compiled);
      const { updateWorld } = await import('../scripts/update-world.mjs');
      await assert.rejects(updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} }), /dsh-world|compiled/i);
      assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
      assert.equal((await readdir(f.root)).includes('backups'), false);
    });
  }
});

test('an active DSH process or an existing updater lock prevents installation', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, { run: f.runner, processes: async () => ['DSH host pid 123'], log() {} }), /exit DSH/i);
  await writeFile(join(f.root, 'profiles', '.dsh-world-update-desktop.lock'), 'another updater');
  await assert.rejects(updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} }), /lock/i);
  assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
});

test('a stale same-version install is rejected and restored instead of reporting success', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      const result = await f.runner(file, args, settings);
      if (args[0] === f.options.pnpm) await writeFile(join(f.oldPackage, 'lib', 'index.js'), 'export const version = "old code";');
      return result;
    },
  }), /package content.*restored/is);
  assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
});

test('a DSH restart during backup stops the update before installation', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  let checks = 0;
  await assert.rejects(updateWorld(f.options, { run: f.runner, processes: async () => ++checks === 1 ? [] : ['DSH restarted'], log() {} }), /not installed.*exit DSH/i);
  assert.equal(await readFile(join(f.oldPackage, 'index.js'), 'utf8'), 'old implementation');
});

test('the standalone updater documents required paths without loading DSH or starting an update', async () => {
  const { stdout } = await command(process.execPath, [script, '--help']);
  assert.match(stdout, /--profile/);
  assert.match(stdout, /--package/);
  assert.match(stdout, /--pnpm/);
});

test('the updater CLI also runs through a pnpm-style directory link', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-link-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const link = join(root, 'linked-scripts');
  await symlink(fileURLToPath(new URL('../scripts', import.meta.url)), link, process.platform === 'win32' ? 'junction' : 'dir');
  const { stdout } = await command(process.execPath, [join(link, 'update-world.mjs'), '--help']);
  assert.match(stdout, /--profile/);
});

test('process detection scopes desktop hosts, adapters and browsers to the data directory being updated', async () => {
  const { runningProcesses } = await import('../scripts/update-world.mjs');
  const defaultHome = join(homedir(), '.dsh');
  const home = join(tmpdir(), 'DSH [test] home');
  const other = home + '-other';
  const app = process.platform === 'win32' ? 'DeepSeek Harness.exe' : '/Applications/DeepSeek Harness';
  const adapter = 'python "/opt/dsh-world/src/ecosystem/wechat/windows/adapter.py" watch --config';
  const desktop = 'node "/opt/dsh-desktop-host/lib/index.js" "/opt/dsh"';
  const browser = path => `chrome --user-data-dir="${join(path, 'worlds', 'house', 'browser')}" --remote-debugging-port=0`;
  const samples = [
    [12001, 0, app, `"${app}"`],
    [12002, 12001, 'node', `${desktop} "${join(other, 'profiles', 'desktop')}"`],
    [12003, 12001, app, `"${app}" --type=renderer`],
    [12004, 0, 'node', `${desktop} "${join(home, 'profiles', 'desktop')}"`],
    [12005, 12004, 'python', `${adapter} "/outside/config.yaml"`],
    [12006, 0, 'python', `${adapter} "${join(other, 'worlds', 'house', 'config.yaml')}"`],
    [12007, 0, 'chrome', browser(home)],
    [12008, 12007, 'chrome', browser(home) + ' --type=renderer'],
    [12009, 0, 'chrome', browser(other)],
    [12010, 0, 'node', `${desktop} "${join(defaultHome, 'profiles', 'desktop')}"`],
    [12011, 0, 'node', `${desktop} "${join(home, 'profiles', 'test').replaceAll('\\', '/')}"`],
    [12012, 0, 'python', `${adapter} "${join(home, 'worlds', 'house', 'config.yaml')}"`],
    [12013, 0, app, `"${app}"`],
    [process.pid, 0, 'node', `${desktop} "${join(home, 'profiles', 'desktop')}"`],
    [12014, 0, 'node', `node unrelated-app.js "${join(home, 'profiles', 'web')}"`],
  ];
  const sampleProcesses = async (file, args, options) => {
    if (process.platform !== 'win32') return { stdout: samples.map(([pid, parent, , cmd]) => `${pid} ${parent} ${cmd}`).join('\n') };
    const rows = samples.map(([ProcessId, ParentProcessId, Name, CommandLine]) => ({ ProcessId, ParentProcessId, Name, CommandLine }));
    const query = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    const data = Buffer.from(JSON.stringify(rows), 'utf8').toString('base64');
    const program = `function Get-CimInstance { foreach ($row in (ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}'))))) { $row } }\n` + query;
    return command(file, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')], options);
  };
  const pids = async path => (await runningProcesses(path, sampleProcesses)).map(line => Number(line.match(/\bpid (\d+)$/)[1])).sort();
  assert.deepEqual(await pids(home), [12004, 12005, 12007, 12011, 12012]);
  assert.deepEqual(await pids(other), [12002, 12006, 12009]);
  assert.deepEqual(await pids(defaultHome), [12010, 12013]);
});

test('profile backup and restore preserve internal dependency directory links without following them', async t => {
  const f = await fixture(t);
  const target = join(f.profile, 'node_modules', '.pnpm', 'shared-dependency');
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'value.js'), 'retained dependency');
  const link = join(f.profile, 'node_modules', 'linked-dependency');
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      const result = await f.runner(file, args, settings);
      if (args[0] === f.options.pnpm) {
        await writeFile(join(target, 'value.js'), 'changed by installation');
        throw new Error('installation interrupted');
      }
      return result;
    },
  }), /installation interrupted.*restored/is);
  assert.equal(await readFile(join(link, 'value.js'), 'utf8'), 'retained dependency');
  assert.ok((await lstat(link)).isSymbolicLink());
  const [backup] = await readdir(join(f.root, 'backups'));
  const saved = join(f.root, 'backups', backup, 'profile', 'node_modules');
  assert.ok((await lstat(join(saved, 'linked-dependency'))).isSymbolicLink());
  if (process.platform === 'win32') {
    assert.equal(await realpath(join(saved, 'linked-dependency')), await realpath(join(saved, '.pnpm', 'shared-dependency')));
    assert.equal(await realpath(link), await realpath(target));
  }
});

test('a relative directory link is backed up as a junction to where it led, so the backup and a restore from it still open', async t => {
  const f = await fixture(t);
  // Like plugins linked from <DSH_HOME>/plugins: written relative, from the profile's node_modules.
  const plugin = join(f.root, 'plugins', 'companion-connector');
  await mkdir(plugin, { recursive: true });
  await writeFile(join(plugin, 'index.js'), 'the linked plugin');
  const link = join(f.profile, 'node_modules', 'companion-connector');
  try { await symlink(join('..', '..', '..', 'plugins', 'companion-connector'), link, 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('this account cannot create symbolic links'); throw error; }
  const { updateWorld } = await import('../scripts/update-world.mjs');
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      const result = await f.runner(file, args, settings);
      if (args[0] === f.options.pnpm) throw new Error('installation interrupted');
      return result;
    },
  }), /installation interrupted.*Old profile restored/is);
  assert.equal(await readFile(join(link, 'index.js'), 'utf8'), 'the linked plugin', 'the restored profile opens it');
  if (process.platform === 'win32') {
    // Copied as written, it pointed elsewhere from the backup folder and became a file link DSH could not open (EPERM).
    const [backup] = await readdir(join(f.root, 'backups'));
    const saved = join(f.root, 'backups', backup, 'profile', 'node_modules', 'companion-connector');
    assert.equal(await realpath(saved), await realpath(plugin));
    assert.equal(await readFile(join(saved, 'index.js'), 'utf8'), 'the linked plugin');
  }
});

test('a link that was already broken before the update does not stop it', async t => {
  const f = await fixture(t);
  const gone = join(f.root, 'plugins', 'removed-plugin');
  await mkdir(gone, { recursive: true });
  await symlink(gone, join(f.profile, 'node_modules', 'removed-plugin'), process.platform === 'win32' ? 'junction' : 'dir');
  await rm(gone, { recursive: true });
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const result = await updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} });
  assert.equal(result.version, '0.6.0');
});

test('backing up worlds skips disposable browser caches while preserving logins and non-browser folders', async t => {
  const f = await fixture(t);
  const world = join(f.root, 'worlds', 'one');
  await mkdir(join(world, 'browser', 'Default', 'Cache'), { recursive: true });
  await mkdir(join(world, 'browser', 'Default', 'Code Cache', 'js'), { recursive: true });
  await mkdir(join(world, 'browser', 'Default', 'Service Worker', 'CacheStorage'), { recursive: true });
  await mkdir(join(world, 'browser', 'Default', 'Service Worker', 'Database'), { recursive: true });
  await mkdir(join(world, 'browser', 'component_crx_cache'), { recursive: true });
  await mkdir(join(world, 'room', 'Cache'), { recursive: true });
  await writeFile(join(world, 'browser', 'Default', 'Cache', 'data_0'), 'http cache');
  await writeFile(join(world, 'browser', 'Default', 'Code Cache', 'js', 'chunk.bin'), 'js cache');
  await writeFile(join(world, 'browser', 'Default', 'Service Worker', 'CacheStorage', 'entry'), 'sw cache');
  await writeFile(join(world, 'browser', 'component_crx_cache', 'comp.crx'), 'crx cache');
  await writeFile(join(world, 'browser', 'Default', 'Cookies'), 'her login cookie');
  await writeFile(join(world, 'browser', 'Default', 'Service Worker', 'Database', 'db'), 'sw state');
  await writeFile(join(world, 'room', 'Cache', 'note.txt'), 'not browser cache');
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const result = await updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} });
  for (const skipped of [
    join(result.backup, 'worlds', 'one', 'browser', 'Default', 'Cache'),
    join(result.backup, 'worlds', 'one', 'browser', 'Default', 'Code Cache'),
    join(result.backup, 'worlds', 'one', 'browser', 'Default', 'Service Worker', 'CacheStorage'),
    join(result.backup, 'worlds', 'one', 'browser', 'component_crx_cache'),
  ]) {
    await assert.rejects(lstat(skipped), { code: 'ENOENT' });
  }
  assert.equal(await readFile(join(result.backup, 'worlds', 'one', 'browser', 'Default', 'Cookies'), 'utf8'), 'her login cookie');
  assert.equal(await readFile(join(result.backup, 'worlds', 'one', 'browser', 'Default', 'Service Worker', 'Database', 'db'), 'utf8'), 'sw state');
  assert.equal(await readFile(join(result.backup, 'worlds', 'one', 'room', 'Cache', 'note.txt'), 'utf8'), 'not browser cache');
  assert.equal(await readFile(join(world, 'browser', 'Default', 'Cache', 'data_0'), 'utf8'), 'http cache');
});

test('a successful update removes unreferenced old backups of this profile without touching external links or other profiles', async t => {
  const f = await fixture(t);
  const external = join(f.root, 'plugins', 'linked-plugin');
  await mkdir(external, { recursive: true });
  await writeFile(join(external, 'index.js'), 'external plugin intact');
  await symlink(external, join(f.profile, 'node_modules', 'linked-plugin'), process.platform === 'win32' ? 'junction' : 'dir');
  f.manifest.dependencies['linked-plugin'] = 'link:../../plugins/linked-plugin';
  await writeFile(join(f.profile, 'package.json'), JSON.stringify(f.manifest));

  const { updateWorld } = await import('../scripts/update-world.mjs');
  const first = await updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} });
  const backupsDir = join(f.root, 'backups');
  const firstName = basename(first.backup);
  const installed = JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8'));
  installed.dependencies['dsh-world'] = 'file:' + relative(f.profile, first.archive).replaceAll('\\', '/');
  await writeFile(join(f.profile, 'package.json'), JSON.stringify(installed));

  // Seed: an aborted backup of this profile, a sibling profile with a prefix-sharing name, a manual folder,
  // and a backup still referenced by another profile.
  const crashed = join(backupsDir, 'dsh-world-desktop-crashed');
  await mkdir(crashed, { recursive: true });
  const otherProfile = join(f.root, 'profiles', 'desktop-2');
  await mkdir(otherProfile, { recursive: true });
  const otherBackup = join(backupsDir, 'dsh-world-desktop-2-keep');
  await mkdir(otherBackup, { recursive: true });
  await writeFile(join(otherBackup, 'manifest.json'), JSON.stringify({ profile: await realpath(otherProfile) }));
  const otherCrashed = join(backupsDir, 'dsh-world-desktop-2-crashed');
  await mkdir(otherCrashed, { recursive: true });
  const manual = join(backupsDir, 'manual-snapshot');
  await mkdir(manual, { recursive: true });
  const shared = join(backupsDir, 'dsh-world-desktop-shared');
  await mkdir(join(shared, 'packages'), { recursive: true });
  await writeFile(join(shared, 'manifest.json'), JSON.stringify({ profile: f.profile }));
  await writeFile(join(shared, 'packages', 'dsh-world-0.5.0.tgz'), 'shared archive');
  await writeFile(join(otherProfile, 'package.json'), JSON.stringify({
    name: 'other-profile',
    dependencies: { 'dsh-world': 'file:../../backups/dsh-world-desktop-shared/packages/dsh-world-0.5.0.tgz' },
  }));

  const nextDir = join(f.root, 'input2', 'package');
  await mkdir(join(nextDir, 'lib'), { recursive: true });
  await writeFile(join(nextDir, 'package.json'), JSON.stringify({ name: 'dsh-world', version: '0.6.1', main: 'lib/index.js' }));
  await writeFile(join(nextDir, 'lib', 'index.js'), 'export const version = "0.6.1";');
  const nextArchive = join(f.root, 'next package.tgz');
  await command('tar', ['-czf', 'next package.tgz', '-C', 'input2', 'package'], { cwd: f.root });

  const upgrade = () => updateWorld({ ...f.options, archive: nextArchive }, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      if (args[0] !== f.options.pnpm) return command(file, args, settings);
      const current = JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8'));
      const updated = { ...current, dependencies: { ...current.dependencies, 'dsh-world': 'file:' + args[2].replaceAll('\\', '/') } };
      await writeFile(join(f.profile, 'package.json'), JSON.stringify(updated));
      await rm(f.oldPackage, { recursive: true, force: true });
      await cp(nextDir, f.oldPackage, { recursive: true });
      return { stdout: '', stderr: '' };
    },
  });
  const second = await upgrade();
  const secondName = basename(second.backup);
  const remaining = new Set(await readdir(backupsDir));
  const previous = JSON.parse(await readFile(join(second.backup, 'profile', 'package.json'), 'utf8'));
  const reference = resolve(f.profile, previous.dependencies['dsh-world'].slice(5));
  assert.equal(reference, first.archive);
  assert.deepEqual(await readFile(reference), await readFile(f.options.archive), 'the rollback snapshot can still read its archive');
  assert.ok(remaining.has(firstName), 'previous backup is still needed by the latest rollback snapshot');
  assert.equal(remaining.has('dsh-world-desktop-crashed'), false, 'incomplete old backup of this profile is cleaned up');
  assert.deepEqual(
    [...remaining].sort(),
    ['dsh-world-desktop-2-crashed', 'dsh-world-desktop-2-keep', 'dsh-world-desktop-shared', 'manual-snapshot', firstName, secondName].sort(),
  );
  assert.equal(await readFile(join(external, 'index.js'), 'utf8'), 'external plugin intact', 'junction target in deleted backup is untouched');
  assert.match(await readFile(join(second.backup, 'update.log'), 'utf8'), /Removed 1 old backup\(s\): dsh-world-desktop-crashed/);

  const third = await upgrade();
  await assert.rejects(lstat(first.backup), { code: 'ENOENT' }, 'the superseded archive is no longer needed');
  assert.deepEqual(await readFile(second.archive), await readFile(nextArchive));
  const previousAfterThird = JSON.parse(await readFile(join(third.backup, 'profile', 'package.json'), 'utf8'));
  assert.equal(resolve(f.profile, previousAfterThird.dependencies['dsh-world'].slice(5)), second.archive);
});

test('a successful update skips cleanup if it cannot read the newest rollback manifest', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const first = await updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} });
  const second = await updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      if (args[0] === f.options.pnpm) {
        const backup = resolve(args[2], '..', '..');
        await writeFile(join(backup, 'profile', 'package.json'), '{broken');
      }
      return f.runner(file, args, settings);
    },
  });
  assert.deepEqual(await readFile(first.archive), await readFile(f.options.archive));
  assert.match(await readFile(join(second.backup, 'update.log'), 'utf8'), /Warning: old backup cleanup failed/);
});

test('a failed update keeps all existing backups so the restored profile still resolves its archive', async t => {
  const f = await fixture(t);
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const first = await updateWorld(f.options, { run: f.runner, processes: async () => [], log() {} });
  await assert.rejects(updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      const result = await f.runner(file, args, settings);
      if (args[0] === f.options.pnpm) throw new Error('installation interrupted');
      return result;
    },
  }), /installation interrupted.*restored/is);
  const backups = await readdir(join(f.root, 'backups'));
  assert.equal(backups.length, 2);
  assert.ok(backups.includes(basename(first.backup)));
  const installed = JSON.parse(await readFile(join(f.profile, 'package.json'), 'utf8'));
  assert.equal(resolve(f.profile, installed.dependencies['dsh-world'].slice(5)), first.archive);
  assert.deepEqual(await readFile(first.archive), await readFile(f.options.archive));
});

test('updater skips shared worlds/.senses runtimes, bypasses minimumReleaseAge, and allows dsh-world-core to update', async t => {
  const f = await fixture(t);
  // Seed shared .senses weights/venv and direct dsh-world-core dependency.
  await mkdir(join(f.root, 'worlds', '.senses', 'cfc', 'weights'), { recursive: true });
  await writeFile(join(f.root, 'worlds', '.senses', 'cfc', 'weights', 'va_cfc_v4_weights.json'), '{"big":true}');
  const coreDir = join(f.profile, 'node_modules', 'dsh-world-core');
  await mkdir(coreDir, { recursive: true });
  await writeFile(join(coreDir, 'index.js'), 'old core');
  f.manifest.dependencies['dsh-world-core'] = '0.5.7';
  await writeFile(join(f.profile, 'package.json'), JSON.stringify(f.manifest));

  const addArgs = [];
  const { updateWorld } = await import('../scripts/update-world.mjs');
  const result = await updateWorld(f.options, {
    processes: async () => [], log() {},
    run: async (file, args, settings) => {
      if (args[0] === f.options.pnpm && args[1] === 'add') {
        addArgs.push(...args.slice(1));
        await writeFile(join(coreDir, 'index.js'), 'new core 0.6.0');
      }
      return f.runner(file, args, settings);
    },
  });
  assert.equal(result.version, '0.6.0');
  assert.ok(addArgs.includes('--config.minimum-release-age=0'), 'pnpm add must bypass minimumReleaseAge for freshly published dsh-world-core');
  await assert.rejects(lstat(join(result.backup, 'worlds', '.senses')), { code: 'ENOENT' }, 'shared .senses runtime must not be copied into backups');
  assert.equal(await readFile(join(f.root, 'worlds', '.senses', 'cfc', 'weights', 'va_cfc_v4_weights.json'), 'utf8'), '{"big":true}');
  assert.equal(await readFile(join(coreDir, 'index.js'), 'utf8'), 'new core 0.6.0');
});

test('runningProcesses detects DSH 0.3 bin.js and CLI dsh web while ignoring updater and .dsh paths', async t => {
  const { runningProcesses } = await import('../scripts/update-world.mjs');
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-proc-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const windows = process.platform === 'win32';
  const rows = [
    { ProcessId: 101, ParentProcessId: 1, Name: 'node.exe', CommandLine: `node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js web --home ${join(home, 'profiles', 'web')}` },
    { ProcessId: 102, ParentProcessId: 1, Name: 'node.exe', CommandLine: `node /usr/local/bin/dsh web --home ${join(home, 'profiles', 'web')}` },
    { ProcessId: 103, ParentProcessId: 1, Name: 'node.exe', CommandLine: `node scripts/update-world.mjs --profile ${join(home, 'profiles', 'web')}` },
    { ProcessId: 104, ParentProcessId: 1, Name: 'node.exe', CommandLine: `node /usr/local/bin/dsh web --home /other/profiles/web` },
  ];
  const fakeRun = async () => ({
    stdout: windows
      ? JSON.stringify(rows)
      : rows.map(r => `${r.ProcessId} ${r.ParentProcessId} ${r.CommandLine}`).join('\n'),
  });
  const active = await runningProcesses(home, fakeRun);
  assert.equal(active.length, 2, active.join(', '));
  assert.ok(active.some(s => s.includes('101')));
  assert.ok(active.some(s => s.includes('102')));
});

test('pnpm deduplicating nested node_modules inside another plugin succeeds, while changing its own files rolls back (#247)', async t => {
  const seed = async f => {
    const pluginDir = join(f.profile, 'node_modules', '@deepseek-ai', 'dsh-dingtalk');
    const nestedPeer = join(pluginDir, 'node_modules', '@deepseek-ai', 'schemastery');
    await mkdir(nestedPeer, { recursive: true });
    await writeFile(join(pluginDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-dingtalk', version: '0.4.0-rc.1' }));
    await writeFile(join(pluginDir, 'index.js'), 'dingtalk plugin');
    await writeFile(join(nestedPeer, 'index.js'), 'nested schemastery 3.21.0');
    f.manifest.dependencies['@deepseek-ai/dsh-dingtalk'] = '0.4.0-rc.1';
    await writeFile(join(f.profile, 'package.json'), JSON.stringify(f.manifest));
    return { pluginDir, nestedPeer };
  };

  await t.test('nested node_modules removed by dedup passes', async t => {
    const f = await fixture(t);
    const { pluginDir, nestedPeer } = await seed(f);
    const { updateWorld } = await import('../scripts/update-world.mjs');
    const result = await updateWorld(f.options, {
      processes: async () => [], log() {},
      run: async (file, args, settings) => {
        const res = await f.runner(file, args, settings);
        if (args[0] === f.options.pnpm) await rm(join(pluginDir, 'node_modules'), { recursive: true, force: true });
        return res;
      },
    });
    assert.equal(result.version, '0.6.0');
    assert.equal(await readFile(join(pluginDir, 'index.js'), 'utf8'), 'dingtalk plugin');
    await assert.rejects(lstat(nestedPeer), { code: 'ENOENT' });
  });

  await t.test('changing the plugin\'s own file still rolls back', async t => {
    const f = await fixture(t);
    const { pluginDir } = await seed(f);
    const { updateWorld } = await import('../scripts/update-world.mjs');
    await assert.rejects(updateWorld(f.options, {
      processes: async () => [], log() {},
      run: async (file, args, settings) => {
        const res = await f.runner(file, args, settings);
        if (args[0] === f.options.pnpm) await writeFile(join(pluginDir, 'index.js'), 'tampered');
        return res;
      },
    }), /Protected configuration or world files changed.*dsh-dingtalk.*restored/is);
    assert.equal(await readFile(join(pluginDir, 'index.js'), 'utf8'), 'dingtalk plugin');
  });
});
