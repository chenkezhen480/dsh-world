// 原生 OneBot v11 WebSocket RPC 客户端：握手鉴权、echo 请求匹配、指数退避重连。

import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** Raised when an OneBot WebSocket request or bridge operation exceeds its timeout. */
export class OneBotTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(message: string, timeoutMs: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OneBotTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** Raised when the OneBot WebSocket connection closes or fails before completing an operation. */
export class OneBotConnectionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OneBotConnectionError';
  }
}

/** The socket closed after a request was sent but before its delivery could be confirmed. */
export class OneBotDeliveryUnknownError extends OneBotConnectionError {
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = 'OneBotDeliveryUnknownError';
  }
}

/** Raised when the OneBot server responds with failed status or non-zero retcode. */
export class OneBotApiError extends Error {
  readonly retcode: number;
  readonly status: string;
  readonly wording?: string;
  constructor(response: { status: string; retcode: number; wording?: string }) {
    super(response.wording || `OneBot API failed (retcode=${response.retcode})`);
    this.name = 'OneBotApiError';
    this.retcode = response.retcode;
    this.status = response.status;
    if (response.wording !== undefined) this.wording = response.wording;
  }
}

class SafeSocket extends WebSocket {
  override close(code?: number, reason?: string): void {
    // ws emits an error if close() cancels an in-flight handshake and nobody listens for error.
    if (this.readyState === WebSocket.CONNECTING) this.once('error', () => {});
    super.close(code, reason);
  }
}

export interface OneBotApiResponse {
  status: 'ok' | 'failed' | 'async';
  retcode: number;
  data: Loose;
  wording?: string;
  echo?: unknown;
}

interface PendingRequest {
  resolve(res: OneBotApiResponse): void;
  reject(err: Error): void;
}

function appendAccessToken(rawUrl: string, token?: string): string {
  if (!token) return rawUrl;
  const url = new URL(rawUrl);
  if (!url.searchParams.has('access_token')) url.searchParams.set('access_token', token);
  return url.toString();
}

function parseApiResponse(raw: Record<string, unknown>): OneBotApiResponse {
  const status = raw.status === 'ok' ? 'ok'
    : raw.status === 'failed' ? 'failed'
      : raw.status === 'async' ? 'async'
        : null;
  if (!status) throw new Error('OneBot response status is missing or invalid');
  const retcode = typeof raw.retcode === 'number' && Number.isFinite(raw.retcode)
    ? raw.retcode
    : (status === 'failed' ? -1 : status === 'async' ? 1 : 0);
  return {
    status,
    retcode,
    data: raw.data ?? null,
    echo: raw.echo,
    ...(typeof raw.wording === 'string' ? { wording: raw.wording } : {}),
  };
}

