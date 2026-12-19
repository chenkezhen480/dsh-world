import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { AttachmentId, type AttachmentStore, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment';
import { createTelegramApi, type TelegramMessage, type TelegramPhotoSize } from '../../src/ecosystem/telegram/api.ts';
import {
  createTelegramMedia,
  largestPhoto,
  mergeTelegramAlbum,
  TELEGRAM_ALBUM_LIMIT,
  TELEGRAM_DOWNLOAD_LIMIT,
  telegramMediaText,
  type TelegramMedia,
  type TelegramMediaLimits,
} from '../../src/ecosystem/telegram/media.ts';
import { startFakeBotApi, type FakeBotApi } from './fakeBotApi.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function photo(id: string, width = 1, height = 1, fileSize?: number): TelegramPhotoSize {
  return { file_id: id, file_unique_id: `${id}-u`, width, height, ...(fileSize === undefined ? {} : { file_size: fileSize }) };
}

function msg(over: Partial<TelegramMessage> = {}): TelegramMessage {
  return {
    message_id: 1, date: 1_700_000_000,
    chat: { id: 42, type: 'private', first_name: 'Camden' },
    from: { id: 42, is_bot: false, first_name: 'Camden' },
    ...over,
  };
}

interface Fixture {
  fake: FakeBotApi;
  api: ReturnType<typeof createTelegramApi>;
  media: TelegramMedia;
  saved: SaveImageAttachment[];
  roomDir: string;
}

