import type { IncomingMessage, ServerResponse } from 'node:http';
import { jsonObject, knownHost, readBody, sendJson, type JsonResult } from '../../http.ts';
import type { ConsoleDoors } from './panel.ts';
import { MAX_BATCH_MS } from '../qq-native/batch.ts';

/**
 * The QQ module's few doors, on the same webServer as the console. The `…/qq` prefix is never eaten
 * by the console's `/dsh-world` prefix (the host matches the longer one first).
 *
 * Read:  GET  …/qq/native    her own OneBot channel: is it connected, what has it seen, is it replying
 *        GET  …/qq/console   SnowLuma's console address, with a session token already traded for the
 *                                     panel password
 * Write: POST …/qq/native    { autoReply?, bridge?: { port? }, mutedUntil?, allowPrivate?, allowGroups?,
 *                                     batchQuietMs?, startSnowluma? } the channel's switches, applied together; a new bridge
 *                                     port restarts the balcony on the spot
 *        POST …/qq/panel-password  { username, password } remembers SnowLuma's panel password and
 *                                     trades it for a session token right away
 *
 * Writes require the `x-dsh-world` header: a cross-site page cannot add it (that would trigger a preflight,
 * and no preflight is answered here).
 *
 * There used to be a second half here — start/stop/halt/bind/unbind for the standalone `qq-bridge` process.
 * That process is gone (the channel now lives inside this plugin), so those doors went with it. The route is
 * registered whether or not the channel is switched on: `/native` answers `null` when it is off, and the
 * console door has nothing to do with it — which is why removing the bridge's config did not have to take
 * this endpoint down with it.
 */

export const WRITE_HEADER = 'x-dsh-world';
const MAX_BODY_BYTES = 8 * 1024;
const ok = (body: unknown = { ok: true }): JsonResult => ({ status: 200, body });
const bad = (error: string): JsonResult => ({ status: 400, body: { error } });

function allowed(req: IncomingMessage, allowedHosts: readonly string[]): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  return knownHost(req.headers.host, allowedHosts);
}

/**
 * What the panel may change about her own channel: replying, the balcony's port, staying quiet until a time
 * (`null` speaks again at once), who may talk to her, and starting SnowLuma once by hand.
 */
export interface NativePatch {
  autoReply?: boolean;
  bridge?: { port: number };
  mutedUntil?: string | null;
  allowPrivate?: string[];
  allowGroups?: string[];
  batchQuietMs?: number;
  groupTrigger?: 'mention' | 'all';
  groupTriggers?: Record<string, 'mention' | 'all'>;
  groupKeywords?: string[];
  forwardOwn?: boolean;
  aliases?: Record<string, string>;
  wsUrl?: string;
  accessToken?: string;
  ownerQQ?: string;
  supervise?: boolean;
  snowlumaHome?: string;
  startSnowluma?: true;
}
type SetNative = (patch: NativePatch) => unknown;

/** A whitelist from the panel: QQ numbers as strings or numbers, blanks dropped; an empty list lets nobody in. */
function qqNumbers(raw: unknown, key: string): string[] | string {
  if (!Array.isArray(raw)) return `${key} 要给一个数组`;
  const list: string[] = [];
  for (const one of raw) {
    if (typeof one !== 'string' && typeof one !== 'number') return `${key} 里只能是 QQ 号`;
    const id = String(one).trim();
    if (!id) continue;
    if (!/^[0-9]+$/.test(id)) return `${key} 里有个不是号码：${id}`;
    list.push(id);
  }
  return list;
}

/**
 * 每个群自己的接话规矩，从面板过来：键是群号、值是 mention 或 all。
 * 只认「键是纯数字群号、值是 mention 或 all」；别的写法一律拒，免得面板上填错一个就悄悄失效。
 */
function groupTriggers(raw: unknown, key: string): Record<string, 'mention' | 'all'> | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return `${key} 要是一个对象，键是群号`;
  const map: Record<string, 'mention' | 'all'> = {};
  for (const [rawId, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = String(rawId).trim();
    if (!/^[0-9]+$/.test(id)) return `${key} 里有个不是群号：${id || '(空)'}`;
    if (value !== 'mention' && value !== 'all') return `${key} 里 ${id} 的规矩只能是 mention 或 all`;
    map[id] = value;
  }
  return map;
}