/** Stateful WebSocket client speaking the standard OneBot v11 JSON frame protocol. */
export class OneBotWsClient {
  readonly url: string;
  private readonly accessToken?: string;
  private readonly requestTimeoutMs: number;
  private socket: SafeSocket | null = null;
  private opening: Promise<void> | null = null;
  private rejectOpening: ((err: Error) => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private lifecycle: 'active' | 'closed' | 'disposed' = 'closed';
  private seq = 0;
  private readonly pending = new Map<string, PendingRequest>();

  onOpen?: () => void;
  onClose?: (info: { code?: number; reason?: string }) => void;
  onError?: (error: Error) => void;
  onEvent?: (event: Record<string, unknown>) => void;

  constructor(options: { url: string; accessToken?: string; requestTimeoutMs?: number }) {
    this.url = options.url;
    if (options.accessToken) this.accessToken = options.accessToken;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  connect(): Promise<void> {
    if (this.lifecycle === 'disposed') return Promise.reject(new OneBotConnectionError('OneBot WebSocket client disposed'));
    if (this.opening) return this.opening;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
    this.lifecycle = 'active';
    const headers = this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : undefined;
    const target = appendAccessToken(this.url, this.accessToken);
    const socket = new SafeSocket(target, headers ? { headers } : undefined);
    this.socket = socket;

    const opened = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (this.rejectOpening === settleErr) this.rejectOpening = null;
        if (err) reject(err);
        else resolve();
      };
      const settleErr = (err: Error) => settle(err);
      this.rejectOpening = settleErr;

      socket.on('open', () => {
        if (this.socket !== socket) return;
        this.reconnectAttempts = 0;
        settle();
        this.onOpen?.();
      });

      socket.on('message', (data: unknown) => {
        if (this.socket !== socket) return;
        this.handleMessage(data);
      });

      socket.on('error', (err: unknown) => {
        if (this.socket !== socket) return;
        this.onError?.(err instanceof Error ? err : new Error(String(err)));
      });

      socket.on('close', (...args: unknown[]) => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.opening = null;
        const code = typeof args[0] === 'number' ? args[0] : undefined;
        const rawReason = args[1];
        const reason = Buffer.isBuffer(rawReason) ? rawReason.toString('utf8') : typeof rawReason === 'string' ? rawReason : '';
        const err = new OneBotConnectionError(`OneBot WebSocket closed (code=${code ?? '?'}${reason ? `, reason=${reason}` : ''})`);
        settle(err);
        this.rejectAllPending(err);
        this.onClose?.({ ...(code !== undefined ? { code } : {}), reason });
        this.scheduleReconnect();
      });
    });

    this.opening = opened;
    return opened;
  }

  dispose(code = 1000, reason = 'normal'): void {
    this.lifecycle = 'disposed';
    this.close(code, reason);
  }

  close(code = 1000, reason = 'normal'): void {
    if (this.lifecycle !== 'disposed') this.lifecycle = 'closed';
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const err = new OneBotConnectionError('OneBot WebSocket client closed');
    const socket = this.socket;
    const rejectOpening = this.rejectOpening;
    this.socket = null;
    this.opening = null;
    this.rejectOpening = null;
    rejectOpening?.(err);
    this.rejectAllPending(err);
    if (socket && socket.readyState !== SafeSocket.CLOSED) {
      socket.once('close', (...args: unknown[]) => {
        const c = typeof args[0] === 'number' ? args[0] : undefined;
        const rawReason = args[1];
        const r = Buffer.isBuffer(rawReason) ? rawReason.toString('utf8') : typeof rawReason === 'string' ? rawReason : '';
        this.onClose?.({ ...(c !== undefined ? { code: c } : {}), reason: r });
      });
      socket.close(code, reason);
    }
  }

  async request(action: string, params: Record<string, unknown> = {}, timeoutMs = this.requestTimeoutMs): Promise<OneBotApiResponse> {
    await this.connect();
    const socket = this.socket;
    if (!socket || socket.readyState !== SafeSocket.OPEN) {
      throw new OneBotConnectionError('OneBot WebSocket is not open');
    }
    const echo = `dsh-onebot:${++this.seq}:${randomUUID().slice(0, 8)}`;
    const key = JSON.stringify(echo);
    return new Promise<OneBotApiResponse>((resolve, reject) => {
      const cleanup = () => {
        this.pending.delete(key);
        if (timer) clearTimeout(timer);
      };
      const entry: PendingRequest = {
        resolve: res => { cleanup(); resolve(res); },
        reject: err => { cleanup(); reject(err); },
      };
      const timer = timeoutMs > 0 ? setTimeout(() => {
        entry.reject(new OneBotTimeoutError(`OneBot request timed out after ${timeoutMs}ms: ${action}`, timeoutMs));
      }, timeoutMs) : null;
      this.pending.set(key, entry);
      try {
        socket.send(JSON.stringify({ action, params, echo }));
      } catch (cause) {
        entry.reject(new OneBotConnectionError(`Failed to send OneBot request: ${action}`, { cause }));
      }
    });
  }

  async call(action: string, params: Record<string, unknown> = {}, timeoutMs = this.requestTimeoutMs): Promise<Loose> {
    const res = await this.request(action, params, timeoutMs);
    const ok = res.status === 'ok'
      ? res.retcode === 0
      : res.status === 'async'
        ? (res.retcode === 0 || res.retcode === 1)
        : false;
    if (!ok) {
      throw new OneBotApiError(res);
    }
    return res.data;
  }

  private handleMessage(raw: unknown): void {
    let parsed: unknown;
    try {
      const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) ? new TextDecoder().decode(raw) : String(raw);
      parsed = JSON.parse(text);
    } catch (cause) {
      this.onError?.(new Error(`OneBot WebSocket returned non-JSON message: ${cause instanceof Error ? cause.message : String(cause)}`));
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const obj = parsed as Record<string, unknown>;
    if (obj.echo !== undefined) {
      const key = JSON.stringify(obj.echo);
      const pending = this.pending.get(key);
      if (pending) {
        try {
          pending.resolve(parseApiResponse(obj));
        } catch (err) {
          pending.reject(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }
    }
    if (typeof obj.post_type === 'string') {
      this.onEvent?.(obj);
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.lifecycle !== 'active') return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(this.reconnectAttempts, 10));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(error => {
        this.onError?.(error instanceof Error ? error : new Error(String(error)));
        this.scheduleReconnect();
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private rejectAllPending(err: Error): void {
    const unconfirmed = new OneBotDeliveryUnknownError(err);
    for (const pending of this.pending.values()) pending.reject(unconfirmed);
    this.pending.clear();
  }
}
