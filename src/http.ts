import type { IncomingMessage, ServerResponse } from 'node:http';

export interface JsonResult { status: number; body: unknown; headers?: Record<string, string> }

const oversized = new WeakSet<IncomingMessage>();

/** The request body as text. Stop reading at the limit and close the connection after replying. */
export async function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > limit) { oversized.add(req); return undefined; }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}
/** The parsed JSON object of a body, or undefined when it is not one. */
export function jsonObject(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  try { const value = JSON.parse(raw); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined; } catch { return undefined; }
}
/** JSON, never cached, no CORS headers. */
export function sendJson(res: ServerResponse, result: JsonResult): void {
  res.writeHead(result.status, { ...result.headers, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(oversized.has(res.req) ? { connection: 'close' } : {}) });
  res.end(JSON.stringify(result.body));
}
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
/**
 * Whether DSH is reached by a name its owner knows: this machine, or one listed in `allowedHosts` (a LAN
 * address or domain behind a reverse proxy). A page of another site that has its name resolve to this machine
 * (DNS rebinding) is same-origin to the browser but still sends its own name here, so it is refused.
 */
export function knownHost(host: string | undefined, allowed: readonly string[] = []): boolean {
  const name = host?.replace(/:\d+$/, '').toLowerCase();
  return name !== undefined && [...LOOPBACK, ...allowed.map(entry => entry.toLowerCase())].includes(name);
}
