/**
 * 假 Telegram Bot API server（node:http，M1 测试用）。
 *
 * 支持：getMe / getUpdates / sendMessage / 其余发送族（只记录并回假消息）/ getFile /
 * GET /file/bot<token>/<path> 下载。可灌 update（可设 always 反复投递，模拟 offset 之后的重放）、
 * 可看已发请求。不需要真实 token（测试 token 自造）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TelegramUpdate } from '../../src/ecosystem/telegram/api.ts';

export interface FakeBotApiUploadedFile {
  name: string;
  bytes: Buffer;
}

export interface FakeBotApiCall {
  method: string;
  path: string;
  params: Record<string, unknown>;
  /** multipart 上传的文件字段（字段名 → name + bytes）；JSON 请求没有。 */
  files?: Record<string, FakeBotApiUploadedFile>;
  /** 请求的 content-type 原文（断言 multipart/form-data 用）。 */
  contentType?: string;
}

export interface FakeBotApiFile {
  file_id: string;
  file_path: string;
  bytes: Buffer;
  file_size?: number;
}

export interface FakeBotApiOptions {
  token?: string;
  botId?: number;
  botUsername?: string;
}

interface FakeFailure {
  errorCode: number;
  description: string;
  retryAfter?: number;
  /** 先放过这么多次正常请求，再开始报错（用来瞄准第 N 次调用）。 */
  skip?: number;
}

