/**
 * Telegram 通道的配置形状（v6 §5）。
 *
 * `enabled` 是允许层（写在 profile 配置里）；控制台的运行时开关是 world.json 的 telegramEnabled。
 * 两个都为真才轮询。
 */
import z from '@deepseek-ai/schemastery';
import type { WorldConfig } from 'dsh-world-core/internal/types';
import type { SpeakerIdentity } from 'dsh-world-core/internal/channelIdentity';
import { normalizeTelegramId } from './directory.ts';

export type TelegramGroupTrigger = 'mention' | 'all';
export type TelegramBindHomeSession = 'owner' | 'all' | 'none' | '';

/** Zod fills every default, so the module always reads this complete shape. */
export interface TelegramConfig {
  enabled: boolean;
  botToken: string;
  allowUsers: readonly string[];
  ownerTelegramId: string;
  allowGroups: readonly string[];
  autoReply: boolean;
  forwardOwn: boolean;
  contextMessages: number;
  batchQuietMs: number;
  groupTrigger: TelegramGroupTrigger;
  groupTriggers: Readonly<Record<string, TelegramGroupTrigger>>;
  groupKeywords: readonly string[];
  mutedUntil: string;
  bindHomeSession: TelegramBindHomeSession;
}

export const telegramConfigSchema = z.object({
  enabled: z.boolean().default(false).description('允许层：false 时 Telegram 模块不启动'),
  botToken: z.string().default('').description('@BotFather 给的 bot token；空着就是未配置'),
  allowUsers: z.array(z.string()).default([]).description('允许私聊她的 Telegram 用户 id（空名单 = 谁都不收）'),
  ownerTelegramId: z.string().default('').description('她的伙伴自己的 Telegram 用户 id（partnerAccounts / 主动推送）'),
  allowGroups: z.array(z.string()).default([]).description('允许的群 / 超级群 / 频道 id（空名单 = 谁都不收）'),
  autoReply: z.boolean().default(true),
  forwardOwn: z.boolean().default(true).description('她自己时间那一轮说的话要不要推到 ownerTelegramId'),
  contextMessages: z.number().default(6).description('群聊里随每条消息带上的前几条聊天记录'),
  batchQuietMs: z.number().default(10_000).description('同一会话这几毫秒内说的话攒成一条再问她'),
  groupTrigger: z.union([z.const('mention').description('只接被叫到的（被 @ / 被引用我的话 / 命中关键词）'), z.const('all').description('每句都接')]).default('mention'),
  groupTriggers: z.dict(z.union([z.const('mention').description('只接被叫到的'), z.const('all').description('每句都接')])).default({}),
  groupKeywords: z.array(z.string()).default([]),
  mutedUntil: z.string().default(''),
  bindHomeSession: z.union([z.const('owner').description('只有主人私聊用我的家会话'), z.const('all').description('群和私聊都用我的家会话'), z.const('none').description('各自用独立会话'), z.const('')]).default('owner'),
}).description('Telegram 通道：getUpdates 长轮询，不经过 @xmanrui/dsh-im');

/** The zod defaults, applied again for tests and for a config read before zod ran. */
export function resolveTelegramConfig(raw: NonNullable<WorldConfig['telegram']> | undefined): TelegramConfig {
  const input = raw ?? {};
  return {
    enabled: input.enabled === true,
    botToken: (input.botToken ?? '').trim(),
    allowUsers: input.allowUsers ?? [],
    ownerTelegramId: normalizeTelegramId(input.ownerTelegramId ?? ''),
    allowGroups: input.allowGroups ?? [],
    autoReply: input.autoReply !== false,
    forwardOwn: input.forwardOwn !== false,
    contextMessages: input.contextMessages ?? 6,
    batchQuietMs: input.batchQuietMs ?? 10_000,
    groupTrigger: input.groupTrigger === 'all' ? 'all' : 'mention',
    groupTriggers: input.groupTriggers ?? {},
    groupKeywords: input.groupKeywords ?? [],
    mutedUntil: input.mutedUntil ?? '',
    bindHomeSession: input.bindHomeSession ?? 'owner',
  };
}

/** Whether a Telegram identity shares her home session (same rule as QQ's usesQqHome). */
export function usesTelegramHome(identity: SpeakerIdentity, mode: TelegramBindHomeSession, ownerTelegramId: string): boolean {
  if (identity.channel !== 'telegram' || mode === 'none') return false;
  if (mode === 'all') return true;
  const owner = normalizeTelegramId(ownerTelegramId);
  return owner !== '' && identity.conversationType === 'private' && identity.speakerId === `telegram:${owner}`;
}
