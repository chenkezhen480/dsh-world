import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeCfcChat } from 'dsh-world-core/internal/cfc/nativeChat';

const ctx = { kind: 'chat', worldId: 'w', homeSessionId: 'h', conversationId: 'h', turnId: '7', revision: 1, userText: 'partner message' };
const role = { reply: 'visible text', innerVoice: 'kept private', expectsReply: true };
const assistant = (text, { turn = 7, interrupted = false, withTool = false } = {}) => ({
  type: 'assistant/message', data: { turn, interrupted, stream: [], message: { content: [{ type: 'text', text }, ...(withTool ? [{ type: 'tool-call' }] : [])] } },
});
const end = (turn = 7, kind = 'completed') => ({ type: 'turn/end', time: 321, data: { turn, reason: { kind } } });
function fixture() {
  const staged = [], finished = [];
  const chat = createNativeCfcChat({
    prepare: async (_turn, r) => ({ visible: r.reply, feeling: r.innerVoice, expectsReply: r.expectsReply }),
    stage(t, prepared) { assert.equal('userText' in t, false); staged.push(prepared); return 'd' + t.turnId; },
    finish(...receipt) { finished.push(receipt); },
  });
  return { staged, finished, chat };
}
test('stages no private role field and settles actual room final delivery only once', async () => {
  const { staged, finished, chat } = fixture();
  const controller = new AbortController();
  const r = chat.reserve(ctx, 7, controller.signal, () => true);
  assert.ok(r);
  await r.onRole(role, controller.signal);
  assert.deepEqual(staged, [{ visible: 'visible text', expectsReply: true, pulse: undefined }]);
  chat.event('h', assistant('visible text', { turn: 6 }));
  chat.event('h', end(6));
  chat.event('other-home', assistant('visible text'));
  assert.deepEqual(finished, []);
  chat.event('h', assistant('visible text'));
  chat.event('h', end());
  chat.event('h', end());
  assert.deepEqual(finished, [['d7', 'sent', 321]]);
});
test('tool narration, interrupted frames, lost authorization and explicit silence never masquerade as sent', async () => {
  for (const [roleReply, message, stillAllowed, result] of [
    ['visible text', assistant('visible text', { withTool: true }), true, 'failed'],
    ['visible text', assistant('visible text', { interrupted: true }), true, 'failed'],
    ['visible text', undefined, false, 'cancelled'],
    [null, undefined, true, 'silent'],
  ]) {
    const { chat, finished } = fixture();
    const { signal } = new AbortController();
    let allowed = true;
    await chat.reserve(ctx, 7, signal, () => allowed).onRole({ ...role, reply: roleReply }, signal);
    if (message) chat.event('h', message);
    allowed = stillAllowed;
    chat.event('h', end());
    assert.deepEqual(finished, [['d7', result, 321]]);
  }
});
