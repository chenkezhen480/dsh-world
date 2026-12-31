/**
 * Telegram 媒体（M4）：入站下载 / 房间文件 / 引用图 / 出站校验。
 *
 * 入站：photo 取最大尺寸 → getFile → /file/bot<token>/<path> 下载（≤20MB，等于允许）→ keepImages；
 * document / voice / video / animation / audio / sticker 落 <roomDir>/telegram收到的文件/（.tmp 后 rename）；
 * 超 20MB 只留元数据并说「未能读取」；getFile 失败重取一次；voice 只认 ogg/opus；tgs 落文件、webp 进 keepImages。
 * 引用图（§10.4）：reply_to_message.photo 同一条路，成功是 image block（在当前图之后），失败 `[引用图片未能读取]`。
 * 出站：checkTelegramOutboundFile 做 roomFilesOnly + 大小（照片 10MB / 其它 50MB，等于允许）与 voice 格式校验。
 */
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { keepImages, shownImage } from 'dsh-world-core/internal/images';
import { insideDir } from 'dsh-world-core/internal/worldScope';
import { formatVoiceTranscript, voiceFormatFromMime, voiceFormatFromPath, type VoiceTranscriber } from 'dsh-world-core/internal/voice';
import { TelegramFileTooLargeError, type TelegramApi, type TelegramMessage, type TelegramPhotoSize } from './api.ts';

const MB = 1024 * 1024;
/** 入站下载上限（v6 §3.4）：超过才拒绝，等于允许。 */
export const TELEGRAM_DOWNLOAD_LIMIT = 20 * MB;
/** 出站照片上限（v6 §3.4）。 */
export const TELEGRAM_PHOTO_SEND_LIMIT = 10 * MB;
/** 出站其它文件上限（v6 §3.4）。 */
export const TELEGRAM_FILE_SEND_LIMIT = 50 * MB;
/** 相册一次最多并进来的张数（v6 §8）。 */
export const TELEGRAM_ALBUM_LIMIT = 12;
/** 入站落地文件的目录名（相对 roomDir，v6 §3.1）。 */
export const TELEGRAM_ROOM_FILES_DIR = 'telegram收到的文件';

export const TELEGRAM_MEDIA_LIMITS = {
  inbound: TELEGRAM_DOWNLOAD_LIMIT,
  photo: TELEGRAM_PHOTO_SEND_LIMIT,
  file: TELEGRAM_FILE_SEND_LIMIT,
} as const;
export type TelegramMediaLimits = typeof TELEGRAM_MEDIA_LIMITS;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** 一个 photo 数组里最大尺寸的那张（面积；相同比 file_size）。 */
export function largestPhoto(photos: readonly TelegramPhotoSize[] | undefined): TelegramPhotoSize | undefined {
  let best: TelegramPhotoSize | undefined;
  for (const photo of photos ?? []) {
    const area = photo.width * photo.height;
    if (!best || area > best.width * best.height
      || (area === best.width * best.height && (photo.file_size ?? 0) > (best.file_size ?? 0))) best = photo;
  }
  return best;
}

