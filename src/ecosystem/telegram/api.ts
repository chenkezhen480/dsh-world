/**
 * Telegram Bot API 的传输层（M1）。
 *
 * - `apiBase` 只供测试注入（默认 https://api.telegram.org），不进用户配置（v6 §10.1）。
 * - 用 Node 全局 fetch（DSH 启动时已装全局 dispatcher，代理继承），不引入新依赖。
 * - 非 ok 响应统一成 TelegramApiError：401 / 409 / 429 / 403 / 400 / 5xx / 超时 / 网络错误各有 `kind`，
 *   429 带 `retryAfter`（秒）与 `retryAfterMs`。
 * - 文本按 Unicode 码点计长，1–4096（v6 §3.4）；纯文本发送，不默认传 parse_mode（v6 未规定解析模式）。
 * - 出站媒体（M4）：本地文件走 multipart/form-data（FormData + Blob，fetch 自定 boundary）；file_id / URL 仍走 JSON。
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';

export type TelegramParseMode = 'Markdown' | 'MarkdownV2' | 'HTML';

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  added_to_attachment_menu?: boolean;
  can_join_groups?: boolean;
  can_read_all_group_messages?: boolean;
  supports_inline_queries?: boolean;
  can_connect_to_business?: boolean;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
  is_forum?: boolean;
}

export interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
  user?: TelegramUser;
  language?: string;
  custom_emoji_id?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramSticker {
  file_id: string;
  file_unique_id: string;
  type: string;
  width: number;
  height: number;
  is_animated: boolean;
  is_video: boolean;
  emoji?: string;
  set_name?: string;
  file_size?: number;
}

export interface TelegramDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramVoice {
  file_id: string;
  file_unique_id: string;
  duration: number;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramVideo {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  duration: number;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramAnimation {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  duration: number;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramAudio {
  file_id: string;
  file_unique_id: string;
  duration: number;
  performer?: string;
  title?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  sender_chat?: TelegramChat;
  date: number;
  chat: TelegramChat;
  is_topic_message?: boolean;
  is_automatic_forward?: boolean;
  reply_to_message?: TelegramMessage;
  edit_date?: number;
  media_group_id?: string;
  author_signature?: string;
  forward_origin?: unknown;
  text?: string;
  entities?: TelegramMessageEntity[];
  caption?: string;
  caption_entities?: TelegramMessageEntity[];
  photo?: TelegramPhotoSize[];
  sticker?: TelegramSticker;
  document?: TelegramDocument;
  voice?: TelegramVoice;
  video?: TelegramVideo;
  animation?: TelegramAnimation;
  audio?: TelegramAudio;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
  callback_query?: unknown;
  my_chat_member?: unknown;
  chat_member?: unknown;
  chat_join_request?: unknown;
}

export interface TelegramFile {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
  file_path?: string;
}

export interface TelegramGetUpdatesParams {
  offset?: number;
  limit?: number;
  timeout?: number;
  allowed_updates?: string[];
}

export interface TelegramReplyParameters {
  message_id: number;
  chat_id?: number | string;
  allow_sending_without_reply?: boolean;
  quote?: string;
  quote_parse_mode?: TelegramParseMode;
  quote_entities?: TelegramMessageEntity[];
  quote_position?: number;
}

export interface TelegramSendBase {
  chat_id: number | string;
  message_thread_id?: number;
  disable_notification?: boolean;
  protect_content?: boolean;
  allow_paid_broadcast?: boolean;
  reply_parameters?: TelegramReplyParameters;
  reply_markup?: unknown;
}

export interface TelegramSendMessageParams extends TelegramSendBase {
  text: string;
  parse_mode?: TelegramParseMode;
  entities?: TelegramMessageEntity[];
  link_preview_options?: unknown;
}

export interface TelegramSendPhotoParams extends TelegramSendBase {
  photo: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  has_spoiler?: boolean;
  show_caption_above_media?: boolean;
}

export interface TelegramSendDocumentParams extends TelegramSendBase {
  document: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  disable_content_type_detection?: boolean;
}

export interface TelegramSendVoiceParams extends TelegramSendBase {
  voice: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  duration?: number;
}

export interface TelegramSendVideoParams extends TelegramSendBase {
  video: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  duration?: number;
  width?: number;
  height?: number;
  supports_streaming?: boolean;
  has_spoiler?: boolean;
  show_caption_above_media?: boolean;
}

export interface TelegramSendAnimationParams extends TelegramSendBase {
  animation: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  duration?: number;
  width?: number;
  height?: number;
  has_spoiler?: boolean;
  show_caption_above_media?: boolean;
}

export interface TelegramSendStickerParams extends TelegramSendBase {
  sticker: string;
}

export interface TelegramInputMediaPhoto {
  type: 'photo';
  media: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  has_spoiler?: boolean;
  show_caption_above_media?: boolean;
}

export interface TelegramInputMediaVideo {
  type: 'video';
  media: string;
  caption?: string;
  parse_mode?: TelegramParseMode;
  caption_entities?: TelegramMessageEntity[];
  duration?: number;
  width?: number;
  height?: number;
  supports_streaming?: boolean;
  has_spoiler?: boolean;
  show_caption_above_media?: boolean;
}

export type TelegramInputMedia = TelegramInputMediaPhoto | TelegramInputMediaVideo;

export interface TelegramSendMediaGroupParams {
  chat_id: number | string;
  media: TelegramInputMedia[];
  message_thread_id?: number;
  disable_notification?: boolean;
  protect_content?: boolean;
  allow_paid_broadcast?: boolean;
  reply_parameters?: TelegramReplyParameters;
}

export type TelegramReactionType =
  | { type: 'emoji'; emoji: string }
  | { type: 'custom_emoji'; custom_emoji_id: string };

export interface TelegramSetMessageReactionParams {
  chat_id: number | string;
  message_id: number;
  reaction?: TelegramReactionType[];
  is_big?: boolean;
}

export interface TelegramDeleteMessageParams {
  chat_id: number | string;
  message_id: number;
}

export interface TelegramGetFileParams {
  file_id: string;
}

/** Bot API 的 ChatMember：只取成员身份要用到的三项（状态、用户、自定义头衔）。 */
export interface TelegramChatMember {
  status: string;
  user: TelegramUser;
  custom_title?: string;
}

