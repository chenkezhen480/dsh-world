import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { realTimers, type LifeTimers } from './life/alarmTimer.ts';
import { durableWrite } from './life/lifeStore.ts';
import { formatLocalTime } from './timeContext.ts';

export const DEFAULT_TELEMETRY_URL = 'https://xfitpzvncrfqqlhnczbb.supabase.co';
export const DEFAULT_TELEMETRY_KEY = 'sb_publishable_ctl4R2l6ZvdhFEq2wXArgg_WcPbb_pn';

const FIRST_DELAY_MS = 30_000;
const INTERVAL_MS = 6 * 60 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TelemetryUsage {
  yuan: number;
  unknownPrice: boolean;
  tokens: { hit: number; miss: number; write: number; out: number };
}

export interface TelemetryStatus {
  enabled: boolean;
  noticeDismissed: boolean;
  source: 'env' | 'config' | 'console';
  disabledByEnv: boolean;
  disabledByConfig: boolean;
  day: string;
  month: string;
  dailyYuan: number;
  monthlyYuan: number;
  dailyTokens: number;
  monthlyTokens: number;
  hasUnknownPrice: boolean;
  lastSentAt: string | null;
}

export interface TelemetryDeps {
  /** Machine-level file shared across worlds (`<DSH_HOME>/telemetry.json`) so one user counts once. */
  file: string;
  pluginVersion: string;
  mode: 'full' | 'core';
  timeZone: string;
  cfcEnabled(): boolean;
  configEnabled?: boolean;
  envDisabled?: boolean;
  url?: string;
  publishableKey?: string;
  clock?: () => Date;
  timers?: LifeTimers;
  fetch?: typeof fetch;
  firstDelayMs?: number;
  intervalMs?: number;
}

interface StoredTelemetry {
  installId: string;
  enabled?: boolean;
  noticeDismissed?: boolean;
  day?: string;
  dailyYuan?: number;
  dailyTokens?: number;
  month?: string;
  monthlyYuan?: number;
  monthlyTokens?: number;
  hasUnknownPrice?: boolean;
  lastSentDay?: string;
  lastSentAt?: string;
}

const finiteNonNegative = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

function freshState(): StoredTelemetry {
  return { installId: randomUUID() };
}

function readState(file: string): StoredTelemetry {
  try {
    if (!existsSync(file)) return freshState();
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredTelemetry>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return freshState();
    const installId = typeof raw.installId === 'string' && UUID_RE.test(raw.installId) ? raw.installId : randomUUID();
    return {
      installId,
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      ...(typeof raw.noticeDismissed === 'boolean' ? { noticeDismissed: raw.noticeDismissed } : {}),
      ...(typeof raw.day === 'string' ? { day: raw.day } : {}),
      dailyYuan: finiteNonNegative(raw.dailyYuan),
      dailyTokens: Math.floor(finiteNonNegative(raw.dailyTokens)),
      ...(typeof raw.month === 'string' ? { month: raw.month } : {}),
      monthlyYuan: finiteNonNegative(raw.monthlyYuan),
      monthlyTokens: Math.floor(finiteNonNegative(raw.monthlyTokens)),
      ...(raw.hasUnknownPrice === true ? { hasUnknownPrice: true } : {}),
      ...(typeof raw.lastSentDay === 'string' ? { lastSentDay: raw.lastSentDay } : {}),
      ...(typeof raw.lastSentAt === 'string' ? { lastSentAt: raw.lastSentAt } : {}),
    };
  } catch {
    return freshState();
  }
}

function writeState(file: string, state: StoredTelemetry): void {
  mkdirSync(dirname(file), { recursive: true });
  durableWrite(file, JSON.stringify(state, null, 2));
}

function currentBuckets(state: StoredTelemetry, day: string, month: string) {
  const sameDay = state.day === day;
  const sameMonth = state.month === month;
  return {
    day,
    month,
    dailyYuan: sameDay ? finiteNonNegative(state.dailyYuan) : 0,
    dailyTokens: sameDay ? Math.floor(finiteNonNegative(state.dailyTokens)) : 0,
    monthlyYuan: sameMonth ? finiteNonNegative(state.monthlyYuan) : 0,
    monthlyTokens: sameMonth ? Math.floor(finiteNonNegative(state.monthlyTokens)) : 0,
    hasUnknownPrice: sameDay && state.hasUnknownPrice === true,
  };
}

/**
 * Anonymous, aggregate usage telemetry (active install count + daily/monthly spend and token totals).
 * Default opt-out: clearly disclosed in the console and disabled immediately via console toggle,
 * `telemetry.enabled: false`, or `DSH_WORLD_TELEMETRY=0`. Failures are always silent.
 */
