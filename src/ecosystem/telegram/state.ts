/**
 * telegram.json 的持久化状态（M1）：offset、计数、recentIds、overrides（每群覆盖）。
 *
 * - 原子写：durableWrite（同目录临时文件 + fsync + rename，Windows 下对瞬时 EPERM/EBUSY 重试）。
 * - 坏文件（读失败 / JSON 解析失败 / 结构不对）→ 空状态 + fault，不抛错也不覆盖原文件（readOnly）。
 * - 缺字段用默认（v6 §8 兼容）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { durableWrite } from 'dsh-world-core/internal/life/lifeStore';

/** recentIds 最多留 500 条，旧的在前面先丢（v6 §8）。 */
export const TELEGRAM_RECENT_IDS_LIMIT = 500;

export interface TelegramCounters {
  received: number;
  sent: number;
  ignored: number;
  errors: number;
}

/** 每群覆盖（v6 §5 groupTriggers / groupKeywords 等由控制台改的值）。 */
export interface TelegramGroupOverride {
  groupTrigger?: 'mention' | 'all';
  groupKeywords?: string[];
  mutedUntil?: string | null;
  autoReply?: boolean;
}

export interface TelegramStateData {
  /** getUpdates 的下一 offset；0 表示还没收到过 update。 */
  offset: number;
  counters: TelegramCounters;
  recentIds: string[];
  overrides: Record<string, TelegramGroupOverride>;
}

export function emptyTelegramState(): TelegramStateData {
  return { offset: 0, counters: { received: 0, sent: 0, ignored: 0, errors: 0 }, recentIds: [], overrides: {} };
}

const COUNTER_KEYS = ['received', 'sent', 'ignored', 'errors'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseGroupOverride(value: unknown): TelegramGroupOverride | undefined {
  if (!isRecord(value)) return undefined;
  const out: TelegramGroupOverride = {};
  if (value.groupTrigger !== undefined) {
    if (value.groupTrigger !== 'mention' && value.groupTrigger !== 'all') return undefined;
    out.groupTrigger = value.groupTrigger;
  }
  if (value.groupKeywords !== undefined) {
    if (!Array.isArray(value.groupKeywords) || !value.groupKeywords.every(item => typeof item === 'string')) return undefined;
    out.groupKeywords = [...value.groupKeywords as string[]];
  }
  if (value.mutedUntil !== undefined) {
    if (value.mutedUntil !== null && typeof value.mutedUntil !== 'string') return undefined;
    out.mutedUntil = value.mutedUntil as string | null;
  }
  if (value.autoReply !== undefined) {
    if (typeof value.autoReply !== 'boolean') return undefined;
    out.autoReply = value.autoReply;
  }
  return out;
}

/** 校验并补默认值；结构不对返回 undefined（调用方按坏文件处理）。 */
export function parseTelegramState(value: unknown): TelegramStateData | undefined {
  if (!isRecord(value)) return undefined;
  const state = emptyTelegramState();
  if (value.offset !== undefined) {
    if (!Number.isSafeInteger(value.offset) || (value.offset as number) < 0) return undefined;
    state.offset = value.offset as number;
  }
  if (value.counters !== undefined) {
    if (!isRecord(value.counters)) return undefined;
    for (const key of COUNTER_KEYS) {
      const count = value.counters[key];
      if (count === undefined) continue;
      if (!Number.isSafeInteger(count) || (count as number) < 0) return undefined;
      state.counters[key] = count as number;
    }
  }
  if (value.recentIds !== undefined) {
    if (!Array.isArray(value.recentIds) || !value.recentIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)) return undefined;
    state.recentIds = (value.recentIds as string[]).slice(-TELEGRAM_RECENT_IDS_LIMIT);
  }
  if (value.overrides !== undefined) {
    if (!isRecord(value.overrides)) return undefined;
    for (const [chatId, raw] of Object.entries(value.overrides)) {
      const override = parseGroupOverride(raw);
      if (override === undefined) return undefined;
      state.overrides[chatId] = override;
    }
  }
  return state;
}

export interface TelegramStateStoreOptions {
  /** 读坏文件 / 写失败时回报（接 Faults.set 用）。 */
  onFault?: (message: string) => void;
}

export interface TelegramStateStore {
  readonly file: string | undefined;
  readonly data: TelegramStateData;
  /** 坏文件或写失败时留下的最后一句话；好了以后没有。 */
  readonly fault: string | undefined;
  /** 读到坏文件后只读，不拿空状态覆盖原文件。 */
  readonly readOnly: boolean;
  hasRecent(id: string): boolean;
  /** 记一条（重复返回 false）；超上限丢最旧的。 */
  remember(id: string): boolean;
  setOffset(offset: number): void;
  bump(key: keyof TelegramCounters, by?: number): void;
  setOverride(chatId: string, patch: TelegramGroupOverride): void;
  getOverride(chatId: string): TelegramGroupOverride | undefined;
  deleteOverride(chatId: string): void;
  save(): void;
}

export function openTelegramState(file: string | undefined, options: TelegramStateStoreOptions = {}): TelegramStateStore {
  let data = emptyTelegramState();
  let fault: string | undefined;
  let readOnly = false;

  if (file !== undefined && existsSync(file)) {
    try {
      const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      const parsed: unknown = JSON.parse(raw);
      const state = parseTelegramState(parsed);
      if (state === undefined) throw new Error('JSON 顶层结构不符合预期');
      data = state;
    } catch (error) {
      readOnly = true;
      fault = `telegram.json 损坏，已按空状态运行并保留原文件：${error instanceof Error ? error.message : String(error)}`;
      options.onFault?.(fault);
    }
  }

  const store: TelegramStateStore = {
    file,
    get data() { return data; },
    get fault() { return fault; },
    get readOnly() { return readOnly; },
    hasRecent(id) { return data.recentIds.includes(id); },
    remember(id) {
      if (data.recentIds.includes(id)) return false;
      data.recentIds.push(id);
      if (data.recentIds.length > TELEGRAM_RECENT_IDS_LIMIT) data.recentIds.splice(0, data.recentIds.length - TELEGRAM_RECENT_IDS_LIMIT);
      return true;
    },
    setOffset(offset) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('telegram offset 必须是非负整数');
      data.offset = offset;
    },
    bump(key, by = 1) {
      if (!COUNTER_KEYS.includes(key)) throw new TypeError(`未知计数：${key}`);
      if (!Number.isSafeInteger(by)) throw new RangeError('计数增量必须是整数');
      data.counters[key] += by;
    },
    setOverride(chatId, patch) {
      const merged: TelegramGroupOverride = { ...(data.overrides[chatId] ?? {}), ...patch };
      for (const key of Object.keys(merged) as (keyof TelegramGroupOverride)[]) if (merged[key] === undefined) delete merged[key];
      data.overrides[chatId] = merged;
    },
    getOverride(chatId) { return data.overrides[chatId]; },
    deleteOverride(chatId) { delete data.overrides[chatId]; },
    save() {
      if (file === undefined || readOnly) return;
      try {
        durableWrite(file, `${JSON.stringify(data, null, 2)}\n`);
      } catch (error) {
        fault = `telegram.json 写入失败：${error instanceof Error ? error.message : String(error)}`;
        options.onFault?.(fault);
      }
    },
  };
  return store;
}