/** 文件名净化：去路径、非法字符、`..`、Windows 保留名，限长（照 qq-native 的 safeInboundFileName）。 */
export function safeTelegramFileName(rawName: string | undefined, fallbackBase: string): string {
  const leaf = (rawName ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  let cleaned = leaf
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') cleaned = fallbackBase;
  if (WINDOWS_RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  const ext = extname(cleaned);
  const safeExt = ext.length <= 20 ? ext : '';
  const stem = safeExt ? cleaned.slice(0, -safeExt.length) : cleaned;
  const trimmed = Array.from(stem).slice(0, 120).join('').replace(/[\s.]+$/g, '');
  if (!trimmed) return `${fallbackBase}${safeExt}`;
  return `${trimmed}${safeExt}`;
}

/** 纯媒体消息的正文占位：`[图片]` / `[文件 name]` / `[语音 N 秒]` …（v6 §8：空/纯媒体文本写类型标记）。 */
export function telegramMediaText(message: TelegramMessage): string {
  if (message.photo !== undefined && message.photo.length > 0) return '[图片]';
  // Bot API：animation 设置时 document 也会同时设置（向后兼容）——动画优先，别当「文件」。
  if (message.animation !== undefined) return '[动画]';
  if (message.document !== undefined) return message.document.file_name ? `[文件 ${message.document.file_name}]` : '[文件]';
  if (message.voice !== undefined) return typeof message.voice.duration === 'number' ? `[语音 ${message.voice.duration} 秒]` : '[语音]';
  if (message.video !== undefined) return '[视频]';
  if (message.animation !== undefined) return '[动画]';
  if (message.audio !== undefined) return '[音频]';
  if (message.sticker !== undefined) return message.sticker.emoji ? `[贴纸 ${message.sticker.emoji}]` : '[贴纸]';
  return '';
}

/** Telegram voice 只认 ogg/opus（v6 §3.1）。 */
export function isOggOpusMime(mimeType: string | undefined): boolean {
  return mimeType === 'audio/ogg' || mimeType === 'audio/opus' || mimeType === 'application/ogg';
}

function isOggOpusPath(path: string): boolean {
  return /\.(ogg|oga|opus)$/i.test(path);
}

/** getFile 失败会重取一次（v6 §8）。返回 file_path 与（可能有的）file_size。 */
export async function getTelegramFilePath(api: TelegramApi, fileId: string): Promise<{ filePath: string; fileSize?: number }> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await api.getFile({ file_id: fileId });
      if (typeof file.file_path !== 'string' || !file.file_path) throw new Error('getFile 没有返回 file_path');
      return { filePath: file.file_path, ...(file.file_size === undefined ? {} : { fileSize: file.file_size }) };
    } catch (error) {
      last = error;
    }
  }
  throw new Error(`Telegram getFile 失败（重取一次仍失败）：${errorText(last)}`);
}

/** 下载一个 Telegram 文件（≤maxBytes，等于允许）。getFile 已经在 getTelegramFilePath 里重取一次。 */
export async function downloadTelegramFile(api: TelegramApi, fileId: string, maxBytes: number): Promise<Buffer> {
  const { filePath, fileSize } = await getTelegramFilePath(api, fileId);
  if (fileSize !== undefined && fileSize > maxBytes) throw new TelegramFileTooLargeError(fileSize, maxBytes);
  return api.downloadFile(filePath, { maxBytes });
}

/** 出站可发的本地文件判定（roomFilesOnly 同款：真实路径必须在 roomDir 内；大小上限；voice 只认 ogg/opus）。 */
export type TelegramOutboundKind = 'photo' | 'file' | 'voice' | 'video';
export type TelegramOutboundCheck =
  | { ok: true; path: string; bytes: number }
  | { ok: false; message: string };

export function checkTelegramOutboundFile(
  path: string,
  kind: TelegramOutboundKind,
  options: { roomDir?: string; limits?: Partial<TelegramMediaLimits> } = {},
): TelegramOutboundCheck {
  const roomDir = options.roomDir;
  if (!roomDir) return { ok: false, message: '没有配置房间目录，发不了文件' };
  let room: string;
  let real: string;
  try {
    room = realpathSync(roomDir);
    real = realpathSync(resolve(room, path));
  } catch {
    return { ok: false, message: `文件不存在：${path}` };
  }
  if (!insideDir(room, real)) return { ok: false, message: `只能发她房间里的文件：${path}` };
  const stats = statSync(real);
  if (!stats.isFile()) return { ok: false, message: `不是文件：${path}` };
  const limit = kind === 'photo'
    ? (options.limits?.photo ?? TELEGRAM_PHOTO_SEND_LIMIT)
    : (options.limits?.file ?? TELEGRAM_FILE_SEND_LIMIT);
  if (stats.size > limit) return { ok: false, message: `${kind === 'photo' ? '照片' : '文件'} ${path} 超过 ${limit} 字节上限（${stats.size} 字节）` };
  if (kind === 'voice' && !isOggOpusPath(real)) return { ok: false, message: `语音只认 ogg/opus：${path}` };
  return { ok: true, path: real, bytes: stats.size };
}

export interface TelegramMediaOptions {
  api: TelegramApi;
  /** 生产用 ctx.get('attachments')；测试可只给 store。 */
  ctx?: Context;
  store?: AttachmentStore;
  roomDir?: string;
  logger?: { warn(...args: unknown[]): void };
  limits?: Partial<TelegramMediaLimits>;
  /** 可选统一语音管线；传入时对已落盘的 ogg/opus 语音做转写，未传入保持原有保存提示。 */
  voice?: VoiceTranscriber;
}