export interface FakeBotApi {
  url: string;
  token: string;
  botId: number;
  botUsername: string;
  calls: FakeBotApiCall[];
  pushUpdate(update: TelegramUpdate, options?: { always?: boolean }): void;
  addFile(file: FakeBotApiFile): void;
  failOnce(method: string, errorCode: number, description: string, options?: { retryAfter?: number; skip?: number }): void;
  hangOnce(method: string): void;
  requestsFor(method: string): FakeBotApiCall[];
  close(): Promise<void>;
}

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export async function startFakeBotApi(options: FakeBotApiOptions = {}): Promise<FakeBotApi> {
  const token = options.token ?? '123456:TEST-TOKEN';
  const botId = options.botId ?? 777;
  const botUsername = options.botUsername ?? 'test_bot';
  const calls: FakeBotApiCall[] = [];
  const queue: TelegramUpdate[] = [];
  const alwaysQueue: TelegramUpdate[] = [];
  const filesById = new Map<string, FakeBotApiFile>();
  const filesByPath = new Map<string, FakeBotApiFile>();
  const failuresByMethod = new Map<string, FakeFailure[]>();
  const hangCounts = new Map<string, number>();
  let nextMessageId = 10_000;

  function makeMessage(params: Record<string, unknown>): Record<string, unknown> {
    const chatId = typeof params.chat_id === 'number' ? params.chat_id : Number(params.chat_id ?? 0);
    return {
      message_id: nextMessageId++,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: 'private' },
      ...(typeof params.text === 'string' ? { text: params.text } : {}),
    };
  }

  async function readRequest(req: IncomingMessage): Promise<{ params: Record<string, unknown>; files: Record<string, FakeBotApiUploadedFile>; contentType: string }> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const buffer = Buffer.concat(chunks);
    const contentType = String(req.headers['content-type'] ?? '');
    if (contentType.toLowerCase().startsWith('multipart/form-data')) {
      const form = await new Response(buffer, { headers: { 'content-type': contentType } }).formData();
      const params: Record<string, unknown> = {};
      const files: Record<string, FakeBotApiUploadedFile> = {};
      for (const [key, value] of form.entries()) {
        if (typeof value === 'string') params[key] = value;
        else files[key] = { name: value.name, bytes: Buffer.from(await value.arrayBuffer()) };
      }
      return { params, files, contentType };
    }
    const raw = buffer.toString('utf8').trim();
    let params: Record<string, unknown> = {};
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) params = parsed as Record<string, unknown>;
      } catch { /* 不是 JSON → {} */ }
    }
    return { params, files: {}, contentType };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname.startsWith(`/file/bot${token}/`)) {
      const filePath = decodeURIComponent(pathname.slice(`/file/bot${token}/`.length));
      const file = filesByPath.get(filePath);
      if (!file) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(file.bytes.length) });
      res.end(file.bytes);
      return;
    }

    const botPrefix = `/bot${token}/`;
    if (req.method === 'POST' && pathname.startsWith(botPrefix)) {
      const method = pathname.slice(botPrefix.length);
      const requested = await readRequest(req);
      const params = requested.params;
      calls.push({
        method, path: pathname, params, contentType: requested.contentType,
        ...(Object.keys(requested.files).length ? { files: requested.files } : {}),
      });

      const hanging = hangCounts.get(method) ?? 0;
      if (hanging > 0) {
        hangCounts.set(method, hanging - 1);
        return; // 故意不回：让客户端超时
      }

      const failures = failuresByMethod.get(method);
      if (failures !== undefined && failures.length > 0) {
        const next = failures[0]!;
        if (next.skip !== undefined && next.skip > 0) next.skip -= 1;
        else {
          const failure = failures.shift()!;
          respondJson(res, failure.errorCode, {
            ok: false,
            error_code: failure.errorCode,
            description: failure.description,
            ...(failure.retryAfter === undefined ? {} : { parameters: { retry_after: failure.retryAfter } }),
          });
          return;
        }
      }

      if (method === 'getMe') {
        respondJson(res, 200, {
          ok: true,
          result: {
            id: botId,
            is_bot: true,
            first_name: 'Fake Bot',
            username: botUsername,
            can_join_groups: true,
            can_read_all_group_messages: false,
            supports_inline_queries: false,
          },
        });
        return;
      }

      if (method === 'getUpdates') {
        const offset = typeof params.offset === 'number' ? params.offset : undefined;
        const limit = typeof params.limit === 'number' ? params.limit : 100;
        const regular = queue.filter(update => offset === undefined || update.update_id >= offset);
        const result = [...alwaysQueue, ...regular]
          .sort((a, b) => a.update_id - b.update_id)
          .slice(0, limit);
        respondJson(res, 200, { ok: true, result });
        return;
      }

      if (method === 'sendMessage') {
        respondJson(res, 200, { ok: true, result: makeMessage(params) });
        return;
      }

      if (method === 'sendMediaGroup') {
        let media: unknown[] = Array.isArray(params.media) ? params.media : [];
        if (!Array.isArray(media) || media.length === 0) {
          try { const parsed: unknown = JSON.parse(String(params.media ?? '')); if (Array.isArray(parsed)) media = parsed; } catch { /* 不是 JSON */ }
        }
        respondJson(res, 200, { ok: true, result: media.map(() => makeMessage(params)) });
        return;
      }

      if (['sendPhoto', 'sendDocument', 'sendVoice', 'sendVideo', 'sendAnimation', 'sendSticker'].includes(method)) {
        respondJson(res, 200, { ok: true, result: makeMessage(params) });
        return;
      }

      if (method === 'setMessageReaction' || method === 'deleteMessage') {
        respondJson(res, 200, { ok: true, result: true });
        return;
      }

      if (method === 'getChatAdministrators') {
        respondJson(res, 200, { ok: true, result: [
          { status: 'creator', user: { id: 42, is_bot: false, first_name: 'Camden', username: 'camden' } },
          { status: 'administrator', user: { id: 99, is_bot: false, first_name: 'Admin', username: 'admin_user' } },
        ] });
        return;
      }

      if (method === 'getFile') {
        const fileId = String(params.file_id ?? '');
        const file = filesById.get(fileId);
        if (!file) {
          respondJson(res, 400, { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' });
          return;
        }
        respondJson(res, 200, {
          ok: true,
          result: { file_id: file.file_id, file_unique_id: `unique-${file.file_id}`, file_size: file.file_size ?? file.bytes.length, file_path: file.file_path },
        });
        return;
      }

      respondJson(res, 404, { ok: false, error_code: 404, description: `Not Found: ${method}` });
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch(error => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(error));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    botId,
    botUsername,
    calls,
    pushUpdate(update, pushOptions) {
      if (pushOptions?.always) alwaysQueue.push(update);
      else queue.push(update);
    },
    addFile(file) {
      filesById.set(file.file_id, file);
      filesByPath.set(file.file_path, file);
    },
    failOnce(method, errorCode, description, failOptions) {
      const list = failuresByMethod.get(method) ?? [];
      list.push({
        errorCode, description,
        ...(failOptions?.retryAfter === undefined ? {} : { retryAfter: failOptions.retryAfter }),
        ...(failOptions?.skip === undefined ? {} : { skip: failOptions.skip }),
      });
      failuresByMethod.set(method, list);
    },
    hangOnce(method) {
      hangCounts.set(method, (hangCounts.get(method) ?? 0) + 1);
    },
    requestsFor(method) {
      return calls.filter(call => call.method === method);
    },
    close() {
      return new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
