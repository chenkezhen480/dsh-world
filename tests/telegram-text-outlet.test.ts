import assert from 'node:assert/strict';
import test from 'node:test';
import { createTelegramTextOutlet } from '../src/ecosystem/telegram/index.ts';

const config = { enabled: true, privateChatId: '12345' };
const route = { target: '12345', transportId: 'fixture' };
const token = () => '123456:FAKE_TEST_TOKEN';
const signal = () => new AbortController().signal;
const never = async (): Promise<Response> => { assert.fail('unexpected request'); };

test('Telegram is opt-in, requires a positive private chat ID and never sends without a token', async () => {
  assert.equal(createTelegramTextOutlet(undefined, token, never), undefined);
  for (const privateChatId of ['', '-10012', '@example', '0']) {
    assert.equal(createTelegramTextOutlet({ ...config, privateChatId }, token, never), undefined);
  }
  const missing = createTelegramTextOutlet(config, () => undefined, never)!;
  assert.equal(missing.available(), false);
  assert.equal(await missing.send(route, 'hi', signal()), 'failed');
  const ready = createTelegramTextOutlet(config, token, never)!;
  assert.equal(await ready.send({ ...route, target: '456' }, 'hi', signal()), 'failed');
  assert.equal(await ready.send(route, 'x'.repeat(4097), signal()), 'failed');
  assert.equal(await ready.send(route, 'hi', AbortSignal.abort()), 'cancelled');
});

test('Telegram sends plain text to one chat and confirms only a matching private receipt', async () => {
  let calls = 0;
  const fetchMock: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(new URL(String(url)).origin, 'https://api.telegram.org');
    assert.equal(new URL(String(url)).pathname.endsWith('/sendMessage'), true);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.deepEqual(JSON.parse(String(init?.body)), {
      chat_id: '12345', text: 'hello **plain**', link_preview_options: { is_disabled: true },
    });
    return Response.json({ ok: true, result: { message_id: 42, chat: { id: 12345, type: 'private' } } });
  };
  const outlet = createTelegramTextOutlet(config, token, fetchMock)!;
  assert.equal(await outlet.send(route, ' hello **plain** ', signal()), 'sent');
  assert.equal(calls, 1);
});

test('Telegram distinguishes a definite rejection from an ambiguous outcome without retrying', async () => {
  const cases: [() => Promise<Response>, string][] = [
    [async () => Response.json({ ok: false }, { status: 403 }), 'failed'],
    [async () => Response.json({ ok: false }, { status: 502 }), 'unknown'],
    [async () => Response.json({ ok: true, result: { message_id: 42, chat: { id: 456, type: 'private' } } }), 'unknown'],
    [async () => { throw new Error('fixture: reply lost'); }, 'unknown'],
  ];
  for (const [mock, status] of cases) {
    let calls = 0;
    const outlet = createTelegramTextOutlet(config, token, async () => { calls++; return mock(); })!;
    assert.equal(await outlet.send(route, 'hi', signal()), status);
    assert.equal(calls, 1);
  }
});
