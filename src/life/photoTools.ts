import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore, ImageAttachmentRef, StoredImageAttachment } from '@deepseek-ai/dsh-attachment';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { keepImages, sniffMediaType } from '../images.ts';
import type { PhotoStore } from './photos.ts';

const MAX_FILE_BYTES = 20 * 1024 * 1024;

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

export function photoTools(deps: { agent: Agent; store(): PhotoStore; attachments(): AttachmentStore | undefined; inside(): boolean }) {
  const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };
  const check = () => { if (!deps.inside()) throw new Error('相册工具只能在当前家会话的世界工作区内使用'); };
  return [
    defineTool({ name: 'keep_photo', description: 'Save an image to the album. Pass index: 0 for the newest visible image, or path for an image file; description max 500 chars, tags max 8.', parameters: { index: { type: 'integer' }, path: { type: 'string' }, description: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, output,
      execute: async ({ index: rawIndex, path, description: rawDescription, tags: rawTags }, context) => {
        check();
        const index = (rawIndex === undefined || rawIndex === null ? 0 : rawIndex) as number;
        const description = (rawDescription === undefined || rawDescription === null ? '' : rawDescription) as string;
        const tags = (rawTags === undefined || rawTags === null ? [] : rawTags) as readonly string[];
        const attachments = deps.attachments();
        if (!attachments) throw new Error('宿主图片存储不可用');
        let image: StoredImageAttachment;
        if (typeof path === 'string' && path.trim()) image = await fileImage(attachments, resolve(deps.agent.session.header.cwd ?? '', path.trim()), context.signal);
        else {
          const images = visibleImages(deps.agent);
          if (!images.length) throw new Error('我眼前现在没有图片；电脑上的图片可以用 path 指定文件');
          if (!Number.isSafeInteger(index) || index < 0 || index >= images.length) throw new Error(`index 超出范围：我眼前现在一共有 ${images.length} 张图片，0 是最新的一张`);
          image = await attachments.readImage(images[index]!, context.signal);
        }
        context.signal.throwIfAborted(); check();
        return JSON.stringify(deps.store().keep(image, description, tags));
      } }),
    defineTool({ name: 'list_photos', description: 'List saved photos in the album.', parameters: { limit: { type: 'integer' }, offset: { type: 'integer' } }, output,
      execute: async ({ limit: rawLimit, offset: rawOffset }) => {
        check();
        const limit = (rawLimit === undefined || rawLimit === null || rawLimit === 0 ? 20 : rawLimit) as number;
        const offset = (rawOffset === undefined || rawOffset === null ? 0 : rawOffset) as number;
        const page = deps.store().list(limit, offset);
        return JSON.stringify({ ...page, ...(page.hasMore ? { note: `还有照片没列出来，接着翻时把 offset 填成 ${page.offset + page.limit}。` } : {}) });
      } }),
    defineTool({ name: 'forget_photo', description: 'Remove a saved photo and its album copy using an id from list_photos; leaves original chat messages and attachments untouched.', parameters: { id: { type: 'string', required: true } }, output,
      execute: async ({ id }) => { check(); deps.store().forget(id); return '已移出相册。'; } }),
  ];
}
