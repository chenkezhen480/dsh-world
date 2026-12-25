/**
 * Telegram 的白名单（M3）：allowUsers / allowGroups / ownerTelegramId 的纯函数判定。
 *
 * 名单与 QQ 的「行式名单」同款：数组或一段文本都行，一行一个 id（空白行、# 注释行忽略，行内空白后的算备注）。
 * allowGroups 同一份名单收群 / 超级群 / 频道 ID（v6 §1.3：频道 ID 写进 allowGroups）。空名单 = 谁都不收。
 */
export interface TelegramAccessConfig {
  allowUsers?: string | readonly string[];
  allowGroups?: string | readonly string[];
  ownerTelegramId?: string | number;
}

/** 一只 id 的规范形：去首尾空白、去 telegram: 前缀。 */
export function normalizeTelegramId(value: string | number): string {
  const text = String(value).trim();
  return text.startsWith('telegram:') ? text.slice('telegram:'.length) : text;
}

/** 行式名单 → id 列表；数组或一段文本都可以，去重保序。 */
export function telegramIdList(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  const lines = typeof value === 'string' ? value.split(/\r?\n/) : value;
  const ids: string[] = [];
  for (const raw of lines) {
    const text = String(raw).trim();
    if (!text || text.startsWith('#')) continue;
    const id = normalizeTelegramId(text.split(/[\s,，;；]+/)[0] ?? '');
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** 这个用户 id 能不能私聊她（allowUsers）。 */
export function isUserAllowed(userId: string | number | undefined, config: TelegramAccessConfig): boolean {
  if (userId === undefined) return false;
  return telegramIdList(config.allowUsers).includes(normalizeTelegramId(userId));
}

/** 这个群 / 超级群 / 频道 id 在不在 allowGroups 里。 */
export function isGroupAllowed(groupId: string | number | undefined, config: TelegramAccessConfig): boolean {
  if (groupId === undefined) return false;
  return telegramIdList(config.allowGroups).includes(normalizeTelegramId(groupId));
}

/**
 * 是不是配置里的 ownerTelegramId。owner 是「她主动推给谁 / partnerAccounts」用的身份，
 * 不等于白名单 —— 要收他的私聊，还得把他写进 allowUsers（与 QQ 的 ownerQQ 同款）。
 */
export function isOwner(userId: string | number | undefined, config: TelegramAccessConfig): boolean {
  const owner = config.ownerTelegramId === undefined ? '' : normalizeTelegramId(config.ownerTelegramId);
  return owner !== '' && userId !== undefined && normalizeTelegramId(userId) === owner;
}