export interface TelegramIncomingMedia {
  /** 给 home.ask loadImages 的 content blocks：当前图在前、引用图在后（各自独立块），失败提示也在内。 */
  blocks: ContentBlock[];
  hasMedia: boolean;
  /** 当语音通过统一管线成功转写时给出的显示文本（如 `[语音：...]`）。 */
  voiceText?: string;
}

export interface TelegramMedia {
  admit(message: TelegramMessage): Promise<TelegramIncomingMedia>;
  /** 相册（同一 media_group_id 的几条消息）合并处理：每条取最大尺寸的图，最多 12 张。 */
  admitAlbum(messages: readonly TelegramMessage[]): Promise<TelegramIncomingMedia>;
  /** 启动清理 <roomDir>/telegram收到的文件/*.tmp（v6 §8 半成品文件）。返回删了几个。 */
  cleanupTmp(): Promise<number>;
}

interface IncomingFileSpec {
  fileId: string;
  fileName: string;
  fileSize?: number;
  mimeType?: string;
  messageId?: string;
  durationSeconds?: number;
  /** 给人看的类型说明（如「语音」「语音（非 ogg/opus，按文件处理）」）。 */
  label: string;
}

function incomingFileSpecs(message: TelegramMessage): IncomingFileSpec[] {
  const id = message.message_id;
  const specs: IncomingFileSpec[] = [];
  // Bot API 的 animation 消息同时带 document（同一个文件）：只按 animation 算一次。
  if (message.document !== undefined && message.animation === undefined) {
    specs.push({
      fileId: message.document.file_id,
      fileName: safeTelegramFileName(message.document.file_name, `telegram-${id}-document`),
      ...(message.document.file_size === undefined ? {} : { fileSize: message.document.file_size }),
      ...(message.document.mime_type === undefined ? {} : { mimeType: message.document.mime_type }),
      label: '文件',
    });
  }
  if (message.voice !== undefined) {
    const oggOpus = isOggOpusMime(message.voice.mime_type);
    specs.push({
      fileId: message.voice.file_id,
      fileName: oggOpus ? `voice-${id}.ogg` : `voice-${id}.dat`,
      ...(message.voice.file_size === undefined ? {} : { fileSize: message.voice.file_size }),
      ...(message.voice.mime_type === undefined ? {} : { mimeType: message.voice.mime_type }),
      messageId: String(id),
      ...(typeof message.voice.duration === 'number' ? { durationSeconds: message.voice.duration } : {}),
      label: oggOpus ? '语音' : '语音（非 ogg/opus，按文件处理）',
    });
  }
  if (message.video !== undefined) {
    specs.push({
      fileId: message.video.file_id,
      fileName: safeTelegramFileName(message.video.file_name, `telegram-${id}-video`),
      ...(message.video.file_size === undefined ? {} : { fileSize: message.video.file_size }),
      ...(message.video.mime_type === undefined ? {} : { mimeType: message.video.mime_type }),
      label: '视频',
    });
  }
  if (message.animation !== undefined) {
    specs.push({
      fileId: message.animation.file_id,
      fileName: safeTelegramFileName(message.animation.file_name, `telegram-${id}-animation`),
      ...(message.animation.file_size === undefined ? {} : { fileSize: message.animation.file_size }),
      ...(message.animation.mime_type === undefined ? {} : { mimeType: message.animation.mime_type }),
      label: '动画',
    });
  }
  if (message.audio !== undefined) {
    specs.push({
      fileId: message.audio.file_id,
      fileName: safeTelegramFileName(message.audio.file_name, `telegram-${id}-audio`),
      ...(message.audio.file_size === undefined ? {} : { fileSize: message.audio.file_size }),
      ...(message.audio.mime_type === undefined ? {} : { mimeType: message.audio.mime_type }),
      label: '音频',
    });
  }
  if (message.sticker !== undefined && (message.sticker.is_animated || message.sticker.is_video)) {
    specs.push({
      fileId: message.sticker.file_id,
      fileName: message.sticker.is_animated ? `sticker-${message.sticker.file_unique_id}.tgs` : `sticker-${message.sticker.file_unique_id}.webm`,
      ...(message.sticker.file_size === undefined ? {} : { fileSize: message.sticker.file_size }),
      label: message.sticker.is_animated ? '贴纸（tgs）' : '贴纸（webm）',
    });
  }
  return specs;
}