// 群里的唤醒词：mention 模式下，消息里带其中一个词才算在叫她。空字符串一律不要。
function groupKeywords(raw: unknown, key: string): string[] | string {
  if (!Array.isArray(raw)) return `${key} 要是一个数组`;
  const words: string[] = [];
  for (const one of raw) {
    if (typeof one !== 'string') return `${key} 里只能是词`;
    const word = one.trim();
    if (!word) continue;
    if (word.length > 32) return `${key} 里有条超过 32 个字：${word.slice(0, 12)}…`;
    words.push(word);
  }
  return words;
}

/**
 * 白名单号码的备注，从面板过来：键是 QQ 号/群号，值是一条短话。只影响显示，
 * 不参与任何判定，所以值的长短不挑；但键必须是号码，写错了面板上就显示不出来。
 */
function aliases(raw: unknown, key: string): Record<string, string> | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return `${key} 要是一个对象，键是号码`;
  const map: Record<string, string> = {};
  for (const [rawId, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = String(rawId).trim();
    if (!/^[0-9]+$/.test(id)) return `${key} 里有个不是号码：${id || '(空)'}`;
    if (typeof value !== 'string') return `${key} 里 ${id} 的备注要是一段文字`;
    if (value.trim()) map[id] = value.trim().slice(0, 100);
  }
  return map;
}

async function write(doors: ConsoleDoors | undefined, path: string, body: Record<string, unknown> | undefined, setNative?: SetNative): Promise<JsonResult | undefined> {
  switch (path) {
    case '/native': {
      if (!setNative) return bad('原生通道没有接上');
      const patch: NativePatch = {};
      if (typeof body?.autoReply === 'boolean') patch.autoReply = body.autoReply;
      for (const key of ['allowPrivate', 'allowGroups'] as const) {
        if (body?.[key] === undefined) continue;
        const list = qqNumbers(body[key], key);
        if (typeof list === 'string') return bad(list);
        patch[key] = list;
      }
      if (body?.mutedUntil !== undefined) {
        const until = body.mutedUntil;
        if (until !== null && (typeof until !== 'string' || (until.trim() && Number.isNaN(Date.parse(until))))) return bad('mutedUntil 要是能解析的 ISO 时间，或者 null');
        patch.mutedUntil = until === null || !until.trim() ? null : until.trim();
      }
      // 合批窗口：同一个人在这么多毫秒内连发几句，合成一次问。给 0 就是每句单独回；一批从第一句起最多等 MAX_BATCH_MS，再长也没用。
      if (body?.batchQuietMs !== undefined) {
        const ms = body.batchQuietMs;
        if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < 0 || ms > MAX_BATCH_MS) return bad(`batchQuietMs 要是 0 到 ${MAX_BATCH_MS} 之间的整数（毫秒）`);
        patch.batchQuietMs = ms;
      }
      if (body?.groupTriggers !== undefined) {
        const map = groupTriggers(body.groupTriggers, 'groupTriggers');
        if (typeof map === 'string') return bad(map);
        patch.groupTriggers = map;
      }
      if (body?.groupKeywords !== undefined) {
        const words = groupKeywords(body.groupKeywords, 'groupKeywords');
        if (typeof words === 'string') return bad(words);
        patch.groupKeywords = words;
      }
      if (body?.forwardOwn !== undefined) {
        if (typeof body.forwardOwn !== 'boolean') return bad('forwardOwn 要是一个开关（true 推、false 不推）');
        patch.forwardOwn = body.forwardOwn;
      }
      if (body?.aliases !== undefined) {
        const map = aliases(body.aliases, 'aliases');
        if (typeof map === 'string') return bad(map);
        patch.aliases = map;
      }
      if (body?.wsUrl !== undefined) {
        if (typeof body.wsUrl !== 'string' || !body.wsUrl.trim()) return bad('wsUrl 不能为空');
        try {
          const parsed = new URL(body.wsUrl.trim());
          if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return bad('wsUrl 协议只能是 ws: 或 wss:');
        } catch { return bad('wsUrl 不是合法的 WebSocket 地址'); }
        patch.wsUrl = body.wsUrl.trim();
      }
      if (body?.accessToken !== undefined) {
        if (typeof body.accessToken !== 'string' || body.accessToken.length > 512) return bad('accessToken 要是 512 字以内的字符串');
        patch.accessToken = body.accessToken;
      }
      if (body?.ownerQQ !== undefined) {
        if (typeof body.ownerQQ !== 'string' && typeof body.ownerQQ !== 'number') return bad('ownerQQ 要是 QQ 号或空字符串');
        const id = String(body.ownerQQ).trim();
        if (id && !/^[0-9]+$/.test(id)) return bad(`ownerQQ 不是合法 QQ 号：${id}`);
        patch.ownerQQ = id;
      }
      if (body?.groupTrigger !== undefined) {
        if (body.groupTrigger !== 'mention' && body.groupTrigger !== 'all') return bad('groupTrigger 只能是 mention 或 all');
        patch.groupTrigger = body.groupTrigger;
      }
      if (body?.supervise !== undefined) {
        if (typeof body.supervise !== 'boolean') return bad('supervise 要是一个开关（true/false）');
        patch.supervise = body.supervise;
      }
      if (body?.snowlumaHome !== undefined) {
        if (typeof body.snowlumaHome !== 'string' || body.snowlumaHome.length > 512) return bad('snowlumaHome 要是 512 字以内的路径字符串');
        patch.snowlumaHome = body.snowlumaHome.trim();
      }
      if (body?.startSnowluma === true) patch.startSnowluma = true;
      // 阳台：外面那条线开在哪个端口。换端口会打断已经连上的线，所以只认一个整数，别的一律拒。
      const rawBridge = body?.bridge;
      if (rawBridge !== undefined) {
        if (typeof rawBridge !== 'object' || rawBridge === null || Array.isArray(rawBridge)) return bad('bridge 要是一个对象');
        const port = (rawBridge as Record<string, unknown>).port;
        if (port === undefined) return bad('bridge 里要给 port');
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) return bad('bridge.port 要是 0 到 65535 之间的整数');
        patch.bridge = { port };
      }
      if (!Object.keys(patch).length) return bad('至少要给一个有效的配置项（如 autoReply、allowPrivate、allowGroups、wsUrl、ownerQQ、groupTrigger 等）');
      return ok(setNative(patch));
    }
    case '/open': {
      if (!doors) return bad('控制台地址没有接上');
      // 只剩一扇门了：桥的控制台随桥一起拆掉了。
      if (body?.kind !== 'snowluma') return bad('kind 只能是 snowluma');
      return ok(await doors.open('snowluma'));
    }
    case '/panel-password': {
      if (!doors) return bad('控制台地址没有接上');
      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (password === '') return bad('密码不能为空');
      return ok({ snowluma: await doors.remember(username, password) });
    }
    default: return undefined;
  }
}