export interface TelegramGetChatAdministratorsParams {
  chat_id: number | string;
}

export type TelegramApiErrorKind =
  | 'unauthorized'
  | 'conflict'
  | 'rate_limit'
  | 'forbidden'
  | 'bad_request'
  | 'server'
  | 'network'
  | 'timeout'
  | 'invalid_response'
  | 'unknown';

/** 401 = token 失效，409 = getUpdates 被别的消费者占用，429 = 按 retry_after 退避，其余按 Telegram error_code 归类。 */
export class TelegramApiError extends Error {
  readonly kind: TelegramApiErrorKind;
  readonly errorCode: number | undefined;
  readonly description: string;
  readonly method: string;
  readonly retryAfter: number | undefined;

  constructor(init: { kind: TelegramApiErrorKind; method: string; message: string; errorCode?: number; description?: string; retryAfter?: number; cause?: unknown }) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'TelegramApiError';
    this.kind = init.kind;
    this.errorCode = init.errorCode;
    this.description = init.description ?? '';
    this.method = init.method;
    this.retryAfter = init.retryAfter;
  }

  /** 429 的 retry_after（秒）换算成毫秒。 */
  get retryAfterMs(): number | undefined {
    return this.retryAfter === undefined ? undefined : this.retryAfter * 1000;
  }
}

export function telegramRetryAfterMs(error: unknown): number | undefined {
  return error instanceof TelegramApiError ? error.retryAfterMs : undefined;
}

/** 文件超过调用方给的字节上限。 */
export class TelegramFileTooLargeError extends Error {
  readonly size: number;
  readonly limit: number;
  constructor(size: number, limit: number) {
    super(`Telegram 文件 ${size} 字节超过 ${limit} 字节上限`);
    this.name = 'TelegramFileTooLargeError';
    this.size = size;
    this.limit = limit;
  }
}

