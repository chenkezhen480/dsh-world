import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserMessage, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { Faults } from '../src/faults.ts';
import { createSenses } from '../src/senses/index.ts';
import { createListenModule } from '../src/senses/listen_song/index.ts';
import { createAudioBackend, type Run } from '../src/senses/listen_song/backend.ts';
import { createWorldSwitch } from '../src/worldSwitch.ts';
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

test('listen tools normalize window: 0 and full-track end: 0 while preserving start: 0 and rejecting invalid ranges', async t => {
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
  const tools = mod.tools();
  const scan = tools.find(tool => tool.name === 'listen_scan')!;
  const view = tools.find(tool => tool.name === 'listen_view')!;
  const ctx = { signal: new AbortController().signal } as never;

  // listen_scan: window: 0 -> default 10; normal 5 preserved; null blocked by dsh-tools schema; negative rejected before python
  await scan.execute({ path: 'song.wav', window: 0 }, ctx);
  await scan.execute({ path: 'song.wav', window: 5 }, ctx);
  const blocksArgs = invocations.filter(args => args[0]!.endsWith('blocks.py')).map(args => args[2]);
  assert.deepEqual(blocksArgs, ['10', '5']);
  const countBeforeErr = invocations.length;
  await assert.rejects(() => scan.execute({ path: 'song.wav', window: null as never }, ctx), /must be a number/);
  await assert.rejects(() => scan.execute({ path: 'song.wav', window: -1 }, ctx), /window 必须大于零/);
  await assert.rejects(() => scan.execute({ path: null as never }, ctx), /must be a string/);
  assert.equal(invocations.length, countBeforeErr);

  // listen_view: start: 0 preserved, start: 0 + end: 0 -> full track; start > 0 + end: 0 stays rejected!
  invocations.length = 0;
  await view.execute({ path: 'song.wav' }, ctx);
  await view.execute({ path: 'song.wav', start: 0 }, ctx);
  await view.execute({ path: 'song.wav', start: 0, end: 0 }, ctx);
  await view.execute({ path: 'song.wav', end: 0 }, ctx);
  await view.execute({ path: 'song.wav', start: 0, end: 15 }, ctx);
  assert.deepEqual(
    invocations.map(args => args.slice(4)),
    [
      ['--start', '0'],
      ['--start', '0'],
      ['--start', '0'],
      ['--start', '0'],
      ['--start', '0', '--end', '15'],
    ],
  );
  const viewCount = invocations.length;
  for (const bad of [{ start: 10, end: 0 }, { start: 10, end: 5 }, { start: 10, end: 10 }, { start: -1 }, { start: 0, end: -2 }]) {
    await assert.rejects(() => view.execute({ path: 'song.wav', ...bad }, ctx), /0 <= start < end/);
  }
  assert.equal(invocations.length, viewCount, 'invalid intervals must reject without running python');
});

test('listen tools normalize window: 0 and full-track end: 0 through real DSH tool dispatch', async t => {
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
    return textResponse('听完了');
  });
  for (const tool of mod.tools()) cleanup.push(ctx.tools.register(tool));
  const agent = (await ctx.agents.create({ sessionId: SessionId('listen-dsh-dispatch'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '听下歌' }] }));
  await agent.whenIdle();

  assert.equal(errors.length, 0);
  const results = agent.session.snapshotEvents().filter(e => e.type === 'tool/result');
  assert.equal(results.length, 4);
  const msgText = (idx: number) => results[idx]!.data.message.content.map(b => b.type === 'text' ? b.text : '').join('');
  assert.equal(results[0]!.data.message.isError, false);
  assert.equal(results[1]!.data.message.isError, false);
  assert.equal(invocations.filter(args => args[0]!.endsWith('blocks.py'))[0]![2], '10');
  assert.deepEqual(invocations.filter(args => !args[0]!.endsWith('blocks.py') && !args[0]!.endsWith('basic.py')).map(args => args.slice(4)), [['--start', '0']]);
  assert.equal(results[2]!.data.message.isError, true);
  assert.match(msgText(2), /0 <= start < end/);
  assert.equal(results[3]!.data.message.isError, true);
  assert.match(msgText(3), /must be a number/);
});
