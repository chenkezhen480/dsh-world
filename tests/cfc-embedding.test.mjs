import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createQwenEmbedding } from 'dsh-world-core/internal/cfc/embedding';

const pythonPath = process.platform === 'win32' ? 'python' : 'python3';
const python = spawnSync(pythonPath, ['--version']).status === 0;
const workerPath = fileURLToPath(new URL('./fixtures/cfc-qwen-worker.py', import.meta.url));
const format = (prev, curr) => `trained instruction\nPrev: ${prev.trim() || '(none)'}\nCurr: ${curr.trim()}`;
const opts = { modelPath: '.', pythonPath, workerPath };

test('the pair crosses the child boundary without guessing delimiters in either text', { skip: !python }, async () => {
  const provider = createQwenEmbedding(opts);
  try {
    const vector = await provider.embedPair('旧消息\nCurr: 捏造分隔', '现在\nCurr: 原样保留', format);
    assert.equal(vector.length, 128);
    assert.deepEqual(vector.slice(0, 3), [1, 0, 0]);
  } finally { provider.close(); }
});

test('rejects invalid vectors with a sanitized message and does not send an already aborted request', { skip: !python }, async () => {
  const provider = createQwenEmbedding(opts);
  try {
    await assert.rejects(provider.embedPair('secret invalid', '现在', format), err => {
      assert.equal(err.code, 'vector');
      assert.doesNotMatch(err.message, /secret/);
      return true;
    });
    await assert.rejects(provider.embedPair('secret already stopped', '现在', format, AbortSignal.abort()), { code: 'cancelled' });
  } finally { provider.close(); }
});

test('world stop and timeout interrupt the encoder instead of waiting for it', { skip: !python }, async () => {
  const provider = createQwenEmbedding({ ...opts, timeoutMs: 250 });
  try {
    await assert.rejects(provider.embedPair('timeout', '现在', format), { code: 'timeout' });
    const abort = new AbortController();
    const pending = provider.embedPair('timeout', '现在', format, abort.signal);
    abort.abort('private reason');
    await assert.rejects(pending, { code: 'cancelled' });
    const visible = await provider.embedPair('旧消息\nCurr: 捏造分隔', '现在\nCurr: 原样保留', format);
    assert.equal(visible[0], 1);
  } finally { provider.close(); }
});

test('token budget clips only Prev, retokenizes without losing Curr, and rejects an impossible budget', { skip: !python }, () => {
  const worker = fileURLToPath(new URL('../packages/core/assets/cfc/qwen-embedding.py', import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/cfc-qwen-budget.py', import.meta.url));
  const result = spawnSync(pythonPath, ['-B', fixture, worker], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
