import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore, ImageAttachmentRef, StoredImageAttachment } from '@deepseek-ai/dsh-attachment';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { keepImages, sniffMediaType } from '../images.ts';
import type { PhotoStore } from './photos.ts';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PHOTO_BATCH = 20;
class OutsideAlbumError extends Error {}
type KeepItem = { index?: number | undefined; path?: string | undefined; description?: string | undefined; tags?: string[] | undefined };

/**
 * Every image still in front of her: the images on her session's surface, newest message first and in their own order
 * inside a message, so 0 is the newest. A compacted image has left the surface, and with it this list.
 */
function visibleImages(agent: Agent): ImageAttachmentRef[] {
  const { session } = agent, nodes = session.surface.nodes, found: ImageAttachmentRef[] = [];
  for (let index = nodes.length - 1; index >= 0; index--) {
    const event = session.eventAt(nodes[index]!);
    if (!event) continue;
    let message: ReturnType<typeof session.deriveEventMessage>;
    try { message = session.deriveEventMessage(event); } catch { continue; }
    for (const block of message?.content ?? []) if (block.type === 'image') found.push(block.attachment);
  }
  return found;
}

/** A picture on her computer: committed to the host's attachment store like any channel image, then read back verified. */
async function fileImage(attachments: AttachmentStore, path: string, signal: AbortSignal): Promise<StoredImageAttachment> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`没有找到这个图片文件：${path}`);
  if (info.size > MAX_FILE_BYTES) throw new Error('图片文件最多 20MB');
  const data = new Uint8Array(await readFile(path, { signal }));
  const mediaType = sniffMediaType(data);
  if (!mediaType) throw new Error('只能收藏 png、jpg、webp、gif 图片');
  const [kept] = await keepImages(attachments, [{ data, mediaType, name: basename(path) }]);
  return attachments.readImage(kept!, signal);
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function photoTools(deps: { agent: Agent; store(): PhotoStore; attachments(): AttachmentStore | undefined; inside(): boolean }) {
  const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };
  const check = () => { if (!deps.inside()) throw new OutsideAlbumError('相册工具只能在当前家会话的世界工作区内使用'); };
  const requireBatch = <T>(list: readonly T[], noun: string) => {
    if (!Array.isArray(list) || !list.length) throw new Error(`${noun}至少 1 项`);
    if (list.length > MAX_PHOTO_BATCH) throw new Error(`${noun}每次最多 ${MAX_PHOTO_BATCH} 项`);
  };
  async function keepOne(item: KeepItem, attachments: AttachmentStore, images: ImageAttachmentRef[], signal: AbortSignal) {
    const { index = 0, path, description = '', tags = [] } = item;
    if (path !== undefined && (typeof path !== 'string' || !path.trim())) throw new Error('path 不能是空的；收藏文件请填写实际图片路径，收藏眼前的图片请省略 path 并使用 index');
    let image: StoredImageAttachment;
    if (path !== undefined) image = await fileImage(attachments, resolve(deps.agent.session.header.cwd ?? '', path.trim()), signal);
    else {
      if (!images.length) throw new Error('我眼前现在没有图片；电脑上的图片可以用 path 指定文件');
      if (!Number.isSafeInteger(index) || index < 0 || index >= images.length) throw new Error(`index 超出范围：我眼前现在一共有 ${images.length} 张图片，0 是最新的一张`);
      image = await attachments.readImage(images[index]!, signal);
    }
    signal.throwIfAborted(); check();
    return deps.store().keep(image, description, tags);
  }
  const keepItemProperties = {
    index: { type: 'integer' as const },
    path: { type: 'string' as const },
    description: { type: 'string' as const },
    tags: { type: 'array' as const, items: { type: 'string' as const } },
  };
  return [
    defineTool({ name: 'keep_photo', description: 'Save one or more images to the album. Pass index: 0 for the newest visible image or path for an image file; pass items (1–20) to save a batch with per-item outcomes. Description max 500 chars, tags max 8.', parameters: { ...keepItemProperties, items: { type: 'array', items: { type: 'object', additionalProperties: false, properties: keepItemProperties } } }, output,
      execute: async ({ items, ...single }, context) => {
        check();
        const attachments = deps.attachments();
        if (!attachments) throw new Error('宿主图片存储不可用');
        const images = visibleImages(deps.agent);
        if (items === undefined) return JSON.stringify(await keepOne(single, attachments, images, context.signal));
        requireBatch(items, 'items ');
        const results: Array<{ ok: true; photo: ReturnType<PhotoStore['keep']> } | { ok: false; error: string }> = [];
        let kept = 0, failed = 0;
        for (const item of items) {
          context.signal.throwIfAborted(); check();
          try {
            const photo = await keepOne(item, attachments, images, context.signal);
            results.push({ ok: true, photo }); kept++;
          } catch (error) {
            if (error instanceof OutsideAlbumError || context.signal.aborted) throw error;
            results.push({ ok: false, error: errorText(error) }); failed++;
          }
        }
        return JSON.stringify({ kept, failed, results });
      } }),
    defineTool({ name: 'list_photos', description: 'List saved photos in the album.', parameters: { limit: { type: 'integer' }, offset: { type: 'integer' } }, output,
      execute: async ({ limit = 20, offset = 0 }) => {
        check();
        const page = deps.store().list(limit, offset);
        return JSON.stringify({ ...page, ...(page.hasMore ? { note: `还有照片没列出来，接着翻时把 offset 填成 ${page.offset + page.limit}。` } : {}) });
      } }),
    defineTool({ name: 'forget_photo', description: 'Remove one or more saved photos and their album copies using ids from list_photos; pass id for one or ids (1–20) for a batch with per-item outcomes. Leaves original chat messages and attachments untouched.', parameters: { id: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } }, output,
      execute: async ({ id, ids }) => {
        check();
        if (ids === undefined) {
          if (typeof id !== 'string' || !id.trim()) throw new Error('请传 id 或 ids');
          deps.store().forget(id);
          return '已移出相册。';
        }
        requireBatch(ids, 'ids ');
        const results: Array<{ ok: true; id: string } | { ok: false; id: string; error: string }> = [];
        let forgotten = 0, failed = 0;
        for (const target of ids) {
          check();
          try {
            deps.store().forget(target);
            results.push({ ok: true, id: target }); forgotten++;
          } catch (error) {
            if (error instanceof OutsideAlbumError) throw error;
            results.push({ ok: false, id: target, error: errorText(error) }); failed++;
          }
        }
        return JSON.stringify({ forgotten, failed, results });
      } }),
  ];
}
