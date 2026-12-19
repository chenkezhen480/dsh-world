import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createQwenEmbedding } from '../../../../packages/core/src/cfc/embedding.ts';
import { createCfcSdk } from '../../../../packages/core/src/cfc/sdk.ts';
import { parseRole, scoreFeeling } from '../../../../packages/core/src/cfc/turn.ts';

const lab = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(lab, '../../../..');
const live = process.argv.includes('--live');
const key = process.env.DEEPSEEK_API_KEY;
delete process.env.DEEPSEEK_API_KEY;
const model = 'deepseek-flash';
const image = process.env.LAB_IMAGE ?? 'dsh-world-test:dsh-0.3.0-rc.2';
const weights = resolve(process.env.DSH_CFC_WEIGHTS_DIR ?? join(root, '../VA-CFC/v4_1/weights'));
const sdk = createCfcSdk(undefined, undefined, weights);
const shared = join(homedir(), '.dsh/worlds/.senses/cfc');
const worker = createQwenEmbedding({
  modelPath: process.env.QWEN_MODEL ?? join(shared, 'models/Qwen3-Embedding-0.6B'),
  pythonPath: process.env.QWEN_PYTHON ?? join(shared, process.platform === 'win32' ? 'venv/Scripts/python.exe' : 'venv/bin/python'),
  timeoutMs: 150_000,
});
const scoring = {
  ...sdk, embedPair: (prev, curr) => worker.embedPair(prev, curr, sdk.head.formatForEmbedding.bind(sdk.head)),
};
const file = join(lab, 'calls.jsonl');
const digest = data => createHash('sha256').update(data).digest('hex');
const ledger = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
const cache = new Map(ledger.filter(r => r.value && !r.pilot).map(r => [r.id, r]));
const append = row => {
  appendFileSync(file, JSON.stringify(row) + '\n');
  ledger.push(row);
};
const cap = 90;
let attempts = ledger.filter(r => r.attempt).length;
let used = 0;

async function validate(kind, data, input) {
  if (kind === 'judge') {
    assert.deepEqual(Object.keys(data).sort(), ['one', 'two']);
    for (const group of Object.values(data)) await validate('ratings', group);
    return data;
  }
  if (kind === 'ratings') {
    assert.deepEqual(Object.keys(data).sort(), ['X', 'Y', 'Z']);
    for (const score of Object.values(data)) {
      assert.deepEqual(Object.keys(score).sort(), ['acted', 'fit', 'natural', 'note']);
      for (const n of [score.natural, score.fit]) assert(Number.isInteger(n) && n >= 1 && n <= 5);
      assert(Array.isArray(score.acted) && score.acted.every(n => n === 1 || n === 2));
      assert.equal(new Set(score.acted).size, score.acted.length);
      assert.equal(typeof score.note, 'string');
    }
    return data;
  }
  if (kind === 'reply') {
    assert(typeof data === 'string' && data.trim());
    return { reply: data.trim() };
  }
  assert(['pre', 'post'].includes(kind));
  if (kind === 'pre') assert(typeof data.focus === 'string' && input.includes(data.focus));
  const { innerVoice, expectsReply } = parseRole({
    reply: 'ok', innerVoice: data.innerVoice, expectsReply: kind === 'post' ? data.expectsReply : false,
  });
  const { pulse } = await scoreFeeling(scoring, input, innerVoice);
  if (kind === 'post') return { pulse, observedWait: expectsReply };
  const chars = [...data.focus];
  return { pulse, focus: chars.slice(0, 12).join(''), ...(chars.length > 12 && { clipped: true }) };
}

