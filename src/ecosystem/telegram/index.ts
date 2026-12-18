export interface TelegramConfig {
  enabled?: boolean;
  privateChatId?: string;
  botTokenEnv?: string;
}

type Status = 'sent' | 'failed' | 'unknown' | 'cancelled';
type Route = { transportId: string; target: string };

/** A send-only CfC adapter. The caller owns the delivery ledger, scope and scheduling. */
export function createTelegramTextOutlet(
  config: TelegramConfig | undefined,
  readEnv: (key: string) => string | undefined = key => process.env[key],
  fetchImpl: typeof fetch = fetch,
) {
  const target = config?.privateChatId?.trim() ?? '';
  const envKey = config?.botTokenEnv ?? 'DSH_WORLD_TELEGRAM_BOT_TOKEN';
  // Bot API group and channel IDs are negative. Do not accept usernames or a fallback recipient.
  if (config?.enabled !== true || !/^[1-9][0-9]{0,15}$/.test(target) ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey)) return undefined;

  function token(): string | undefined {
    const value = readEnv(envKey)?.trim();
    return value && /^\d+:[A-Za-z0-9_-]+$/.test(value) ? value : undefined;
  }

  return {
    target,
    available: () => token() !== undefined,
    async send(route: Route, text: string, signal: AbortSignal): Promise<Status> {
      if (signal.aborted) return 'cancelled';
      const key = token();
      const body = text.trim();
      if (route.target !== target || !key || !body || body.length > 4096) return 'failed';
      try {
        const response = await fetchImpl(`https://api.telegram.org/bot${key}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: target, text: body, link_preview_options: { is_disabled: true } }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          redirect: 'error',
        });
        const result = await response.json().catch(() => undefined) as
          { ok?: boolean; result?: { message_id?: unknown; chat?: { id?: unknown; type?: unknown } } } | undefined;
        if (response.ok && result?.ok === true && Number.isSafeInteger(result.result?.message_id) &&
            result.result?.chat?.type === 'private' && String(result.result?.chat?.id) === target) return 'sent';
        if (response.status >= 400 && response.status < 500 && result?.ok === false) return 'failed';
        return 'unknown';
      } catch {
        // A lost response could still mean Telegram accepted the request. Never retry here.
        return 'unknown';
      }
    },
  };
}
