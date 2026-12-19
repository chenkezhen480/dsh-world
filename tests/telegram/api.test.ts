import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TelegramApiError,
  TelegramFileTooLargeError,
  createTelegramApi,
  telegramErrorKind,
  telegramRetryAfterMs,
  telegramTextLength,
} from '../../src/ecosystem/telegram/api.ts';
import { startFakeBotApi } from './fakeBotApi.ts';

async function apiError(promise: Promise<unknown>): Promise<TelegramApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof TelegramApiError);
    return error;
  }
  throw new Error('预期抛 TelegramApiError，但没有抛');
}

test('getMe 与 getUpdates：path 带 token，参数按 Telegram JSON 约定', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });

  const me = await api.getMe();
  assert.equal(me.id, fake.botId);
  assert.equal(me.username, fake.botUsername);
  assert.equal(me.is_bot, true);
  assert.equal(fake.requestsFor('getMe')[0]!.path, `/bot${fake.token}/getMe`);

  fake.pushUpdate({ update_id: 10 });
  fake.pushUpdate({ update_id: 11 });
  const updates = await api.getUpdates({ offset: 11, timeout: 0, allowed_updates: ['message'] });
  assert.deepEqual(updates.map(update => update.update_id), [11]);
  const call = fake.requestsFor('getUpdates')[0]!;
  assert.equal(call.params.offset, 11);
  assert.equal(call.params.timeout, 0);
  assert.deepEqual(call.params.allowed_updates, ['message']);
});

test('sendMessage：4096 按 Unicode 码点，超长在发请求前拒绝', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });

  const text = '😀'.repeat(4096);
  assert.equal(telegramTextLength(text), 4096);
  const sent = await api.sendMessage({
    chat_id: 42,
    text,
    reply_parameters: { message_id: 7, allow_sending_without_reply: true },
  });
  assert.equal(typeof sent.message_id, 'number');

  const call = fake.requestsFor('sendMessage')[0]!;
  assert.equal(call.params.chat_id, 42);
  assert.equal(call.params.text, text);
  assert.deepEqual(call.params.reply_parameters, { message_id: 7, allow_sending_without_reply: true });
  assert.equal(call.params.parse_mode, undefined);

  await assert.rejects(() => api.sendMessage({ chat_id: 42, text: '😀'.repeat(4097) }), /4096/);
  await assert.rejects(() => api.sendMessage({ chat_id: 42, text: '' }), /不能为空/);
  assert.equal(fake.requestsFor('sendMessage').length, 1);
});

test('错误映射：401 / 409 / 429 retry_after / 403 / 400 / 5xx', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });

  fake.failOnce('getMe', 401, 'Unauthorized');
  let error = await apiError(api.getMe());
  assert.equal(error.kind, 'unauthorized');
  assert.equal(error.errorCode, 401);
  assert.equal(error.method, 'getMe');
  assert.match(error.message, /token/);

  fake.failOnce('getUpdates', 409, 'Conflict: terminated by other getUpdates request');
  error = await apiError(api.getUpdates({ timeout: 0 }));
  assert.equal(error.kind, 'conflict');

  fake.failOnce('sendMessage', 429, 'Too Many Requests: retry after 7', { retryAfter: 7 });
  error = await apiError(api.sendMessage({ chat_id: 1, text: 'hi' }));
  assert.equal(error.kind, 'rate_limit');
  assert.equal(error.retryAfter, 7);
  assert.equal(error.retryAfterMs, 7000);
  assert.equal(telegramRetryAfterMs(error), 7000);

  fake.failOnce('sendMessage', 403, 'Forbidden: bot was blocked by the user');
  assert.equal((await apiError(api.sendMessage({ chat_id: 1, text: 'hi' }))).kind, 'forbidden');

  fake.failOnce('sendMessage', 400, 'Bad Request: chat not found');
  assert.equal((await apiError(api.sendMessage({ chat_id: 1, text: 'hi' }))).kind, 'bad_request');

  fake.failOnce('getMe', 502, 'Bad Gateway');
  assert.equal((await apiError(api.getMe())).kind, 'server');

  assert.equal(telegramErrorKind(401), 'unauthorized');
  assert.equal(telegramErrorKind(404), 'unknown');
});

test('超时与网络错误映射成 TelegramApiError（timeout / network）', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url, timeoutMs: 80 });
  fake.hangOnce('getMe');
  const timeout = await apiError(api.getMe());
  assert.equal(timeout.kind, 'timeout');
  assert.match(timeout.message, /超时/);

  const deadUrl = fake.url;
  await fake.close();
  const dead = createTelegramApi({ token: fake.token, apiBase: deadUrl, timeoutMs: 500 });
  const network = await apiError(dead.getMe());
  assert.equal(network.kind, 'network');
  assert.match(network.message, /网络错误/);
});

test('getFile → fileUrl → downloadFile（/file/bot<token>/<path>）与大小上限', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const bytes = Buffer.from('fake-image-bytes');
  fake.addFile({ file_id: 'FILE1', file_path: 'photos/pic.jpg', bytes });

  const file = await api.getFile({ file_id: 'FILE1' });
  assert.equal(file.file_path, 'photos/pic.jpg');
  assert.equal(file.file_size, bytes.length);
  assert.equal(api.fileUrl('photos/pic.jpg'), `${fake.url}/file/bot${fake.token}/photos/pic.jpg`);
  assert.deepEqual(await api.downloadFile('photos/pic.jpg'), bytes);
  await assert.rejects(() => api.downloadFile('photos/pic.jpg', { maxBytes: 3 }), TelegramFileTooLargeError);
  assert.equal((await apiError(api.getFile({ file_id: 'NOPE' }))).kind, 'bad_request');
});

test('发送族方法签名都通到对应 Bot API 方法', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });

  await api.sendPhoto({ chat_id: 1, photo: 'a.jpg' });
  await api.sendDocument({ chat_id: 1, document: 'a.txt' });
  await api.sendVoice({ chat_id: 1, voice: 'a.ogg' });
  await api.sendVideo({ chat_id: 1, video: 'a.mp4' });
  await api.sendAnimation({ chat_id: 1, animation: 'a.gif' });
  await api.sendSticker({ chat_id: 1, sticker: 'stk' });
  const group = await api.sendMediaGroup({ chat_id: 1, media: [{ type: 'photo', media: 'a.jpg' }, { type: 'photo', media: 'b.jpg' }] });
  assert.equal(group.length, 2);
  await api.setMessageReaction({ chat_id: 1, message_id: 2, reaction: [{ type: 'emoji', emoji: '👍' }] });
  await api.deleteMessage({ chat_id: 1, message_id: 2 });

  assert.deepEqual(
    fake.calls.filter(call => call.method !== 'getMe').map(call => call.method),
    ['sendPhoto', 'sendDocument', 'sendVoice', 'sendVideo', 'sendAnimation', 'sendSticker', 'sendMediaGroup', 'setMessageReaction', 'deleteMessage'],
  );
  await assert.rejects(() => api.sendMediaGroup({ chat_id: 1, media: [{ type: 'photo', media: 'a.jpg' }] }), /2–10/);
});
