import type { IncomingMessage } from 'node:http';
import { knownHost, type JsonResult } from '../http.ts';

export type MemoryPeer = { principal?: { kind?: string } };
export type MemoryAccess = (request: IncomingMessage, peer?: MemoryPeer) => JsonResult | undefined;
type Admission = { rejection: 401 | 403 } | { peer: { principal: { kind: string } } };
interface HostConnection {
  admit(request: Pick<IncomingMessage, 'headers'>): Admission;
}
const directLoopback = (address: string | undefined) => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
const forbidden = { status: 403, body: { error: '这个入口无权读取记忆。请从已登录的 DSH 打开。' } } satisfies JsonResult;

/** Private memory has the same owner boundary as DSH. A legacy host without admission can only serve direct loopback. */
export function privateMemoryAccess(connection: () => unknown = () => undefined): MemoryAccess {
  return (request, peer) => {
    // 0.3.0-rc.1 webServer passes the admitted peer directly after checking connection auth; honor it before re-calling admit().
    if (peer !== undefined) return peer.principal?.kind === 'owner' ? undefined : forbidden;
    const host = connection() as HostConnection | undefined;
    if (typeof host?.admit === 'function') {
      const admission = host.admit(request);
      if ('rejection' in admission) return admission.rejection === 401
        ? { status: 401, body: { error: '请登录 DSH 后再查看记忆。' } }
        : forbidden;
      return admission.peer.principal.kind === 'owner' ? undefined : forbidden;
    }
    const forwarded = Object.keys(request.headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'via');
    return !forwarded && knownHost(request.headers.host)
      && directLoopback(request.socket?.localAddress) && directLoopback(request.socket?.remoteAddress) ? undefined : forbidden;
  };
}
