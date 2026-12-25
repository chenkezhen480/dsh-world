/**
 * Declarative metadata for external messaging channels injected by an outer bundle into `dsh-world-core`.
 * Keeps channel IDs, display labels, send tools, and tool-catalog descriptions in a single place without
 * introducing module-level mutable state or reverse imports from `packages/core/`.
 */
export interface ChannelDescriptor {
  /** Stable channel id matching `SpeakerIdentity.channel`, e.g. `'wechat'`, `'qq'`, `'telegram'`. */
  id: string;
  /** Human-readable display label, e.g. `'微信'`, `'QQ'`, `'Telegram'`. */
  label: string;
  /** Extra channel ids that share the same display label (e.g. `'qq-bridge'` -> `'QQ'`). */
  aliases?: readonly string[];
  /** Outbound send tool names owned by this channel (e.g. `'wechat_send'`). */
  sendTools?: readonly string[];
  /** Whether private messages from configured partner accounts on this channel count as partner contact. */
  partnerPrivate?: boolean;
  /** Tool-catalog group description shown in `open_tool_group` (keyed by `id`). */
  toolGroupLabel?: string;
  /** Optional activity-log summaries keyed by tool name for this channel. */
  activityLabels?: Readonly<Record<string, () => string>>;
}

export interface ChannelRegistry {
  readonly list: readonly ChannelDescriptor[];
  label(channel: string): string;
  has(channel: string): boolean;
  isSendTool(name: string): boolean;
  partnerChannelIds(): readonly string[];
  toolGroupLabels(): Readonly<Record<string, string>>;
  activityLabel(tool: string): string | undefined;
}

export function createChannelRegistry(descriptors: readonly ChannelDescriptor[] = []): ChannelRegistry {
  const labels = new Map<string, string>();
  const sendTools = new Set<string>();
  const partnerIds: string[] = [];
  const toolLabels: Record<string, string> = {};
  const activityLabels = new Map<string, () => string>();
  const list: ChannelDescriptor[] = [];

  for (const descriptor of descriptors) {
    const id = descriptor.id.trim();
    const label = descriptor.label.trim();
    if (!id || !label) throw new TypeError('dsh-world: channel descriptor requires non-empty id and label');
    if (labels.has(id)) throw new TypeError(`dsh-world: duplicate channel id or alias: ${id}`);
    labels.set(id, label);
    for (const rawAlias of descriptor.aliases ?? []) {
      const alias = rawAlias.trim();
      if (!alias) throw new TypeError(`dsh-world: empty alias for channel ${id}`);
      if (labels.has(alias)) throw new TypeError(`dsh-world: duplicate channel id or alias: ${alias}`);
      labels.set(alias, label);
    }
    for (const tool of descriptor.sendTools ?? []) {
      if (!tool.trim()) throw new TypeError(`dsh-world: empty sendTool for channel ${id}`);
      if (sendTools.has(tool)) throw new TypeError(`dsh-world: duplicate channel sendTool: ${tool}`);
      sendTools.add(tool);
    }
    if (descriptor.partnerPrivate) partnerIds.push(id);
    if (descriptor.toolGroupLabel !== undefined) toolLabels[id] = descriptor.toolGroupLabel;
    for (const [tool, describe] of Object.entries(descriptor.activityLabels ?? {})) {
      if (activityLabels.has(tool)) throw new TypeError(`dsh-world: duplicate channel activityLabel: ${tool}`);
      activityLabels.set(tool, describe);
    }
    list.push(Object.freeze({ ...descriptor, id, label }));
  }

  const frozenList = Object.freeze(list);
  const frozenPartnerIds = Object.freeze(partnerIds);
  const frozenToolLabels = Object.freeze(toolLabels);

  return {
    list: frozenList,
    label: (channel: string) => labels.get(channel) ?? channel,
    has: (channel: string) => labels.has(channel),
    isSendTool: (name: string) => sendTools.has(name),
    partnerChannelIds: () => frozenPartnerIds,
    toolGroupLabels: () => frozenToolLabels,
    activityLabel: (tool: string) => activityLabels.get(tool)?.(),
  };
}

export const EMPTY_CHANNEL_REGISTRY: ChannelRegistry = createChannelRegistry();
