import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Faults } from '../src/faults.ts';
import { createSenses } from '../src/senses/index.ts';
import { createAudioBackend, type Run } from '../src/senses/listen_song/backend.ts';
import { createWorldSwitch } from '../src/worldSwitch.ts';

async function fixture() {
  const worldDir = await mkdtemp(join(tmpdir(), 'dsh-listen-'));
  const roomDir = join(worldDir, 'room');
  await mkdir(roomDir);
  await writeFile(join(roomDir, 'song.wav'), 'audio fixture');
  return { worldDir, roomDir, close: () => rm(worldDir, { recursive: true, force: true }) };
}
test('listen tools follow the switch and a successful dependency probe', async t => {
  const f = await fixture(); t.after(f.close);
  const faults = new Faults();
  let enabled = false, fail = false, calls = 0;
  const run: Run = async () => { calls++; if (fail) throw new Error('python unavailable'); return ''; };
  const senses = createSenses({ ...f, faults, enabled: () => enabled, run });
  await senses.start();
  assert.equal(calls, 0);
  enabled = true; fail = true;
  await senses.start();
  assert.equal(senses.tools().length, 0);
  assert.match(faults.list().join(' '), /python unavailable/);
  fail = false;
  await senses.start();
  assert.deepEqual(senses.tools().map(tool => tool.name), ['listen_scan', 'listen_view']);
  assert.equal(senses.status().running, true);
  assert.equal(faults.list().length, 0);
  enabled = false; senses.stop();
  assert.deepEqual(senses.tools(), []);
  assert.equal(senses.status().running, false);
});
test('stopping while probing cancels it and cannot publish a stale tool group', async t => {
  const f = await fixture(); t.after(f.close);
  let signal: AbortSignal | undefined;
  let finish!: (value: string) => void;
  const run: Run = (_cmd, _args, active) => { active.throwIfAborted(); signal = active; return new Promise(resolve => { finish = resolve; }); };
  const senses = createSenses({ ...f, faults: new Faults(), enabled: () => true, run });
  const pending = senses.start();
  senses.stop();
  assert.equal(signal?.aborted, true);
  finish('');
  await pending;
  assert.equal(senses.status().running, false);
  assert.deepEqual(senses.tools(), []);
});
test('audio reports use unique directories and refuse input outside the permitted music roots', async t => {
  const f = await fixture(); t.after(f.close);
  const other = join(f.worldDir, 'outside.wav'); await writeFile(other, 'outside');
  const calls: string[][] = [];
  const run: Run = async (_cmd, args) => {
    calls.push(args);
    const output = args[args.indexOf('--json') + 1];
    await writeFile(output, '{}');
    return 'measurement';
  };
  const backend = createAudioBackend({ ...f, run });
  const signal = new AbortController().signal;
  await assert.rejects(backend.scan(other, 10, signal), /不在/);
  assert.equal(calls.length, 0);
  const first = await backend.scan('song.wav', 10, signal);
  const second = await backend.scan('song.wav', 10, signal);
  assert.notEqual(first, second);
  assert.match(first, /report.json/);
  const reportPath = first.split('\n').find(line => line.startsWith('报告：'))!.slice(3);
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(report.input.path, await realpath(join(f.roomDir, 'song.wav')));
  assert.equal(report.input.sha256.length, 64);
  assert.equal(report.artifacts.length, 2);
  assert.equal(await readFile(join(f.roomDir, 'song.wav'), 'utf8'), 'audio fixture');
});
test('listen is off by default, persists per world, and can be turned off', async t => {
  const f = await fixture(); t.after(f.close);
  const power = createWorldSwitch(f.worldDir);
  assert.equal(power.listenEnabled(), false);
  power.setModules({ listen: true });
  assert.equal(createWorldSwitch(f.worldDir).listenEnabled(), true);
  power.setModules({ listen: false });
  assert.equal(createWorldSwitch(f.worldDir).listenEnabled(), false);
});