export const TELEGRAM_API_BASE = 'https://api.telegram.org';
/** 单条文本上限，按 Unicode 码点计（v6 §3.4）。 */
export const TELEGRAM_TEXT_LIMIT = 4096;
/** 图片/文件 caption 上限。 */
export const TELEGRAM_CAPTION_LIMIT = 1024;

export function telegramTextLength(text: string): number {
  return Array.from(text).length;
}

export function assertTelegramText(text: string, limit = TELEGRAM_TEXT_LIMIT): void {
  if (typeof text !== 'string') throw new TypeError('Telegram 文本必须是字符串');
  const length = telegramTextLength(text);
  if (length < 1) throw new RangeError('Telegram 单条文本不能为空');
  if (length > limit) throw new RangeError(`Telegram 单条文本最多 ${limit} 字（当前 ${length}）`);
}

export function assertTelegramCaption(caption: string | undefined): void {
  if (caption === undefined) return;
  const length = telegramTextLength(caption);
  if (length > TELEGRAM_CAPTION_LIMIT) throw new RangeError(`Telegram caption 最多 ${TELEGRAM_CAPTION_LIMIT} 字（当前 ${length}）`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const KIND_BY_CODE: Record<number, TelegramApiErrorKind> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  409: 'conflict',
  429: 'rate_limit',
};

export function telegramErrorKind(code: number): TelegramApiErrorKind {
  return KIND_BY_CODE[code] ?? (code >= 500 ? 'server' : 'unknown');
}

const KIND_LABELS: Record<TelegramApiErrorKind, string> = {
  unauthorized: 'Telegram token 无效或已失效（401）',
  conflict: 'Telegram getUpdates 被另一个消费者占用（409）',
  rate_limit: 'Telegram API 限流（429）',
  forbidden: 'Telegram 拒绝访问（403）',
  bad_request: 'Telegram API 请求无效（400）',
  server: 'Telegram API 服务错误',
  network: 'Telegram API 网络错误',
  timeout: 'Telegram API 超时',
  invalid_response: 'Telegram API 返回无效',
  unknown: 'Telegram API 错误',
};

function envelopeError(method: string, status: number, payload: unknown): TelegramApiError {
  const record = isRecord(payload) ? payload : {};
  const errorCode = typeof record.error_code === 'number' ? record.error_code : status;
  const description = typeof record.description === 'string' ? record.description : `HTTP ${status}`;
  const parameters = isRecord(record.parameters) ? record.parameters : undefined;
  const retryAfter = parameters !== undefined && typeof parameters.retry_after === 'number' ? parameters.retry_after : undefined;
  const kind = telegramErrorKind(errorCode);
  const label = kind === 'server' ? `${KIND_LABELS.server}（${errorCode}）` : kind === 'unknown' ? `${KIND_LABELS.unknown}（${errorCode}）` : KIND_LABELS[kind];
  const suffix = kind === 'rate_limit' && retryAfter !== undefined ? `，${retryAfter} 秒后重试` : '';
  const message = `${label}${suffix}：${description}`;
  return new TelegramApiError({
    kind, method, message, errorCode, description,
    ...(retryAfter === undefined ? {} : { retryAfter }),
  });
}

function networkOrTimeout(method: string, aborted: boolean, timeoutMs: number, cause: unknown): TelegramApiError {
  if (aborted) return new TelegramApiError({ kind: 'timeout', method, message: `Telegram API ${method} 超时（${timeoutMs}ms）`, cause });
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new TelegramApiError({ kind: 'network', method, message: `Telegram API ${method} 网络错误：${detail}`, cause });
}

export interface TelegramApiOptions {
  token: string;
  /** 测试注入：默认 https://api.telegram.org；不进用户配置。 */
  apiBase?: string;
  /** 单次请求超时（默认 30 秒；getUpdates 按长轮询 timeout 另加宽限）。 */
  timeoutMs?: number;
  longPollGraceMs?: number;
}

export interface TelegramApi {
  readonly apiBase: string;
  getMe(): Promise<TelegramUser>;
  getUpdates(params?: TelegramGetUpdatesParams): Promise<TelegramUpdate[]>;
  sendMessage(params: TelegramSendMessageParams): Promise<TelegramMessage>;
  sendPhoto(params: TelegramSendPhotoParams): Promise<TelegramMessage>;
  sendDocument(params: TelegramSendDocumentParams): Promise<TelegramMessage>;
  sendVoice(params: TelegramSendVoiceParams): Promise<TelegramMessage>;
  sendVideo(params: TelegramSendVideoParams): Promise<TelegramMessage>;
  sendAnimation(params: TelegramSendAnimationParams): Promise<TelegramMessage>;
  sendSticker(params: TelegramSendStickerParams): Promise<TelegramMessage>;
  sendMediaGroup(params: TelegramSendMediaGroupParams): Promise<TelegramMessage[]>;
  setMessageReaction(params: TelegramSetMessageReactionParams): Promise<boolean>;
  deleteMessage(params: TelegramDeleteMessageParams): Promise<boolean>;
  getFile(params: TelegramGetFileParams): Promise<TelegramFile>;
  /** 群管理员名单（Bot API 没有成员枚举，只有管理员可查）。 */
  getChatAdministrators(params: TelegramGetChatAdministratorsParams): Promise<TelegramChatMember[]>;
  /** /file/bot<token>/<file_path> 的下载地址（getFile 返回的 file_path）。 */
  fileUrl(filePath: string): string;
  downloadFile(filePath: string, options?: { maxBytes?: number; timeoutMs?: number }): Promise<Buffer>;
}

export function createTelegramApi(options: TelegramApiOptions): TelegramApi {
  const token = typeof options.token === 'string' ? options.token.trim() : '';
  if (!token) throw new TypeError('Telegram token 不能为空');
  const apiBase = (options.apiBase ?? TELEGRAM_API_BASE).replace(/\/+$/, '');
  const defaultTimeoutMs = options.timeoutMs ?? 30_000;
  const longPollGraceMs = options.longPollGraceMs ?? 15_000;

  const methodUrl = (method: string) => `${apiBase}/bot${token}/${method}`;
  const fileUrl = (filePath: string) => `${apiBase}/file/bot${token}/${filePath.split('/').map(encodeURIComponent).join('/')}`;

  /** 只有真的本地文件才走 multipart 上传；file_id / http(s) URL / attach:// 仍走 JSON。 */
  function localFilePath(value: string): string | undefined {
    if (typeof value !== 'string' || value === '' || /^(?:https?:\/\/|attach:\/\/)/i.test(value)) return undefined;
    try {
      if (existsSync(value) && statSync(value).isFile()) return value;
    } catch { /* 不存在就当 file_id */ }
    return undefined;
  }

  function appendFormValue(form: FormData, key: string, value: unknown): void {
    if (value === undefined) return;
    if (typeof value === 'object' && value !== null) form.append(key, JSON.stringify(value));
    else form.append(key, String(value));
  }

  function paramsToForm(params: object): FormData {
    const form = new FormData();
    for (const [key, value] of Object.entries(params)) appendFormValue(form, key, value);
    return form;
  }

  /**
   * Multipart body from a local file without reading it into memory (Node fetch accepts a ReadableStream
   * with `duplex: 'half'`). Field boundary is random and stable for this request.
   */
  function filePartBody(fields: Array<[string, string]>, fileField: string, filePath: string, fileName: string): { body: ReadableStream<Uint8Array>; contentType: string } {
    const boundary = `----dshworld${randomUUID().replaceAll('-', '')}`;
    const safeName = fileName.replace(/[\r\n"]/g, '_');
    const head = Buffer.from(
      fields.map(([key, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`).join('')
      + `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${safeName}"\r\n`
      + 'Content-Type: application/octet-stream\r\n\r\n',
      'utf8',
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield head;
      for await (const chunk of createReadStream(filePath)) yield chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
      yield tail;
    }
    const body = Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>;
    return { body, contentType: `multipart/form-data; boundary=${boundary}` };
  }

  /** multipart with several files (sendMediaGroup): fields + N file parts in one streaming body. */
  function multiFilePartBody(fields: Array<[string, string]>, files: Array<{ field: string; path: string }>): { body: ReadableStream<Uint8Array>; contentType: string } {
    const boundary = `----dshworld${randomUUID().replaceAll('-', '')}`;
    const head = Buffer.from(
      fields.map(([key, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`).join(''),
      'utf8',
    );
    const tail = Buffer.from(`--${boundary}--\r\n`, 'utf8');
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield head;
      for (const file of files) {
        const safeName = basename(file.path).replace(/[\r\n"]/g, '_');
        yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${safeName}"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8');
        for await (const chunk of createReadStream(file.path)) yield chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
        yield Buffer.from('\r\n', 'utf8');
      }
      yield tail;
    }
    const body = Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>;
    return { body, contentType: `multipart/form-data; boundary=${boundary}` };
  }

  /** multipart/form-data 上传（流式文件体，避免 50MB 全量进内存）。 */
  async function upload<T>(method: string, body: FormData | { body: ReadableStream<Uint8Array>; contentType: string }, timeoutMs = defaultTimeoutMs): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      let response: Response;
      try {
        const init = body instanceof FormData
          ? { method: 'POST', body, signal: controller.signal }
          : { method: 'POST', body: body.body, headers: { 'content-type': body.contentType }, signal: controller.signal, duplex: 'half' } as RequestInit;
        response = await fetch(methodUrl(method), init);
      } catch (cause) {
        throw networkOrTimeout(method, controller.signal.aborted, timeoutMs, cause);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (cause) {
        throw new TelegramApiError({ kind: 'invalid_response', method, message: `Telegram API ${method} 返回的不是 JSON（HTTP ${response.status}）`, errorCode: response.status, cause });
      }
      if (isRecord(payload) && payload.ok === true) return payload.result as T;
      throw envelopeError(method, response.status, payload);
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendUploaded<T>(method: string, field: string, file: string, rest: object): Promise<T> {
    const fields: Array<[string, string]> = [];
    for (const [key, value] of Object.entries(rest)) {
      if (value === undefined) continue;
      fields.push([key, typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)]);
    }
    return upload<T>(method, filePartBody(fields, field, file, basename(file)));
  }

  async function call<T>(method: string, params: unknown, timeoutMs = defaultTimeoutMs): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      let response: Response;
      try {
        response = await fetch(methodUrl(method), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(params ?? {}),
          signal: controller.signal,
        });
      } catch (cause) {
        throw networkOrTimeout(method, controller.signal.aborted, timeoutMs, cause);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (cause) {
        throw new TelegramApiError({ kind: 'invalid_response', method, message: `Telegram API ${method} 返回的不是 JSON（HTTP ${response.status}）`, errorCode: response.status, cause });
      }
      if (isRecord(payload) && payload.ok === true) return payload.result as T;
      throw envelopeError(method, response.status, payload);
    } finally {
      clearTimeout(timer);
    }
  }

  async function downloadFile(filePath: string, downloadOptions?: { maxBytes?: number; timeoutMs?: number }): Promise<Buffer> {
    const timeoutMs = downloadOptions?.timeoutMs ?? defaultTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      let response: Response;
      try {
        response = await fetch(fileUrl(filePath), { signal: controller.signal });
      } catch (cause) {
        throw networkOrTimeout('downloadFile', controller.signal.aborted, timeoutMs, cause);
      }
      if (!response.ok) {
        let payload: unknown;
        try { payload = await response.json(); } catch { /* 不是 Telegram 的 JSON 错误信封 */ }
        throw envelopeError('downloadFile', response.status, payload);
      }
      const maxBytes = downloadOptions?.maxBytes;
      if (maxBytes !== undefined) {
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > maxBytes) throw new TelegramFileTooLargeError(declared, maxBytes);
      }
      // Read the body in chunks so a missing/lying content-length cannot balloon memory; abort as soon as the cap is crossed.
      if (!response.body) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (maxBytes !== undefined && bytes.byteLength > maxBytes) throw new TelegramFileTooLargeError(bytes.byteLength, maxBytes);
        return bytes;
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (maxBytes !== undefined && total > maxBytes) throw new TelegramFileTooLargeError(total, maxBytes);
          chunks.push(value);
        }
      } finally {
        void reader.cancel().catch(() => undefined);
      }
      return Buffer.concat(chunks, total);
    } finally {
      clearTimeout(timer);
    }
  }

  const api: TelegramApi = {
    apiBase,
    getMe: () => call<TelegramUser>('getMe', {}),
    getUpdates: (params = {}) => {
      const timeout = params.timeout ?? 30;
      const requestTimeout = timeout > 0 ? timeout * 1000 + longPollGraceMs : defaultTimeoutMs;
      return call<TelegramUpdate[]>('getUpdates', { ...params, timeout }, requestTimeout);
    },
    sendMessage: async (params) => {
      assertTelegramText(params.text);
      return call<TelegramMessage>('sendMessage', params);
    },
    sendPhoto: async (params) => {
      assertTelegramCaption(params.caption);
      const file = localFilePath(params.photo);
      if (file === undefined) return call<TelegramMessage>('sendPhoto', params);
      const { photo: _photo, ...rest } = params;
      return sendUploaded<TelegramMessage>('sendPhoto', 'photo', file, rest);
    },
    sendDocument: async (params) => {
      assertTelegramCaption(params.caption);
      const file = localFilePath(params.document);
      if (file === undefined) return call<TelegramMessage>('sendDocument', params);
      const { document: _document, ...rest } = params;
      return sendUploaded<TelegramMessage>('sendDocument', 'document', file, rest);
    },
    sendVoice: async (params) => {
      assertTelegramCaption(params.caption);
      const file = localFilePath(params.voice);
      if (file === undefined) return call<TelegramMessage>('sendVoice', params);
      const { voice: _voice, ...rest } = params;
      return sendUploaded<TelegramMessage>('sendVoice', 'voice', file, rest);
    },
    sendVideo: async (params) => {
      assertTelegramCaption(params.caption);
      const file = localFilePath(params.video);
      if (file === undefined) return call<TelegramMessage>('sendVideo', params);
      const { video: _video, ...rest } = params;
      return sendUploaded<TelegramMessage>('sendVideo', 'video', file, rest);
    },
    sendAnimation: async (params) => {
      assertTelegramCaption(params.caption);
      const file = localFilePath(params.animation);
      if (file === undefined) return call<TelegramMessage>('sendAnimation', params);
      const { animation: _animation, ...rest } = params;
      return sendUploaded<TelegramMessage>('sendAnimation', 'animation', file, rest);
    },
    sendSticker: (params) => {
      const file = localFilePath(params.sticker);
      if (file === undefined) return call<TelegramMessage>('sendSticker', params);
      const { sticker: _sticker, ...rest } = params;
      return sendUploaded<TelegramMessage>('sendSticker', 'sticker', file, rest);
    },
    sendMediaGroup: async (params) => {
      if (!Array.isArray(params.media) || params.media.length < 2 || params.media.length > 10) throw new RangeError('Telegram sendMediaGroup 需要 2–10 个媒体');
      for (const media of params.media) assertTelegramCaption(media.caption);
      const files: { field: string; path: string }[] = [];
      const media = params.media.map(item => {
        const path = localFilePath(item.media);
        if (path === undefined) return item;
        const field = `file${files.length}`;
        files.push({ field, path });
        return { ...item, media: `attach://${field}` };
      });
      if (files.length === 0) return call<TelegramMessage[]>('sendMediaGroup', params);
      const { media: _media, ...rest } = params;
      const fields: Array<[string, string]> = [['media', JSON.stringify(media)]];
      for (const [key, value] of Object.entries(rest)) {
        if (value === undefined) continue;
        fields.push([key, typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)]);
      }
      return upload<TelegramMessage[]>('sendMediaGroup', multiFilePartBody(fields, files));
    },
    setMessageReaction: (params) => call<boolean>('setMessageReaction', params),
    deleteMessage: (params) => call<boolean>('deleteMessage', params),
    getFile: (params) => call<TelegramFile>('getFile', params),
    getChatAdministrators: (params) => call<TelegramChatMember[]>('getChatAdministrators', params),
    fileUrl,
    downloadFile,
  };
  return api;
}
