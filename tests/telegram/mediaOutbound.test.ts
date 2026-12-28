import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { AttachmentId, type AttachmentStore, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment';
import type { GenerateOptions } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { QUOTED_NOTE } from '../../src/ecosystem/shared/context.ts';
import { createTelegramApi, type TelegramMessage, type TelegramUpdate } from '../../src/ecosystem/telegram/api.ts';
import { createTelegramHome } from '../../src/ecosystem/telegram/home.ts';
import { createTelegramTextLine } from '../../src/ecosystem/telegram/index.ts';
import {
  checkTelegramOutboundFile,
  createTelegramMedia,
  TELEGRAM_FILE_SEND_LIMIT,
  TELEGRAM_PHOTO_SEND_LIMIT,
  type TelegramMedia,
} from '../../src/ecosystem/telegram/media.ts';
import { openTelegramState } from '../../src/ecosystem/telegram/state.ts';
import { hostFixture, textResponse } from '../hostFixture.ts';
import { startFakeBotApi, type FakeBotApi } from './fakeBotApi.ts';

function privateUpdate(updateId: number, text: string, over: Partial<TelegramMessage> = {}): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId + 100, date: 1_700_000_000 + updateId,
      chat: { id: 42, type: 'private', first_name: 'Alice' },
      from: { id: 42, is_bot: false, first_name: 'Alice' }, text, ...over,
    },
  };
}

function put(path: string, data: Buffer | number): void {
  mkdirSync(dirname(path), { recursive: true });
  if (typeof data === 'number') { writeFileSync(path, ''); truncateSync(path, data); }
  else writeFileSync(path, data);
}

interface OutFixture {
  fake: FakeBotApi;
  api: ReturnType<typeof createTelegramApi>;
  state: ReturnType<typeof openTelegramState>;
  roomDir: string;
  saved: SaveImageAttachment[];
  media: TelegramMedia;
}

