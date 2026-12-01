interface CacheEntry {
  value: string;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const NEGATIVE_TTL_MS = 60_000;
const MAX_ENTRIES = 500;

/** TTL cache for QQ group names and group member display names, with `@qq` text resolution. */
export function createQqDirectory(deps: {
  getGroupInfo?(groupId: string): Promise<{ name: string }>;
  getGroupMemberInfo?(groupId: string, userId: string): Promise<{ card: string; nickname: string }>;
  ttlMs?: number;
}) {
  const ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
  const groups = new Map<string, CacheEntry>();
  const members = new Map<string, CacheEntry>();

  function setBounded(map: Map<string, CacheEntry>, key: string, value: string, ttl: number): void {
    map.delete(key);
    map.set(key, { value, expiresAt: Date.now() + ttl });
    if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value!);
  }

  function getFresh(map: Map<string, CacheEntry>, key: string): string | undefined {
    const entry = map.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  function cachedGroupName(groupId: string): string | undefined {
    const hit = getFresh(groups, groupId);
    return hit || undefined;
  }

  async function groupName(groupId: string): Promise<string | undefined> {
    if (!groupId) return undefined;
    const hit = getFresh(groups, groupId);
    if (hit !== undefined) return hit || undefined;
    if (!deps.getGroupInfo) return undefined;
    try {
      const info = await deps.getGroupInfo(groupId);
      const name = String(info?.name ?? '').trim();
      setBounded(groups, groupId, name, name ? ttlMs : NEGATIVE_TTL_MS);
      return name || undefined;
    } catch {
      setBounded(groups, groupId, '', NEGATIVE_TTL_MS);
      return undefined;
    }
  }

  function rememberMember(groupId: string, userId: string, name: string): void {
    const clean = name.trim();
    if (!groupId || !userId || !clean) return;
    setBounded(members, `${groupId}:${userId}`, clean, ttlMs);
  }

  async function memberName(groupId: string, userId: string): Promise<string | undefined> {
    if (!groupId || !userId) return undefined;
    const key = `${groupId}:${userId}`;
    const hit = getFresh(members, key);
    if (hit !== undefined) return hit || undefined;
    if (!deps.getGroupMemberInfo) return undefined;
    try {
      const info = await deps.getGroupMemberInfo(groupId, userId);
      const name = String(info?.card || info?.nickname || '').trim();
      setBounded(members, key, name, name ? ttlMs : NEGATIVE_TTL_MS);
      return name || undefined;
    } catch {
      setBounded(members, key, '', NEGATIVE_TTL_MS);
      return undefined;
    }
  }

  async function resolveAtText(
    groupId: string,
    text: string,
    segments?: Array<{ type?: string; data?: Record<string, unknown> }>,
  ): Promise<string> {
    if (!groupId || !text.includes('@')) return text;
    const names = new Map<string, string>();
    const ids = new Set<string>();
    for (const seg of segments ?? []) {
      if (seg?.type !== 'at') continue;
      const qq = String(seg.data?.qq ?? '');
      if (!/^\d+$/.test(qq)) continue;
      const segName = typeof seg.data?.name === 'string' ? seg.data.name.trim() : '';
      if (segName) names.set(qq, segName);
      else ids.add(qq);
    }
    for (const match of text.matchAll(/@(\d{5,15})\b/g)) {
      const qq = match[1]!;
      if (!names.has(qq)) ids.add(qq);
    }
    for (const qq of ids) {
      const resolved = await memberName(groupId, qq);
      if (resolved) names.set(qq, resolved);
    }
    if (!names.size) return text;
    return text.replace(/@(\d{1,15})\b/g, (full, qq: string) => {
      const resolved = names.get(qq);
      return resolved ? `@${resolved}` : full;
    });
  }

  return {
    cachedGroupName,
    groupName,
    rememberMember,
    memberName,
    resolveAtText,
    clear(): void {
      groups.clear();
      members.clear();
    },
  };
}
