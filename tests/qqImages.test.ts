import assert from 'node:assert/strict';
import test from 'node:test';
import { AttachmentId, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment';
import { admitQqImages } from '../src/ecosystem/qq-native/images.ts';
import { speakerIdentity } from 'dsh-world-core/internal/channelIdentity';

const identity = speakerIdentity({ channel: 'qq', accountId: '1', conversationType: 'private', conversationId: '42', speakerId: 'qq:42' });
const gif = Buffer.from('GIF89a');

function storeCtx() {
  const saved: SaveImageAttachment[] = [];
  const store = {
    imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096, mediaTypes: ['image/png', 'image/gif'] },
    saveImages: async (inputs: readonly SaveImageAttachment[]) => {
      saved.push(...inputs);
      return inputs.map((_, i) => ({ attachmentId: AttachmentId(`sha256:${String(saved.length + i).padStart(64, '0')}`), mediaType: 'image/gif', bytes: gif.length, width: 1, height: 1 }));
    },
  };
  return { ctx: { get: (name: string) => name === 'attachments' ? store : undefined } as never, saved };
}

test('a shop sticker or animated image that get_image cannot resolve comes in through its own QQ link (#44)', async t => {
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    fetched.push(url.href);
    return new Response(gif, { headers: { 'content-type': 'image/gif' } });
  });
  const { ctx, saved } = storeCtx();
  const content = await admitQqImages(ctx, [
    { file: 'sticker.gif', url: 'https://gxh.vip.qq.com/club/item/parcel/item/ab/abc/raw300.gif', identity },
    { file: undefined, url: 'https://gxh.vip.qq.com/club/item/parcel/item/cd/cde/raw300.gif', identity },
  ], async () => { throw new Error('SnowLuma 未返回图片直链'); });

  assert.equal(saved.length, 2);
  assert.deepEqual(fetched.sort(), ['https://gxh.vip.qq.com/club/item/parcel/item/ab/abc/raw300.gif','https://gxh.vip.qq.com/club/item/parcel/item/cd/cde/raw300.gif']);
  assert.equal(content.filter(block => block.type === 'image').length, 2);
  assert.ok(!content.some(block => block.type === 'text' && block.text.includes('未能读取')));
});

test('get_image receives a braced QQ image UUID unchanged when the segment has no link', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(gif, { headers: { 'content-type': 'image/gif' } }));
  const { ctx, saved } = storeCtx();
  const id = '{550E8400-E29B-41D4-A716-446655440000}';
  const files = [id + '.jpg', id.toLowerCase() + '.PNG'];
  const requested: string[] = [];
  const content = await admitQqImages(ctx, files.map(file => ({ file, url: undefined, identity })), async file => {
    requested.push(file);
    return 'https://gchat.qpic.cn/image.gif';
  });

  assert.deepEqual(requested, files);
  assert.equal(saved.length, 2);
  assert.equal(content.filter(block => block.type === 'image').length, 2);
  assert.ok(!content.some(block => block.type === 'text' && block.text.includes('未能读取')));
});

test('malformed braced IDs and paths never reach get_image', async () => {
  const { ctx } = storeCtx();
  const id = '{550E8400-E29B-41D4-A716-446655440000}';
  const files = ['{abc}.jpg', id.slice(0, -1) + '.jpg', '../' + id + '.jpg', id + '\\x.png', id + '.jpg.exe'];
  const requested: string[] = [];
  const content = await admitQqImages(ctx, files.map(file => ({ file, url: undefined, identity })), async file => {
    requested.push(file);
    throw new Error('unexpected get_image');
  });

  assert.deepEqual(requested, []);
  assert.ok(content.some(block => block.type === 'text' && block.text.includes('未能读取')));
});

test('get_image stays first, and links outside QQ hosts are never fetched', async t => {
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    fetched.push(url.href);
    return new Response(gif, { headers: { 'content-type': 'image/gif' } });
  });
  const { ctx, saved } = storeCtx();
  const content = await admitQqImages(ctx, [
    { file: 'a1.png', url: 'https://gxh.vip.qq.com/from-event.gif', identity },
    { file: undefined, url: 'https://qq.com.example.net/x.gif', identity },
    { file: undefined, url: 'https://evilqq.com/x.gif', identity },
    { file: undefined, url: 'https://gxh.vip.qq.com:8443/x.gif', identity },
  ], async file => `https://multimedia.nt.qq.com.cn/download?fileid=${file}`);

  assert.deepEqual(fetched, ['https://multimedia.nt.qq.com.cn/download?fileid=a1.png']);
  assert.equal(saved.length, 1);
  assert.ok(content.some(block => block.type === 'text' && block.text.includes('未能读取')));
});

test('http://gchat.qpic.cn 自动升级为 https 并放行下载，同时拒绝仿冒域名/非默认端口并记录脱敏日志 (#173)', async t => {
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    fetched.push(url.href);
    if (url.hostname === 'c2cpicdw.qpic.cn') {
      return new Response('nope', { status: 403, headers: { 'content-type': 'text/plain' } });
    }
    return new Response(gif, { headers: { 'content-type': 'image/gif' } });
  });
  const warnings: string[] = [];
  const { ctx, saved } = storeCtx();
  const content = await admitQqImages(ctx, [
    { file: 'pic1.png', url: undefined, identity },
    { file: undefined, url: 'http://gchat.qpic.cn/gchatpic_new/2/3/0?term=255&rkey=secret2', identity },
    { file: undefined, url: 'https://evilqpic.cn/x.gif?rkey=secret3', identity },
    { file: undefined, url: 'https://qpic.cn.example.net/x.gif?rkey=secret4', identity },
    { file: undefined, url: 'http://gchat.qpic.cn:8080/x.gif?rkey=secret5', identity },
    { file: undefined, url: 'ftp://gchat.qpic.cn/x.gif?rkey=secret6', identity },
    { file: undefined, url: 'https://c2cpicdw.qpic.cn/fail.gif?rkey=secret7', identity },
  ], async () => 'http://gchat.qpic.cn/gchatpic_new/1/2/0?term=255&rkey=secret1', msg => warnings.push(msg));

  assert.deepEqual(fetched, [
    'https://gchat.qpic.cn/gchatpic_new/1/2/0?term=255&rkey=secret1',
    'https://gchat.qpic.cn/gchatpic_new/2/3/0?term=255&rkey=secret2',
    'https://c2cpicdw.qpic.cn/fail.gif?rkey=secret7',
  ]);
  assert.equal(saved.length, 2);
  assert.equal(content.filter(block => block.type === 'image').length, 2);
  assert.ok(content.some(block => block.type === 'text' && block.text.includes('未能读取')));
  assert.equal(warnings.length, 5);
  assert.ok(warnings.some(w => w.includes('evilqpic.cn')));
  assert.ok(warnings.some(w => w.includes('gchat.qpic.cn:8080')));
  assert.ok(warnings.some(w => w.includes('protocol=ftp:')));
  assert.ok(warnings.some(w => w.includes('status=403') && w.includes('content-type=text/plain')));
  for (const w of warnings) {
    assert.ok(!w.includes('secret'), `warning leaked query secret: ${w}`);
  }
});