async function fixture(t: { after(fn: () => void | Promise<void>): void }, options: { limits?: Partial<TelegramMediaLimits>; roomDir?: string } = {}): Promise<Fixture> {
  const roomDir = options.roomDir ?? mkdtempSync(join(tmpdir(), 'dw-telegram-media-'));
  if (options.roomDir === undefined) t.after(() => rmSync(roomDir, { recursive: true, force: true }));
  const fake = await startFakeBotApi();
  t.after(() => fake.close());
  const api = createTelegramApi({ token: fake.token, apiBase: fake.url });
  const saved: SaveImageAttachment[] = [];
  const store = {
    imageLimits: { maxImageBytes: 8 * 1024 * 1024, maxImagesPerMessage: 8, maxMessageImageBytes: 32 * 1024 * 1024, mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
    saveImages: async (inputs: readonly SaveImageAttachment[]) => {
      saved.push(...inputs);
      return inputs.map((input, index) => ({
        attachmentId: AttachmentId(`sha256:${String(saved.length * 100 + index).padStart(64, '0')}`),
        mediaType: input.mediaType ?? 'image/png', bytes: input.data.byteLength, width: 1, height: 1,
      }));
    },
  };
  const media = createTelegramMedia({ api, store: store as unknown as AttachmentStore, roomDir, ...(options.limits === undefined ? {} : { limits: options.limits }) });
  return { fake, api, media, saved, roomDir };
}

const filesIn = (roomDir: string) => readdirSync(join(roomDir, 'telegram收到的文件'));

test('入站 photo：取最大尺寸 → getFile → /file 下载 → keepImages（saveImages 被调用）→ image block', async t => {
  const { fake, api, media, saved } = await fixture(t);
  fake.addFile({ file_id: 'BIG', file_path: 'photos/big.png', bytes: PNG });
  fake.addFile({ file_id: 'SMALL', file_path: 'photos/small.png', bytes: PNG });
  const downloadPaths: string[] = [];
  const download = api.downloadFile.bind(api);
  api.downloadFile = (filePath, options) => { downloadPaths.push(filePath); return download(filePath, options); };

  const result = await media.admit(msg({ photo: [photo('SMALL', 100, 100, 5), photo('BIG', 800, 600, PNG.length)] }));
  assert.equal(media !== undefined, true);
  assert.equal(saved.length, 1, 'store.saveImages 被调用');
  assert.equal(saved[0]!.data.byteLength, PNG.length);
  const images = result.blocks.filter(block => block.type === 'image');
  assert.equal(images.length, 1);
  assert.equal(result.blocks.findIndex(block => block.type === 'image'), result.blocks.findIndex(block => block.type === 'text') + 1);
  assert.deepEqual(fake.requestsFor('getFile').map(call => call.params.file_id), ['BIG'], '只取最大尺寸那张');
  assert.deepEqual(downloadPaths, ['photos/big.png'], '拿 getFile 的 file_path 去 /file/bot<token>/<path> 下载');
  assert.ok(result.hasMedia);
});

test('入站 photo：超 20MB 拒（等于允许）—— 用缩小 limits 验边界', async t => {
  const { fake, media, saved } = await fixture(t, { limits: { inbound: 100 } });
  fake.addFile({ file_id: 'EQ', file_path: 'photos/eq.png', bytes: PNG, file_size: 100 });
  fake.addFile({ file_id: 'OVER', file_path: 'photos/over.png', bytes: PNG, file_size: 101 });

  const equal = await media.admit(msg({ message_id: 1, photo: [photo('EQ', 2, 2, 100)] }));
  assert.equal(saved.length, 1, '等于上限允许');
  assert.equal(equal.blocks.filter(block => block.type === 'image').length, 1);
  assert.ok(!equal.blocks.some(block => block.type === 'text' && block.text.includes('未能读取')));

  const over = await media.admit(msg({ message_id: 2, photo: [photo('OVER', 2, 2, 101)] }));
  assert.equal(saved.length, 1, '超过上限不 keepImages');
  assert.ok(over.blocks.some(block => block.type === 'text' && block.text.includes('未能读取')));
  assert.deepEqual(fake.requestsFor('getFile').map(call => call.params.file_id), ['EQ'], '超过上限的连 getFile 都不调');
  assert.equal(TELEGRAM_DOWNLOAD_LIMIT, 20 * 1024 * 1024);
});

test('入站 photo：getFile 失败重取一次；两次都失败才「未能读取」', async t => {
  const { fake, media, saved } = await fixture(t);
  fake.addFile({ file_id: 'P', file_path: 'photos/p.png', bytes: PNG });
  fake.failOnce('getFile', 500, 'temporary');
  await media.admit(msg({ photo: [photo('P', 10, 10, PNG.length)] }));
  assert.equal(saved.length, 1);
  assert.equal(fake.requestsFor('getFile').length, 2, 'getFile 失败重取一次');

  fake.failOnce('getFile', 500, 'temporary');
  fake.failOnce('getFile', 500, 'temporary');
  const failed = await media.admit(msg({ message_id: 2, photo: [photo('P', 10, 10, PNG.length)] }));
  assert.ok(failed.blocks.some(block => block.type === 'text' && block.text.includes('未能读取')));
  assert.equal(fake.requestsFor('getFile').length, 4);
});

test('入站 document：落 <roomDir>/telegram收到的文件/（安全名、内容一致）；超 20MB 只留元数据', async t => {
  const { fake, media, roomDir } = await fixture(t);
  fake.addFile({ file_id: 'D', file_path: 'docs/report.pdf', bytes: Buffer.from('hello-report') });
  const ok = await media.admit(msg({ message_id: 7, document: { file_id: 'D', file_unique_id: 'du', file_name: '报告.pdf', file_size: 12, mime_type: 'application/pdf' } }));
  const name = filesIn(roomDir).find(entry => entry.endsWith('.pdf'));
  assert.ok(name, '落盘到 telegram收到的文件');
  assert.equal(name, '报告.pdf');
  assert.equal(statSync(join(roomDir, 'telegram收到的文件', name)).size, 12);
  assert.ok(ok.blocks.some(block => block.type === 'text' && block.text.includes('已保存到')));
  assert.ok(ok.blocks.some(block => block.type === 'text' && block.text.includes('报告.pdf')));

  const big = await media.admit(msg({ message_id: 8, document: { file_id: 'D2', file_unique_id: 'du2', file_name: '大文件.bin', file_size: TELEGRAM_DOWNLOAD_LIMIT + 1, mime_type: 'application/octet-stream' } }));
  const text = big.blocks.find(block => block.type === 'text')!;
  assert.ok(text.type === 'text' && text.text.includes('未能读取'));
  assert.match(text.type === 'text' ? text.text : '', /大文件\.bin/);
  assert.match(text.type === 'text' ? text.text : '', /"file_size":20971521/);

  // 路径穿越的文件名被净化，仍在 roomDir 的 telegram收到的文件 里
  fake.addFile({ file_id: 'D3', file_path: 'docs/x.txt', bytes: Buffer.from('x') });
  await media.admit(msg({ message_id: 9, document: { file_id: 'D3', file_unique_id: 'du3', file_name: '../../evil\\x.txt', file_size: 1 } }));
  for (const entry of filesIn(roomDir)) assert.ok(!entry.includes('..') && !entry.includes(sep));
});

test('入站 voice 只认 ogg/opus（其它按文件）；sticker webp 进 keepImages、tgs 落文件；video/animation/audio 落文件', async t => {
  const { fake, media, saved, roomDir } = await fixture(t);
  fake.addFile({ file_id: 'V1', file_path: 'voice/a.ogg', bytes: Buffer.from('OggSxxxx') });
  const voice = await media.admit(msg({ message_id: 20, voice: { file_id: 'V1', file_unique_id: 'vu', duration: 5, mime_type: 'audio/ogg', file_size: 8 } }));
  assert.ok(voice.blocks.some(block => block.type === 'text' && block.text.includes('语音已保存到')));
  assert.ok(filesIn(roomDir).some(entry => entry.endsWith('.ogg')));

  fake.addFile({ file_id: 'V2', file_path: 'voice/b.mp3', bytes: Buffer.from('ID3') });
  const notVoice = await media.admit(msg({ message_id: 21, voice: { file_id: 'V2', file_unique_id: 'vu2', duration: 5, mime_type: 'audio/mpeg', file_size: 3 } }));
  assert.ok(notVoice.blocks.some(block => block.type === 'text' && block.text.includes('按文件处理')));
  assert.ok(filesIn(roomDir).some(entry => entry.endsWith('.dat')));

  fake.addFile({ file_id: 'S1', file_path: 'stickers/s.webp', bytes: PNG });
  const sticker = await media.admit(msg({ message_id: 22, sticker: { file_id: 'S1', file_unique_id: 'su', type: 'regular', width: 1, height: 1, is_animated: false, is_video: false, emoji: '😀' } }));
  assert.equal(saved.length, 1, 'sticker webp 进 keepImages');
  assert.equal(sticker.blocks.filter(block => block.type === 'image').length, 1);

  fake.addFile({ file_id: 'S2', file_path: 'stickers/s.tgs', bytes: Buffer.from('tgs') });
  const tgs = await media.admit(msg({ message_id: 23, sticker: { file_id: 'S2', file_unique_id: 'su2', type: 'regular', width: 1, height: 1, is_animated: true, is_video: false } }));
  assert.equal(saved.length, 1, 'tgs 不进 keepImages');
  assert.ok(tgs.blocks.some(block => block.type === 'text' && block.text.includes('.tgs')));
  assert.ok(filesIn(roomDir).some(entry => entry.endsWith('.tgs')));

  for (const [kind, fileId, payload] of [['video', 'VI', { file_id: 'VI', file_unique_id: 'viu', width: 1, height: 1, duration: 1 }], ['animation', 'AN', { file_id: 'AN', file_unique_id: 'anu', width: 1, height: 1, duration: 1 }], ['audio', 'AU', { file_id: 'AU', file_unique_id: 'auu', duration: 1 }]] as const) {
    fake.addFile({ file_id: fileId, file_path: `${kind}/f.bin`, bytes: Buffer.from(kind) });
    const out = await media.admit(msg({ message_id: 30 + kind.length, [kind]: payload } as Partial<TelegramMessage>));
    assert.ok(out.blocks.some(block => block.type === 'text' && block.text.includes('已保存到')), `${kind} 落文件`);
  }
});

test('引用图 §10.4：成功 image block（当前图在前、引用图在后）；失败 [引用图片未能读取]；贴纸引用不作图块', async t => {
  const { fake, media } = await fixture(t);
  fake.addFile({ file_id: 'OWN', file_path: 'p/own.png', bytes: PNG });
  fake.addFile({ file_id: 'QUOTE', file_path: 'p/quote.png', bytes: PNG });

  const both = await media.admit(msg({
    message_id: 40,
    photo: [photo('OWN', 10, 10, PNG.length)],
    reply_to_message: { message_id: 39, date: 1_699_999_999, chat: { id: 42, type: 'private', first_name: 'Camden' }, photo: [photo('QUOTE', 20, 20, PNG.length)] },
  }));
  const imageBlocks = both.blocks.filter(block => block.type === 'image');
  assert.equal(imageBlocks.length, 2, '当前图 + 引用图 各自独立块');
  const firstImageAt = both.blocks.findIndex(block => block.type === 'image');
  const secondImageAt = both.blocks.findIndex((block, index) => block.type === 'image' && index > firstImageAt);
  assert.match(JSON.stringify(both.blocks[firstImageAt - 1]), /本次收到的 Telegram 图片/);
  assert.match(JSON.stringify(both.blocks[secondImageAt - 1]), /引用消息里的 Telegram 图片/);

  const quoteOnly = await media.admit(msg({
    message_id: 41,
    text: '这是什么',
    reply_to_message: { message_id: 38, date: 1_699_999_998, chat: { id: 42, type: 'private', first_name: 'Camden' }, photo: [photo('QUOTE', 20, 20, PNG.length)] },
  }));
  assert.equal(quoteOnly.blocks.filter(block => block.type === 'image').length, 1);

  const failed = await media.admit(msg({
    message_id: 42,
    reply_to_message: { message_id: 37, date: 1_699_999_997, chat: { id: 42, type: 'private', first_name: 'Camden' }, photo: [photo('QUOTE', 20, 20, TELEGRAM_DOWNLOAD_LIMIT + 1)] },
  }));
  assert.ok(failed.blocks.some(block => block.type === 'text' && block.text === '[引用图片未能读取]'));
  assert.equal(failed.blocks.filter(block => block.type === 'image').length, 0);

  const stickerQuote = await media.admit(msg({
    message_id: 43,
    reply_to_message: {
      message_id: 36, date: 1_699_999_996, chat: { id: 42, type: 'private', first_name: 'Camden' },
      sticker: { file_id: 'SQ', file_unique_id: 'squ', type: 'regular', width: 1, height: 1, is_animated: false, is_video: false, emoji: '😀' },
    },
  }));
  assert.equal(stickerQuote.blocks.filter(block => block.type === 'image').length, 0, '贴纸引用不作图块');
});

test('相册：mergeTelegramAlbum 最多 12 张（每条取最大尺寸），caption 取第一条', () => {
  const messages = Array.from({ length: TELEGRAM_ALBUM_LIMIT + 2 }, (_, index) => msg({
    message_id: index + 1, media_group_id: 'g1', caption: index === 1 ? '相册说明' : '',
    photo: [photo(`small${index}`, 1, 1), photo(`big${index}`, 9, 9)],
  }));
  const merged = mergeTelegramAlbum(messages);
  assert.equal(merged.messages.length, TELEGRAM_ALBUM_LIMIT);
  assert.equal(merged.photos.length, TELEGRAM_ALBUM_LIMIT);
  assert.equal(merged.photos[0]!.file_id, 'big0');
  assert.equal(merged.caption, '相册说明');
  assert.equal(TELEGRAM_ALBUM_LIMIT, 12);
  assert.equal(merged.messages[0]!.message_id, 1);
});

test('相册 admitAlbum：每条取最大尺寸 → 最多 12 张 image block', async t => {
  const { fake, media, saved } = await fixture(t);
  const messages = Array.from({ length: TELEGRAM_ALBUM_LIMIT + 1 }, (_, index) => msg({
    message_id: 100 + index, media_group_id: 'g1',
    photo: [photo(`S${index}`, 2, 2, PNG.length), photo(`B${index}`, 20, 20, PNG.length)],
  }));
  for (let index = 0; index < TELEGRAM_ALBUM_LIMIT; index++) fake.addFile({ file_id: `B${index}`, file_path: `album/${index}.png`, bytes: PNG });
  const result = await media.admitAlbum(messages);
  assert.equal(saved.length, 12);
  assert.equal(result.blocks.filter(block => block.type === 'image').length, 12);
  assert.deepEqual(fake.requestsFor('getFile').map(call => call.params.file_id), Array.from({ length: 12 }, (_, index) => `B${index}`));
});

test('telegramMediaText 纯媒体占位 + cleanupTmp 清 .tmp 留正常文件', async t => {
  assert.equal(telegramMediaText(msg({ photo: [photo('p')] })), '[图片]');
  assert.equal(telegramMediaText(msg({ document: { file_id: 'd', file_unique_id: 'du', file_name: 'a.pdf' } })), '[文件 a.pdf]');
  assert.equal(telegramMediaText(msg({ voice: { file_id: 'v', file_unique_id: 'vu', duration: 5 } })), '[语音 5 秒]');
  assert.equal(telegramMediaText(msg({ sticker: { file_id: 's', file_unique_id: 'su', type: 'regular', width: 1, height: 1, is_animated: false, is_video: false, emoji: '😀' } })), '[贴纸 😀]');
  assert.equal(telegramMediaText(msg()), '');

  const { media, roomDir } = await fixture(t);
  mkdirSync(join(roomDir, 'telegram收到的文件'), { recursive: true });
  writeFileSync(join(roomDir, 'telegram收到的文件', 'half.tmp'), 'x');
  writeFileSync(join(roomDir, 'telegram收到的文件', 'keep.txt'), 'y');
  const removed = await media.cleanupTmp();
  assert.equal(removed, 1);
  assert.equal(existsSync(join(roomDir, 'telegram收到的文件', 'half.tmp')), false);
  assert.equal(existsSync(join(roomDir, 'telegram收到的文件', 'keep.txt')), true);
});

test('largestPhoto 选面积最大', () => {
  assert.equal(largestPhoto([photo('a', 1, 1), photo('b', 5, 4), photo('c', 2, 2)])?.file_id, 'b');
  assert.equal(largestPhoto(undefined), undefined);
});

test('F2：animation 消息同时带 document 时只按 animation 算一次（getFile 1 次、落一份、[动画]）', async t => {
  const { fake, media, roomDir } = await fixture(t);
  fake.addFile({ file_id: 'AN', file_path: 'anim/a.mp4', bytes: Buffer.from('anim') });
  const message = msg({
    message_id: 77,
    animation: { file_id: 'AN', file_unique_id: 'anu', width: 1, height: 1, duration: 1, file_name: 'a.mp4' },
    document: { file_id: 'AN', file_unique_id: 'anu', file_name: 'a.mp4', file_size: 4 },
  });
  const result = await media.admit(message);
  assert.equal(fake.requestsFor('getFile').length, 1, '同一文件不该 getFile 两次');
  assert.equal(result.blocks.length, 1, '只落一份');
  assert.deepEqual(filesIn(roomDir).filter(name => name.endsWith('.mp4')), ['a.mp4']);
  assert.equal(telegramMediaText(message), '[动画]', '占位文案是 [动画] 不是 [文件]');
});
