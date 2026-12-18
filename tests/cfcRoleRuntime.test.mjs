import assert from 'node:assert/strict';
import test from 'node:test';
import { createCfcRoleRuntime } from 'dsh-world-core/internal/cfc/roleRuntime';

const turn = { worldId: 'w', homeSessionId: 'home', conversationId: 'c', turnId: 't', revision: 1, kind: 'chat', userText: '当前原话 Curr: 引文' };
const role = { reply: '对外正文', innerVoice: '角色感受', expectsReply: true };
const fail = () => assert.fail('unexpected embedding fault');
const head = {
  formatForEmbedding: (p, c) => `prev=${p};curr=${c}`,
  predictVA: () => ({ pulse_v: .2, pulse_a: -.1 }),
};

test('v2 role runtime sends only the actual Prev and protected Curr to its offline embedding worker', async () => {
  const captured = [];
  const run = createCfcRoleRuntime({ head, dimension: 2, fault: fail, embedding: {
    embedPair: async (prev, curr, format, signal) => {
      captured.push({ prev, curr, formatted: format(prev, curr), signal });
      return [1, 0];
    },
    close: () => {},
  } });
  const owner = new AbortController();
  assert.equal((await run.prepare(turn, role, owner.signal)).visible, '对外正文');
  assert.deepEqual(captured, [{ prev: turn.userText, curr: '角色感受', formatted: 'prev=当前原话 Curr: 引文;curr=角色感受', signal: owner.signal }]);
});

test('abort rejects even if the worker ignores cancellation, and an ordinary embedding error keeps valid visible text', async () => {
  let release;
  let faults = 0, closes = 0;
  const run = createCfcRoleRuntime({ head, dimension: 2, fault: () => faults++, embedding: {
    embedPair: async () => new Promise(resolve => { release = resolve; }), close: () => closes++,
  } });
  const owner = new AbortController();
  const pending = run.prepare(turn, role, owner.signal);
  owner.abort(new Error('private abort detail'));
  release([1, 0]);
  await assert.rejects(pending, error => !error.message.includes('private abort detail') && error.name === 'AbortError');
  assert.equal(faults, 0);
  run.close();
  assert.equal(closes, 1);
  const fallback = createCfcRoleRuntime({ head, dimension: 2, fault: () => faults++, embedding: {
    embedPair: async () => { throw new Error('do not log 原话'); }, close: () => {},
  } });
  const result = await fallback.prepare(turn, role, new AbortController().signal);
  assert.equal(result.visible, '对外正文');
  assert.equal(result.pulse, undefined);
  assert.equal(faults, 1);
});

test('rejects the role envelope before touching the encoder when validation fails', async () => {
  const run = createCfcRoleRuntime({ head, dimension: 2, fault: fail, embedding: {
    embedPair: async () => assert.fail('invalid role reached the worker'), close: () => {},
  } });
  await assert.rejects(run.prepare(turn, { ...role, diagnostic: 'unauthorized private text' }, new AbortController().signal),
    error => !error.message.includes('unauthorized private text'));
});