async function answer({ id, kind, messages, input }) {
  const body = JSON.stringify({
    model, messages, temperature: kind === 'judge' ? 0 : 0.7, thinking: { type: 'disabled' },
    ...(kind !== 'reply' && { response_format: { type: 'json_object' } }), max_tokens: kind === 'judge' ? 1500 : 320,
  });
  const hash = digest(body);
  used++;
  if (cache.has(id)) {
    const saved = cache.get(id);
    assert.equal(saved.hash, hash, 'Prompt changed for ' + id);
    return saved.value;
  }
  assert(live && key, 'Missing replay data for ' + id);
  for (let retry = 0; retry < 2; retry++) {
    assert(attempts < cap, 'Request cap reached');
    const seq = ++attempts;
    append({ attempt: seq, id, hash, kind });
    const start = performance.now();
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body,
    });
    if (!response.ok) {
      append({ seq, id, status: response.status });
      if ((response.status === 429 || response.status >= 500) && !retry) { await delay(1500); continue; }
      throw new Error('DeepSeek HTTP ' + response.status);
    }
    const result = await response.json();
    const apiMs = Math.round(performance.now() - start);
    const row = { seq, id, hash, model: result.model, apiMs, usage: result.usage };
    let value;
    try {
      const content = result.choices[0].message.content;
      assert.equal(result.choices[0].finish_reason, 'stop');
      value = await validate(kind, kind === 'reply' ? content : JSON.parse(content), input);
    } catch (e) {
      append({ ...row, invalid: e.name });
      if (!retry && (e instanceof SyntaxError || e instanceof TypeError || e instanceof assert.AssertionError)) continue;
      throw new Error('Validation failed for ' + id + ' (' + e.name + ')');
    }
    append({ ...row, ms: Math.round(performance.now() - start), value });
    return value;
  }
}

const mount = (source, target) => ['--mount', 'type=bind,source=' + source + ',target=' + target + ',readonly'];
const child = spawn('docker', [
  'run', '-i', '--rm', '--network', 'none', '--read-only', '--cap-drop=ALL', '--user', '1000:1000',
  '--name', 'dsh-cfc-chat-' + process.pid, '--env', 'DSH_CFC_WEIGHTS_DIR=/weights',
  ...mount(join(root, 'packages/core/src/cfc'), '/cfc'), ...mount(weights, '/weights'),
  ...mount(join(lab, 'experiment.mjs'), '/experiment.mjs'), '--entrypoint', 'node', image,
  '--experimental-strip-types', '--disable-warning=ExperimentalWarning', '/experiment.mjs',
], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const closed = new Promise((done, fail) => child.once('error', fail).once('close', done));
let results, stopped = false;
child.stdin.on('error', () => { stopped = true; });
const lines = createInterface({ input: child.stdout });
const running = [];
try {
  for await (const line of lines) {
    const task = JSON.parse(line);
    if (task.quiet) console.log('Quiet hour with and without text', task.quiet);
    else if (task.progress) console.log(task.progress, 'complete', used, 'steps,', attempts, 'requests in ledger');
    else if (task.done) { results = task.done; child.stdin.end(); }
    else if (!stopped) running.push(answer(task).then(
      value => { if (!stopped) child.stdin.write(JSON.stringify({ id: task.id, value }) + '\n'); },
      e => {
        stopped = true;
        child.stdin.end(JSON.stringify({ id: task.id, error: e.message }) + '\n');
      },
    ));
  }
  await Promise.all(running);
  assert.equal(await closed, 0);
  assert.equal(results.weights, sdk.weightsId);
  assert.equal(used, 82);
  assert(attempts <= cap);
  const path = join(lab, 'results.json');
  const saved = live ? undefined : readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  if (saved !== undefined) {
    // The original experiment identified the engine and Qwen head together.
    const { weights } = JSON.parse(saved);
    if (sdk.legacyWeightsIds.has(weights)) results.weights = weights;
  }
  const output = JSON.stringify(results, null, 2) + '\n';
  if (live) writeFileSync(path, output);
  else assert.equal(saved, output);
  console.log(live ? 'Run saved' : 'Replay verified', digest(output));
} finally {
  worker.close();
  child.stdin.end();
}
