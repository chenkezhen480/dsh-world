import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('downloadFile 分块读：content-length 缺失且实际超过 maxBytes 时中途停止并报错', async t => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    // 不带 content-length：一个 >maxBytes 的流式响应
    const chunk = Buffer.alloc(1024, 0x41);
    for (let i = 0; i < 64; i++) res.write(chunk);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const api = createTelegramApi({ token: 'T', apiBase: `http://127.0.0.1:${port}` });
  await assert.rejects(() => api.downloadFile('big.bin', { maxBytes: 4096 }), TelegramFileTooLargeError);
});

test('downloadFile 低于上限：照常返回完整字节', async t => {
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const bytes = Buffer.from('small-payload');
  fake.addFile({ file_id: 'F2', file_path: 'files/small.bin', bytes });
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const got = await api.downloadFile('files/small.bin', { maxBytes: 1024 });
  assert.deepEqual(got, bytes);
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

test('本地文件走 multipart/form-data 上传：boundary、filename、字节；reply_parameters JSON 串；media 用 attach:// 引用', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-upload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const image = join(dir, '图.png');
  const doc = join(dir, '说明.txt');
  writeFileSync(image, Buffer.from('PNGDATA-PAYLOAD'));
  writeFileSync(doc, Buffer.from('HELLO'));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });

  await api.sendPhoto({ chat_id: 42, photo: image, caption: '看图', reply_parameters: { message_id: 7, allow_sending_without_reply: true } });
  const photo = fake.requestsFor('sendPhoto')[0]!;
  assert.match(photo.contentType ?? '', /^multipart\/form-data; boundary=/);
  assert.equal(photo.files?.photo?.name, '图.png');
  assert.deepEqual(photo.files?.photo?.bytes, Buffer.from('PNGDATA-PAYLOAD'));
  assert.equal(photo.params.chat_id, '42');
  assert.equal(photo.params.caption, '看图');
  assert.deepEqual(JSON.parse(photo.params.reply_parameters as string), { message_id: 7, allow_sending_without_reply: true });
  assert.equal(photo.params.photo, undefined, '本地路径不放进 JSON 字段');

  const group = await api.sendMediaGroup({ chat_id: 42, media: [{ type: 'photo', media: image, caption: 'a' }, { type: 'photo', media: doc }] });
  assert.equal(group.length, 2);
  const call = fake.requestsFor('sendMediaGroup')[0]!;
  const media = JSON.parse(call.params.media as string) as { media: string; caption?: string }[];
  assert.deepEqual(media.map(item => item.media), ['attach://file0', 'attach://file1']);
  assert.equal(media[0]!.caption, 'a');
  assert.equal(call.files?.file0?.name, '图.png');
  assert.deepEqual(call.files?.file0?.bytes, Buffer.from('PNGDATA-PAYLOAD'));
  assert.equal(call.files?.file1?.name, '说明.txt');
  assert.equal(call.files?.file1?.bytes?.toString(), 'HELLO');
});
