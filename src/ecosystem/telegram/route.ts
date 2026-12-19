/**
 * Telegram 的控制台路由（v6 §4.2）：同 webServer 上的 /…/telegram 前缀。
 *
 * Read: GET …/telegram → { status, messages }（控制台卡要的数据；module.status() / recentMessages()）。
 * 没有写入口：Telegram 的开关走 control plane 的 /console/modules（telegramEnabled），其它配置在 profile 里。
 * 与 console 的 /dsh-world 前缀互不干扰（host 先匹配更长的字首）。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { knownHost, sendJson } from 'dsh-world-core/internal/http';

export interface TelegramConsoleView {
  status: unknown;
  messages?: unknown;
}

export function telegramRoute(worldPrefix: string, allowedHosts: readonly string[] = [], view?: () => TelegramConsoleView | null) {
  const prefix = worldPrefix + '/telegram';
  return {
    kind: 'prefix' as const, path: prefix,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.headers['sec-fetch-site'] === 'cross-site' || !knownHost(req.headers.host, allowedHosts)) {
        sendJson(res, { status: 403, body: { error: 'forbidden' } });
        return;
      }
      const url = new URL(req.url ?? prefix, 'http://localhost');
      const path = url.pathname.slice(prefix.length) || '/';
      try {
        if (req.method === 'GET' && (path === '/' || path === '')) {
          sendJson(res, { status: 200, body: view?.() ?? { status: null, messages: [] } });
          return;
        }
        if (req.method !== 'GET') {
          sendJson(res, { status: 405, body: { error: 'method not allowed' }, headers: { allow: 'GET' } });
          return;
        }
        sendJson(res, { status: 404, body: { error: 'not found' } });
      } catch (error) {
        sendJson(res, { status: 500, body: { error: error instanceof Error ? error.message : String(error) } });
      }
    },
  };
}