export function createTelegramMedia(deps: TelegramMediaOptions): TelegramMedia {
  const limits: TelegramMediaLimits = { ...TELEGRAM_MEDIA_LIMITS, ...deps.limits };
  const logWarn = deps.logger?.warn?.bind(deps.logger) ?? (() => {});
  const attachmentStore = (): AttachmentStore | undefined => deps.store ?? (deps.ctx?.get('attachments') as AttachmentStore | undefined);

  async function readImage(fileId: string, declaredSize: number | undefined, caption: string): Promise<ContentBlock[] | undefined> {
    if (declaredSize !== undefined && declaredSize > limits.inbound) {
      logWarn(`Telegram 图片超过 ${limits.inbound} 字节上限（${declaredSize}），未能读取`);
      return undefined;
    }
    const store = attachmentStore();
    if (!store) {
      logWarn('Telegram 图片没有可用的附件存储，未能读取');
      return undefined;
    }
    try {
      const data = await downloadTelegramFile(deps.api, fileId, limits.inbound);
      const [ref] = await keepImages(store, [{ data, name: 'telegram-图片' }]);
      if (!ref) return undefined;
      return shownImage(caption, ref);
    } catch (error) {
      logWarn(`Telegram 图片读取失败：${errorText(error)}`);
      return undefined;
    }
  }

  async function saveFile(spec: IncomingFileSpec): Promise<{ block: ContentBlock; voiceText?: string }> {
    const meta = JSON.stringify({ file_id: spec.fileId, file_name: spec.fileName, ...(spec.mimeType ? { mime_type: spec.mimeType } : {}), ...(spec.fileSize === undefined ? {} : { file_size: spec.fileSize }) });
    if (spec.fileSize !== undefined && spec.fileSize > limits.inbound) {
      return { block: { type: 'text', text: `Telegram ${spec.label}未能读取（超过 20 MB 上限）：${meta}` } };
    }
    if (!deps.roomDir) return { block: { type: 'text', text: `Telegram ${spec.label}未能读取（没有配置房间目录）：${meta}` } };
    try {
      const data = await downloadTelegramFile(deps.api, spec.fileId, limits.inbound);
      const room = resolve(deps.roomDir);
      const directory = join(room, TELEGRAM_ROOM_FILES_DIR);
      await mkdir(directory, { recursive: true });
      const base = safeTelegramFileName(spec.fileName, `telegram-${spec.fileId}`);
      const ext = extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      let saved: string | undefined;
      for (let attempt = 0; attempt < 1000; attempt++) {
        const candidate = attempt === 0 ? base : `${stem}-${attempt + 1}${ext}`;
        const target = join(directory, candidate);
        if (!insideDir(directory, target)) throw new Error('非法文件名');
        if (existsSync(target)) continue;
        const tmp = `.${candidate}.${process.pid}.${attempt}.tmp`;
        try {
          await writeFile(join(directory, tmp), data, { flag: 'wx' });
          await rename(join(directory, tmp), target);
          saved = target;
          break;
        } catch (error) {
          await rm(join(directory, tmp), { force: true }).catch(() => {});
          if (existsSync(target)) continue;
          throw error;
        }
      }
      if (saved === undefined) throw new Error('同名文件过多，未能分配文件名');
      let voiceNote = '';
      let voiceText: string | undefined;
      if (deps.voice && spec.label === '语音') {
        const format = spec.mimeType ? voiceFormatFromMime(spec.mimeType) : voiceFormatFromPath(saved);
        const transcript = await deps.voice.transcribe({
          source: 'channel',
          channel: 'telegram',
          ...(spec.messageId !== undefined ? { messageId: spec.messageId } : {}),
          ...(spec.durationSeconds !== undefined ? { durationSeconds: spec.durationSeconds } : {}),
          format: format === 'unknown' ? voiceFormatFromPath(saved) : format,
          ...(spec.mimeType !== undefined ? { mimeType: spec.mimeType } : {}),
          audioPath: saved,
        });
        const formatted = formatVoiceTranscript(transcript, { ...(spec.durationSeconds !== undefined ? { durationSeconds: spec.durationSeconds } : {}) });
        voiceNote = `\n${formatted}`;
        if (transcript.status === 'ok' && transcript.text.trim()) voiceText = formatted;
      }
      return { block: { type: 'text', text: `Telegram ${spec.label}已保存到 ${saved}：${meta}${voiceNote}` }, ...(voiceText ? { voiceText } : {}) };
    } catch (error) {
      return { block: { type: 'text', text: `Telegram ${spec.label}未能读取：${errorText(error)}；${meta}` } };
    }
  }

  async function admit(message: TelegramMessage): Promise<TelegramIncomingMedia> {
    const blocks: ContentBlock[] = [];
    let hasMedia = false;

    const photo = largestPhoto(message.photo);
    if (photo) {
      hasMedia = true;
      const image = await readImage(photo.file_id, photo.file_size, '下面这张是本次收到的 Telegram 图片。');
      if (image) blocks.push(...image);
      else blocks.push({ type: 'text', text: '本次有 Telegram 图片未能读取，请勿假装看过。' });
    }

    if (message.sticker !== undefined && !message.sticker.is_animated && !message.sticker.is_video) {
      hasMedia = true;
      const image = await readImage(message.sticker.file_id, message.sticker.file_size, '下面这张是 Telegram 贴纸（webp）。');
      if (image) blocks.push(...image);
      else blocks.push({ type: 'text', text: '本次有 Telegram 贴纸未能读取，请勿假装看过。' });
    }

    let voiceText: string | undefined;
    for (const spec of incomingFileSpecs(message)) {
      hasMedia = true;
      const saved = await saveFile(spec);
      blocks.push(saved.block);
      if (saved.voiceText) voiceText = saved.voiceText;
    }

    // §10.4：引用图放在当前图之后（各自独立块）。
    if (message.reply_to_message?.photo !== undefined) {
      const quotePhoto = largestPhoto(message.reply_to_message.photo);
      if (quotePhoto) {
        const image = await readImage(quotePhoto.file_id, quotePhoto.file_size, '下面这张是引用消息里的 Telegram 图片。');
        if (image) blocks.push(...image);
        else blocks.push({ type: 'text', text: '[引用图片未能读取]' });
      }
    }

    return { blocks, hasMedia, ...(voiceText ? { voiceText } : {}) };
  }

  async function admitAlbum(messages: readonly TelegramMessage[]): Promise<TelegramIncomingMedia> {
    const album = mergeTelegramAlbum(messages);
    const blocks: ContentBlock[] = [];
    let hasMedia = false;
    for (const [index, photo] of album.photos.entries()) {
      hasMedia = true;
      const image = await readImage(photo.file_id, photo.file_size, `下面这张是相册里的第 ${index + 1} 张 Telegram 图片。`);
      if (image) blocks.push(...image);
      else blocks.push({ type: 'text', text: '本次有 Telegram 图片未能读取，请勿假装看过。' });
    }
    for (const message of album.messages) {
      for (const spec of incomingFileSpecs(message)) {
        hasMedia = true;
        blocks.push((await saveFile(spec)).block);
      }
    }
    return { blocks, hasMedia };
  }

  async function cleanupTmp(): Promise<number> {
    if (!deps.roomDir) return 0;
    const directory = join(resolve(deps.roomDir), TELEGRAM_ROOM_FILES_DIR);
    let names: string[];
    try { names = readdirSync(directory); } catch { return 0; }
    let removed = 0;
    for (const name of names) {
      if (!name.endsWith('.tmp')) continue;
      try { await rm(join(directory, name), { force: true }); removed += 1; } catch { /* best effort */ }
    }
    return removed;
  }

  return { admit, admitAlbum, cleanupTmp };
}

export interface TelegramAlbumMerge {
  /** 前 limit 条消息。 */
  messages: TelegramMessage[];
  /** 每条消息取最大尺寸的那张，最多 limit 张（相册 ≤12，v6 §8）。 */
  photos: TelegramPhotoSize[];
  /** caption 作正文：第一条非空 caption。 */
  caption: string;
}

/**
 * 相册（media_group_id）合并的纯函数：最多取前 limit 条消息，每条的 photo 取最大尺寸，caption 作正文。
 */
export function mergeTelegramAlbum(messages: readonly TelegramMessage[], limit = TELEGRAM_ALBUM_LIMIT): TelegramAlbumMerge {
  const kept = messages.slice(0, limit);
  const photos = kept.map(message => largestPhoto(message.photo)).filter((photo): photo is TelegramPhotoSize => photo !== undefined);
  const caption = kept.find(message => (message.caption ?? '').trim() !== '')?.caption?.trim() ?? '';
  return { messages: kept, photos, caption };
}