export function qqRoute(worldPrefix: string, allowedHosts: readonly string[] = [], doors?: ConsoleDoors, native?: () => unknown, setNative?: SetNative) {
  const prefix = worldPrefix + '/qq';
  return {
    kind: 'prefix' as const, path: prefix,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (!allowed(req, allowedHosts)) {
        sendJson(res, { status: 403, body: { error: 'forbidden' } });
        return;
      }
      const url = new URL(req.url ?? prefix, 'http://localhost');
      const path = url.pathname.slice(prefix.length) || '/';
      try {
        if (req.method === 'GET' && path === '/native') {
          // 她自己接的那条 OneBot 通道。没开就老实回 null，界面据此显示「没开」。
          sendJson(res, ok(native?.() ?? null));
          return;
        }
        if (req.method === 'GET' && path === '/console') {
          if (!doors) {
            sendJson(res, { status: 404, body: { error: '控制台地址没有接上' } });
            return;
          }
          sendJson(res, ok({ snowluma: await doors.snowluma() }));
          return;
        }
        if (req.method !== 'POST') {
          sendJson(res, { status: 405, body: { error: 'method not allowed' }, headers: { allow: 'GET, POST' } });
          return;
        }
        if (String(req.headers[WRITE_HEADER] ?? '') === '') {
          sendJson(res, { status: 400, body: { error: `写操作必须带 ${WRITE_HEADER} 请求头` } });
          return;
        }
        const body = jsonObject(await readBody(req, MAX_BODY_BYTES));
        const result = await write(doors, path, body, setNative);
        sendJson(res, result ?? { status: 404, body: { error: 'not found' } });
      } catch (error) {
        sendJson(res, { status: 500, body: { error: String(error instanceof Error ? error.message : error) } });
      }
    },
  };
}