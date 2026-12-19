import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { Faults } from 'dsh-world-core/internal/faults';
import { prepareListen } from '../src/senses/listen_song/prepare.ts';
import { sharedCfcPaths } from 'dsh-world-core/internal/senses/cfc/env';
import { createSenses } from '../src/senses/index.ts';
import { createListenModule } from '../src/senses/listen_song/index.ts';
import { createAudioBackend, type Run } from '../src/senses/listen_song/backend.ts';
import { createWorldSwitch } from 'dsh-world-core/internal/worldSwitch';
import { hostFixture, textResponse } from './hostFixture.ts';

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
test('external listening loads on demand, stays offline by default and retries a missing adapter', async t => {
  const f = await fixture(); t.after(f.close);
  const faults = new Faults();
  let enabled = false, loads = 0, instances = 0, offline: boolean | undefined;
  const senses = createSenses({ ...f, faults, enabled: () => enabled, config: { adapter: 'dsh-listen' } }, async () => {
    if (++loads === 1) throw new Error('missing adapter');
    return { createListenModule(opts) {
      instances++; offline = opts.config?.offline;
      return createListenModule({ ...opts, run: async () => '' });
    } };
  });
  await senses.start(); assert.equal(loads, 0);
  enabled = true; await senses.start();
  assert.match(faults.list().join(' '), /missing adapter/);
  assert.deepEqual(senses.tools(), []);
  const first = senses.start(); assert.equal(first, senses.start()); await first;
  assert.equal(offline, true); assert.equal(instances, 1); assert.equal(loads, 2);
  assert.ok(senses.status().running); assert.deepEqual(faults.list(), []);
  senses.stop(); assert.deepEqual(senses.tools(), []);
});

