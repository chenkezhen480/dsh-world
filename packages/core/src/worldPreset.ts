import type { ConfigEditor } from './compactionSwap.ts';

const PRESET_PLUGIN = '@deepseek-ai/dsh-agent-preset';
const STOCK_COMPACTION = '@deepseek-ai/dsh-compaction-basic';
const BASE_PRESET_ID = 'standard';

export interface PresetDefinition {
  id: string;
  name?: string;
  description?: string;
  order?: number;
  plugins: unknown[];
}

export interface AgentPresetRegistrar {
  list(): Promise<{ id: string }[]>;
  register(definition: PresetDefinition): Promise<() => Promise<void>>;
}

interface PresetRow {
  name?: unknown;
  group?: unknown;
  config?: unknown;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Replaces `@deepseek-ai/dsh-compaction-basic` anywhere in a preset plugin tree (including isolated groups)
 * without mutating the source array or cloning opaque Loader expression objects (`!!js`).
 */
export function replaceCompactionRow(
  plugins: readonly unknown[],
  compactionName: string,
  extraConfig?: Record<string, unknown>,
): { plugins: unknown[]; replaced: boolean } {
  let replaced = false;
  const next = plugins.map(item => {
    if (!isPlainObject(item)) return item;
    const row = item as PresetRow;
    if (row.name === STOCK_COMPACTION) {
      replaced = true;
      const mergedConfig = extraConfig
        ? { ...(isPlainObject(row.config) ? row.config : {}), ...extraConfig }
        : row.config;
      return { ...item, name: compactionName, ...(mergedConfig === undefined ? {} : { config: mergedConfig }) };
    }
    if ((row.group === true || row.name === 'cordis:group') && Array.isArray(row.config)) {
      const inner = replaceCompactionRow(row.config, compactionName, extraConfig);
      if (inner.replaced) {
        replaced = true;
        return { ...item, config: inner.plugins };
      }
    }
    return item;
  });
  return { plugins: next, replaced };
}

export async function registerWorldPreset(deps: {
  presetId: string;
  compactionName: string;
  timeZone: string;
  agentPresets: AgentPresetRegistrar;
  configEditor: Pick<ConfigEditor, 'entries'>;
  warn(message: string): void;
}): Promise<(() => Promise<void>) | undefined> {
  const existing = await deps.agentPresets.list();
  if (existing.some(preset => preset.id === deps.presetId)) return undefined;
  const standard = deps.configEditor.entries().find(entry => {
    if (entry.options.name !== PRESET_PLUGIN) return false;
    const config = entry.options.config as { id?: unknown } | undefined;
    return String(config?.id ?? entry.options.id) === BASE_PRESET_ID;
  });
  const basePlugins = (standard?.options.config as { plugins?: unknown } | undefined)?.plugins;
  if (!Array.isArray(basePlugins)) {
    deps.warn(`没有找到 ${BASE_PRESET_ID} 预设定义，未能注册专属预设 ${deps.presetId}`);
    return undefined;
  }
  const { plugins, replaced } = replaceCompactionRow(basePlugins, deps.compactionName, { timeZone: deps.timeZone });
  if (!replaced) {
    deps.warn(`${BASE_PRESET_ID} 预设里没有找到 ${STOCK_COMPACTION}，未能注册专属预设 ${deps.presetId}`);
    return undefined;
  }
  return deps.agentPresets.register({
    id: deps.presetId,
    name: deps.presetId,
    description: '沿用标准工具，启用 dsh-world 轻量结构化中文无工具压缩（不合并旧摘要、无 <recent-messages> 重复留尾）',
    order: 10,
    plugins,
  });
}