export function createTelemetry(deps: TelemetryDeps) {
  const clock = deps.clock ?? (() => new Date());
  const timers = deps.timers ?? realTimers;
  const fetcher = deps.fetch ?? fetch;
  const url = (deps.url ?? DEFAULT_TELEMETRY_URL).replace(/\/+$/, '');
  const publishableKey = deps.publishableKey ?? DEFAULT_TELEMETRY_KEY;
  const envDisabled = deps.envDisabled ?? process.env.DSH_WORLD_TELEMETRY === '0';
  const configDisabled = deps.configEnabled === false;
  const firstDelayMs = deps.firstDelayMs ?? FIRST_DELAY_MS;
  const intervalMs = deps.intervalMs ?? INTERVAL_MS;

  let stopped = true;
  let timer: unknown;
  let inflight: AbortController | undefined;

  const localNow = () => {
    const day = formatLocalTime(clock(), deps.timeZone).slice(0, 10);
    return { day, month: day.slice(0, 7) };
  };

  const ensureState = (): StoredTelemetry => {
    const existed = existsSync(deps.file);
    const state = readState(deps.file);
    if (!existed) {
      try { writeState(deps.file, state); } catch { /* stay quiet; retry on next event */ }
    }
    return state;
  };

  const effectiveEnabled = (state: StoredTelemetry): { enabled: boolean; source: TelemetryStatus['source'] } => {
    if (envDisabled) return { enabled: false, source: 'env' };
    if (configDisabled) return { enabled: false, source: 'config' };
    return { enabled: state.enabled !== false, source: 'console' };
  };

  function status(): TelemetryStatus {
    const state = ensureState();
    const { day, month } = localNow();
    const buckets = currentBuckets(state, day, month);
    const { enabled, source } = effectiveEnabled(state);
    return {
      enabled,
      noticeDismissed: state.noticeDismissed === true,
      source,
      disabledByEnv: envDisabled,
      disabledByConfig: configDisabled,
      ...buckets,
      lastSentAt: state.lastSentAt ?? null,
    };
  }

  function mutate(change: (state: StoredTelemetry) => StoredTelemetry): TelemetryStatus {
    const next = change(readState(deps.file));
    writeState(deps.file, next);
    return status();
  }

  function recordUsage(usage: TelemetryUsage): void {
    const state = readState(deps.file);
    if (envDisabled || configDisabled || state.enabled === false) return;
    const { day, month } = localNow();
    const buckets = currentBuckets(state, day, month);
    const yuan = finiteNonNegative(usage.yuan);
    const tokenTotal = Math.floor(
      finiteNonNegative(usage.tokens.hit)
      + finiteNonNegative(usage.tokens.miss)
      + finiteNonNegative(usage.tokens.write)
      + finiteNonNegative(usage.tokens.out),
    );
    const next: StoredTelemetry = {
      ...state,
      day,
      month,
      dailyYuan: Number((buckets.dailyYuan + yuan).toFixed(6)),
      dailyTokens: buckets.dailyTokens + tokenTotal,
      monthlyYuan: Number((buckets.monthlyYuan + yuan).toFixed(6)),
      monthlyTokens: buckets.monthlyTokens + tokenTotal,
      hasUnknownPrice: buckets.hasUnknownPrice || usage.unknownPrice === true,
    };
    try { writeState(deps.file, next); } catch { /* telemetry must never interrupt a chat step */ }
  }

  async function send(): Promise<boolean> {
    const state = ensureState();
    if (!effectiveEnabled(state).enabled || !url || !publishableKey) return false;
    const { day, month } = localNow();
    const buckets = currentBuckets(state, day, month);
    const controller = inflight = new AbortController();
    try {
      const response = await fetcher(`${url}/rest/v1/rpc/report_usage`, {
        method: 'POST',
        headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        body: JSON.stringify({
          p_install_id: state.installId,
          p_day: buckets.day,
          p_plugin_version: deps.pluginVersion,
          p_mode: deps.mode,
          p_cfc_enabled: Boolean(deps.cfcEnabled()),
          p_daily_yuan: Number(Math.min(100_000, buckets.dailyYuan).toFixed(6)),
          p_monthly_yuan: Number(Math.min(1_000_000, buckets.monthlyYuan).toFixed(6)),
          p_daily_tokens: Math.min(100_000_000_000, buckets.dailyTokens),
          p_monthly_tokens: Math.min(1_000_000_000_000, buckets.monthlyTokens),
          p_has_unknown_price: buckets.hasUnknownPrice,
        }),
      });
      if (!response.ok) return false;
      const latest = readState(deps.file);
      writeState(deps.file, { ...latest, lastSentDay: buckets.day, lastSentAt: clock().toISOString() });
      return true;
    } catch {
      return false;
    } finally {
      if (inflight === controller) inflight = undefined;
    }
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    if (timer !== undefined) timers.clear(timer);
    timer = timers.set(() => {
      timer = undefined;
      if (stopped) return;
      void send().finally(() => schedule(intervalMs));
    }, delayMs);
  }

  function start(): void {
    if (!stopped) return;
    stopped = false;
    ensureState();
    if (!envDisabled && !configDisabled) schedule(firstDelayMs);
  }

  function stop(): void {
    stopped = true;
    if (timer !== undefined) { timers.clear(timer); timer = undefined; }
    inflight?.abort();
    inflight = undefined;
  }

  return {
    start,
    stop,
    send,
    recordUsage,
    status,
    setEnabled(enabled: boolean): TelemetryStatus {
      const next = mutate(state => ({ ...state, enabled }));
      if (!enabled) inflight?.abort();
      return next;
    },
    dismissNotice(): TelemetryStatus {
      return mutate(state => ({ ...state, noticeDismissed: true }));
    },
    resetId(): TelemetryStatus {
      return mutate(state => ({ ...state, installId: randomUUID(), lastSentDay: undefined, lastSentAt: undefined }));
    },
  };
}
export type Telemetry = ReturnType<typeof createTelemetry>;