test('a late external import cannot publish tools or clear a newer activation', async t => {
  const f = await fixture(); t.after(f.close);
  let release!: () => void, calls = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const senses = createSenses({ ...f, faults: new Faults(), enabled: () => true,
    config: { adapter: 'dsh-listen', offline: false }, run: async () => '' }, async () => {
    if (++calls === 1) await gate;
    return { createListenModule(opts) { assert.equal(opts.config?.offline, false); return createListenModule(opts); } };
  });
  const slow = senses.start(); senses.stop(); await senses.start();
  assert.ok(senses.status().running); const revision = senses.revision();
  release(); await slow; assert.equal(senses.revision(), revision);
  assert.deepEqual(senses.tools().map(t => t.name), ['listen_scan', 'listen_view']);
  senses.stop();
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

test('listen tools reject zero window and end; omission and zero start stay valid', async t => {
  const f = await fixture(); t.after(f.close);
  const invocations: string[][] = [];
  const run: Run = async (_cmd, args) => {
    invocations.push(args);
    const jsonFlag = args.indexOf('--json');
    if (jsonFlag >= 0) await writeFile(args[jsonFlag + 1]!, '{}');
    const outFlag = args.indexOf('--out');
    if (outFlag >= 0) {
      for (const name of ['spectrogram.png', 'deviation.png', 'per_second.tsv', '摘要.md']) {
        await writeFile(join(args[outFlag + 1]!, name), 'data');
      }
    }
    return 'ok';
  };
  const mod = createListenModule({ ...f, run });
  let step = 0;
  async function* call(name: string, args: object): AsyncIterable<StreamChunk> {
    const id = ToolCallId(`${name}-${step}`);
    const block = { type: 'tool-call' as const, id, name, arguments: JSON.stringify(args) };
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: block.arguments };
    yield { type: 'block-end', index: 0, block };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }
  const { ctx, cleanup, errors } = await hostFixture(t, () => {
    const idx = step++;
    if (idx === 0) return call('listen_scan', { path: 'song.wav', window: 0 });
    if (idx === 1) return call('listen_view', { path: 'song.wav', start: 0, end: 0 });
    if (idx === 2) return call('listen_view', { path: 'song.wav', start: 10, end: 0 });
    if (idx === 3) return call('listen_scan', { path: 'song.wav', window: null });
    if (idx === 4) return call('listen_scan', { path: 'song.wav' });
    if (idx === 5) return call('listen_view', { path: 'song.wav', start: 0 });
    return textResponse('听完了');
  });
  for (const tool of mod.tools()) cleanup.push(ctx.tools.register(tool));
  const agent = (await ctx.agents.create({ sessionId: SessionId('listen-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '听下歌' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 6);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, true);
  assert.match(msgText(0), /省略 window/);
  assert.equal(results[1]!.data.message.isError, true);
  assert.match(msgText(1), /省略 end/);
  assert.equal(results[4]!.data.message.isError, false);
  assert.equal(results[5]!.data.message.isError, false);
  assert.equal(invocations.filter(args => args[0]!.endsWith('blocks.py'))[0]![2], '10');
  assert.deepEqual(invocations.filter(args => !args[0]!.endsWith('blocks.py') && !args[0]!.endsWith('basic.py')).map(args => args.slice(4)), [['--start', '0']]);
  assert.equal(results[2]!.data.message.isError, true);
  assert.match(msgText(2), /0 <= start < end/);
  assert.equal(results[3]!.data.message.isError, true);
  assert.match(msgText(3), /must be a number/);
});

test('missing librosa stays offline until consent, then the managed environment is probed and reused', async t => {
  const f = await fixture(); t.after(f.close);
  const paths = sharedCfcPaths(join(f.worldDir, 'senses', 'listen-env'));
  const binary = join(f.worldDir, 'ffmpeg-bundled');
  const faults = new Faults();
  const commands: string[][] = [];
  const run: Run = async (cmd, args) => {
    if (cmd === 'broken') throw new Error("No module named 'librosa'");
    if (cmd === 'missing-ffmpeg') throw new Error('missing');
    if (cmd === 'uv') {
      commands.push(args);
      if (args[0] === 'pip') {
        await mkdir(join(paths.venvPython, '..'), { recursive: true });
        await writeFile(paths.venvPython, 'fixture');
      }
    } else if (cmd === paths.venvPython) {
      if (args[1].includes('imageio_ffmpeg')) return binary;
    } else assert.equal(cmd, binary);
    return '';
  };
  const senses = createSenses({ ...f, config: { python: 'broken', ffmpeg: 'missing-ffmpeg' }, run, enabled: () => true, faults });
  await senses.start(); await senses.start();
  assert.match(faults.list().join(), /librosa/); assert.equal(commands.length, 0);
  const task = senses.install((dir, signal) => prepareListen(dir, signal, run, async () => 'uv'));
  assert.throws(() => senses.install());
  await task;
  assert.equal(commands.length, 2); assert.ok(commands[1].includes(paths.venvPython));
  assert.ok(senses.status().running); assert.deepEqual(faults.list(), []);
  senses.stop(); await senses.start(); assert.ok(senses.status().running); assert.equal(commands.length, 2);
});

test('failed, cancelled or unverified installation never publishes tools', async t => {
  const f = await fixture(); t.after(f.close);
  const faults = new Faults();
  const deps = { ...f, enabled: () => true, faults, run: async () => { throw new Error('missing'); } };
  const senses = createSenses(deps);
  await senses.start();
  await senses.install(async () => { throw new Error('download failed'); });
  assert.match(faults.list().join(), /download failed/);
  await senses.install(async () => {});
  assert.equal(senses.tools().length, 0); assert.match(faults.list().join(), /missing/);
  const job = senses.install(async (_, signal) => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve())));
  senses.stop(); await job;
  assert.deepEqual(faults.list(), []); assert.equal(senses.tools().length, 0);
  assert.throws(() => createSenses({ ...deps, enabled: () => false }).install());
  assert.throws(() => createSenses({ ...deps, config: { adapter: 'dsh-listen' } }).install());
});