async function setup(t: { after(fn: () => void | Promise<void>): void }): Promise<OutFixture> {
  const dir = mkdtempSync(join(tmpdir(), 'dw-telegram-out-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const roomDir = join(dir, 'room');
  mkdirSync(roomDir, { recursive: true });
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const state = openTelegramState(join(dir, 'telegram.json'));
  const saved: SaveImageAttachment[] = [];
  const store = {
    saveImages: async (inputs: readonly SaveImageAttachment[]) => {
      saved.push(...inputs);
      return inputs.map((input, index) => ({ attachmentId: AttachmentId(`sha256:${String(index).padStart(64, '0')}`), mediaType: input.mediaType ?? 'image/png', bytes: input.data.byteLength, width: 1, height: 1 }));
    },
  };
  const media = createTelegramMedia({ api, store: store as unknown as AttachmentStore, roomDir });
  return { fake, api, state, roomDir, saved, media };
}

const sendMethods = (fake: FakeBotApi) => fake.calls.filter(call => call.method.startsWith('send')).map(call => call.method);

test('出站五类：planBubbleSends steps → sendPhoto / sendDocument / sendVoice / sendVideo / sendSticker（默认不引用）', async t => {
  const { fake, api, state, roomDir } = await setup(t);
  put(join(roomDir, '图片', 'a.png'), Buffer.from('png'));
  put(join(roomDir, '文档', 'a.txt'), Buffer.from('doc'));
  put(join(roomDir, '录音', 'a.ogg'), Buffer.from('ogg'));
  put(join(roomDir, '视频', 'a.mp4'), Buffer.from('mp4'));
  const line = createTelegramTextLine({
    api, state, roomDir, config: { allowUsers: ['42'] },
    reply: () => '[[img:图片/a.png]]\n[[file:文档/a.txt]]\n[[voice:录音/a.ogg]]\n[[video:视频/a.mp4]]\n[[sticker:我的贴纸]]',
    sleep: async () => {}, random: () => 0,
  });
  fake.pushUpdate(privateUpdate(1, 'hi'));
  const result = await line.pollOnce({ timeout: 0 });
  assert.equal(result.handled, 1);
  assert.deepEqual(sendMethods(fake), ['sendPhoto', 'sendDocument', 'sendVoice', 'sendVideo', 'sendSticker']);
  const sends = fake.calls.filter(call => call.method.startsWith('send'));
  const uploads: [number, string, string, string][] = [
    [0, 'photo', 'a.png', 'png'], [1, 'document', 'a.txt', 'doc'], [2, 'voice', 'a.ogg', 'ogg'], [3, 'video', 'a.mp4', 'mp4'],
  ];
  for (const [index, field, name, text] of uploads) {
    const call = sends[index]!;
    assert.match(call.contentType ?? '', /^multipart\/form-data; boundary=/, `${field} 走 multipart/form-data`);
    assert.equal(call.files?.[field]?.name, name, `${field} 字段带 filename`);
    assert.deepEqual(call.files?.[field]?.bytes, Buffer.from(text), `${field} 字段带文件字节（不是 JSON 路径）`);
    assert.equal(call.params[field], undefined, 'multipart 时 path 不再进 JSON 字段');
  }
  assert.equal(sends[4]!.params.sticker, '我的贴纸');
  for (const call of sends) assert.equal('reply_parameters' in call.params, false, '没写 [[quote]] 时全部不带 reply_parameters');
  assert.equal(result.sent, 5);
});

test('出站媒体组：连续 2+ [[img:]] → sendMediaGroup（≤10）；11 张拆 10+1；[[quote]] 只挂第一步', async t => {
  const { fake, api, state, roomDir } = await setup(t);
  put(join(roomDir, 'a.png'), Buffer.from('a'));
  put(join(roomDir, 'b.png'), Buffer.from('b'));
  let replyText = '[[quote]][[img:a.png]] 第一张\n[[img:b.png]]';
  const line = createTelegramTextLine({
    api, state, roomDir, config: { allowUsers: ['42'] },
    reply: () => replyText,
    sleep: async () => {}, random: () => 0,
  });
  fake.pushUpdate(privateUpdate(1, 'hi'));
  await line.pollOnce({ timeout: 0 });
  const group = fake.requestsFor('sendMediaGroup');
  assert.equal(group.length, 1);
  assert.match(group[0]!.contentType ?? '', /^multipart\/form-data; boundary=/);
  const media = JSON.parse(group[0]!.params.media as string) as { type: string; media: string; caption?: string }[];
  assert.equal(media.length, 2);
  assert.equal(media[0]!.media, 'attach://file0');
  assert.equal(media[1]!.media, 'attach://file1');
  assert.equal(media[0]!.caption, '第一张');
  assert.equal(group[0]!.files?.file0?.name, 'a.png');
  assert.deepEqual(group[0]!.files?.file0?.bytes, Buffer.from('a'));
  assert.equal(group[0]!.files?.file1?.name, 'b.png');
  assert.deepEqual(JSON.parse(group[0]!.params.reply_parameters as string), { message_id: 101, allow_sending_without_reply: true });

  const photosBefore = fake.requestsFor('sendPhoto').length;
  replyText = Array.from({ length: 11 }, (_, index) => `[[img:${index}.png]]`).join('\n');
  for (let index = 0; index < 11; index++) put(join(roomDir, `${index}.png`), Buffer.from('x'));
  fake.pushUpdate(privateUpdate(2, 'hi2'));
  await line.pollOnce({ timeout: 0 });
  const groups = fake.requestsFor('sendMediaGroup');
  assert.equal((JSON.parse(groups.at(-1)!.params.media as string) as unknown[]).length, 10);
  assert.equal(fake.requestsFor('sendPhoto').length, photosBefore + 1, '11 张的尾块 1 张走 sendPhoto');
  const tailPhoto = fake.requestsFor('sendPhoto').at(-1)!;
  assert.equal(tailPhoto.files?.photo?.name, '10.png');
  assert.deepEqual(tailPhoto.files?.photo?.bytes, Buffer.from('x'));
});

test('出站大小：10MB 照片 / 50MB 文件等于允许，超过才拒；roomFilesOnly 必须房间内；voice 只认 ogg/opus', async t => {
  const { roomDir } = await setup(t);
  put(join(roomDir, 'p10.png'), TELEGRAM_PHOTO_SEND_LIMIT);
  put(join(roomDir, 'p10+.png'), TELEGRAM_PHOTO_SEND_LIMIT + 1);
  put(join(roomDir, 'f50.bin'), TELEGRAM_FILE_SEND_LIMIT);
  put(join(roomDir, 'f50+.bin'), TELEGRAM_FILE_SEND_LIMIT + 1);
  put(join(roomDir, 'v.ogg'), 10);
  put(join(roomDir, 'v.mp3'), 10);

  assert.equal(checkTelegramOutboundFile('p10.png', 'photo', { roomDir }).ok, true);
  assert.equal(checkTelegramOutboundFile('p10+.png', 'photo', { roomDir }).ok, false);
  assert.equal(checkTelegramOutboundFile('f50.bin', 'file', { roomDir }).ok, true);
  assert.equal(checkTelegramOutboundFile('f50+.bin', 'file', { roomDir }).ok, false);
  assert.equal(checkTelegramOutboundFile('v.ogg', 'voice', { roomDir }).ok, true);
  const mp3 = checkTelegramOutboundFile('v.mp3', 'voice', { roomDir });
  assert.equal(mp3.ok, false);
  assert.match(mp3.ok ? '' : mp3.message, /ogg\/opus/);

  const outside = join(dirname(roomDir), 'outside.txt');
  put(outside, 1);
  const refused = checkTelegramOutboundFile(outside, 'file', { roomDir });
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? '' : refused.message, /只能发她房间里的文件/);
  assert.equal(checkTelegramOutboundFile('p10.png', 'photo', {}).ok, false, '没有 roomDir 发不了');
});

test('出站拒发：照片 >10MB / 房间外文件 → 报错、不发送、不提交 offset', async t => {
  const { fake, api, state, roomDir } = await setup(t);
  put(join(roomDir, 'big.png'), TELEGRAM_PHOTO_SEND_LIMIT + 1);
  const line = createTelegramTextLine({
    api, state, roomDir, config: { allowUsers: ['42'] },
    reply: () => '[[img:big.png]]', sleep: async () => {}, random: () => 0,
  });
  fake.pushUpdate(privateUpdate(1, 'hi'));
  const first = await line.pollOnce({ timeout: 0 });
  assert.equal(first.handled, 0);
  assert.equal(first.sent, 0);
  assert.match(first.errors[0] ?? '', /超过 10/);
  assert.equal(fake.requestsFor('sendPhoto').length, 0);
  assert.equal(state.data.offset, 0);

  const outside = join(dirname(roomDir), 'outside.txt');
  put(outside, 1);
  const line2 = createTelegramTextLine({
    api, state, roomDir, config: { allowUsers: ['42'] },
    reply: () => `[[file:${outside}]]`, sleep: async () => {}, random: () => 0,
  });
  fake.pushUpdate(privateUpdate(2, 'hi2'));
  const second = await line2.pollOnce({ timeout: 0 });
  assert.match(second.errors[0] ?? '', /只能发她房间里的文件/);
  assert.equal(fake.requestsFor('sendDocument').length, 0);
});

test('引用图 + home.ask：当前消息的 image 与引用文字同在 user 气泡，QUOTED_NOTE 仍在上下文', async t => {
  const requests: GenerateOptions[] = [];
  const { ctx, cleanup } = await hostFixture(t, request => { requests.push(request); return textResponse('看到了'); });
  const agent = (await ctx.agents.create({ sessionId: SessionId('tg-m4-quote'), agentOptions: { provider: 'test', model: 'test' } })).agent;
  const home = createTelegramHome({ ctx, home: async () => agent });
  cleanup.push(home.stop);

  const { fake, api, state, saved, media } = await setup(t);
  fake.addFile({ file_id: 'QUOTE', file_path: 'p/q.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) });
  const line = createTelegramTextLine({
    api, state, config: { allowUsers: ['42'] }, media,
    reply: input => home.ask(input.text, input.identity, {
      quoted: input.quoted,
      ...(input.images === undefined ? {} : { loadImages: async () => input.images! }),
    }).then(result => result.text),
    sleep: async () => {}, random: () => 0,
  });
  fake.pushUpdate(privateUpdate(1, '这是什么', {
    reply_to_message: {
      message_id: 90, date: 1_700_000_000, chat: { id: 42, type: 'private', first_name: 'Alice' },
      from: { id: 8, is_bot: false, first_name: '小红' }, text: '原话',
      photo: [{ file_id: 'QUOTE', file_unique_id: 'qu', width: 100, height: 100 }],
    },
  }));
  const result = await line.pollOnce({ timeout: 0 });
  assert.equal(result.handled, 1);
  assert.equal(saved.length, 1);
  const messages = requests[0]!.messages;
  const withImage = messages.filter(message => message.content.some(block => block.type === 'image'));
  assert.equal(withImage.length, 1, 'content blocks 含一张 image');
  const json = JSON.stringify(messages);
  assert.match(json, /原话/);
  assert.ok(json.includes(QUOTED_NOTE), 'QUOTED_NOTE 仍在');
  const imageAt = messages.findIndex(message => message.content.some(block => block.type === 'image'));
  const wordsAt = messages.findIndex(message => message.source?.kind === 'user');
  assert.ok(imageAt >= 0 && imageAt === wordsAt, '当前消息的 image 在 user 消息气泡里（不再拆到 recall 上下文）');
  const words = messages[wordsAt]!;
  assert.ok(words.content.findIndex(block => block.type === 'image') > words.content.findIndex(block => block.type === 'text'), '图片块跟在文字块之后');
  const recall = messages.find(message => message.source?.kind === 'dsh-world-channel-context');
  assert.ok(recall, 'QUOTED_NOTE 仍在 channel-context 消息里');
  assert.ok(recall.content.every(block => block.type !== 'image'), '图片不再重复进入 recall 上下文');
});
