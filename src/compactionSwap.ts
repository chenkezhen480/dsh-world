import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CORE_SCHEMA, EVENT_SCALAR, eventsToAst, parseEvents, visit, type Node, type ScalarNode } from 'js-yaml';
import { writeWithFilePermissions } from './life/lifeStore.ts';

export type CompactionSwap =
  | { status: 'swapped'; backup: string }
  | { status: 'already' }
  | { status: 'unchanged'; reason: string };

const STOCK = '@deepseek-ai/dsh-compaction-basic';
const OURS = 'dsh-world/compaction';
const stock = /^([ \t]*name:[ \t]*)(['"]?)@deepseek-ai\/dsh-compaction-basic\2(?=[ \t]*(?:#.*)?\r?$)/gm;
const ours = /^([ \t]*name:[ \t]*)(['"]?)dsh-world\/compaction\2(?=[ \t]*(?:#.*)?\r?$)/gm;

/** Read plugin lists only. Other plugin configs can have unrelated fields called `name`. */
function collectPluginNames(list: Node | null | undefined, names: Set<ScalarNode>): void {
  if (list?.kind !== 'sequence') return;
  for (const row of list.items) {
    if (row.kind !== 'mapping') continue;
    const field = (key: string) => row.items.find(pair => pair.key.kind === 'scalar' && pair.key.value === key)?.value;
    const name = field('name'), group = field('group');
    if (name?.kind === 'scalar') names.add(name);
    if ((name?.kind === 'scalar' && name.value === 'cordis:group') || (group?.kind === 'scalar' && group.value === 'true')) {
      collectPluginNames(field('config'), names);
    }
    collectPluginNames(field('insert'), names);
  }
}

function pluginNameOffsets(source: string, filename: string): Set<number> {
  const events = parseEvents(source, { filename });
  const documents = eventsToAst(events, { source, schema: CORE_SCHEMA });
  if (documents.length !== 1) return new Set();
  const names = new Set<ScalarNode>(), offsets = new Set<number>();
  collectPluginNames(documents[0]!.contents, names);
  // The AST preserves the parser's scalar order, including keys. Use it to retain the original formatting.
  const scalars = events.filter(event => event.type === EVENT_SCALAR);
  let index = 0;
  visit(documents, node => {
    if (node.kind !== 'scalar') return;
    const scalar = scalars[index++];
    if (!scalar) throw new Error('YAML scalar location missing');
    if (names.has(node)) offsets.add(scalar.valueStart);
  });
  if (index !== scalars.length) throw new Error('YAML scalar locations do not match');
  return offsets;
}

function backupBeside(file: string): string {
  const backup = `${file}.dsh-world.${randomBytes(16).toString('hex')}.bak`;
  writeWithFilePermissions(backup, readFileSync(file), file);
  return backup;
}

/**
 * Replaces the profile's stock compaction row with `dsh-world/compaction`, the same edit as
 * `scripts/enable-tool-free-compaction.ps1`: a bundle patch cannot do it, because the stock row is written out in the
 * profile's own `cordis.patch.yml`, which sits above every plugin's patch. It changes the file only when exactly one
 * stock row is there, keeps a backup beside it and swaps atomically; DSH has to be restarted to load the new backend.
 */
export function swapStockCompaction(profileDir: string): CompactionSwap {
  const file = join(profileDir, 'cordis.patch.yml');
  if (!existsSync(file)) return { status: 'unchanged', reason: 'profile 里没有 cordis.patch.yml' };
  const text = readFileSync(file, 'utf8');
  // Older profiles may have an unquoted @name. Give the YAML parser an equivalent-length plain scalar.
  const source = text.replace(stock, (line, key: string, quote: string) => quote ? line : key + '_' + STOCK.slice(1));
  let offsets: Set<number>;
  try {
    offsets = pluginNameOffsets(source, file);
  } catch {
    return { status: 'unchanged', reason: 'cordis.patch.yml 读不成 YAML，无法确认哪一条是压缩配置' };
  }
  const startOfValue = (row: RegExpExecArray) => row.index + row[1]!.length;
  const isPluginName = (row: RegExpExecArray) => offsets.has(startOfValue(row) + row[2]!.length);
  if ([...text.matchAll(ours)].some(isPluginName)) return { status: 'already' };
  const rows = [...text.matchAll(stock)].filter(isPluginName);
  if (rows.length !== 1) return { status: 'unchanged', reason: rows.length ? `找到 ${rows.length} 条原版压缩配置，无法确定改哪一条` : '没有找到原版压缩那一行（可能已换成别的压缩，或写法不同）' };
  const backup = backupBeside(file);
  const row = rows[0]!;
  writeWithFilePermissions(file, text.slice(0, startOfValue(row)) + `'${OURS}'` + text.slice(row.index + row[0].length), file);
  return { status: 'swapped', backup };
}

interface Row { name?: unknown; group?: unknown; config?: unknown }
/** The rows of a preset's plugin list that match, including those nested in groups (where DSH's Web host isolates compaction). */
function rowsWhere(rows: unknown, match: (row: Row) => boolean, found: Row[] = []): Row[] {
  if (!Array.isArray(rows)) return found;
  for (const row of rows as Row[]) {
    if (row && match(row)) found.push(row);
    if (row?.group) rowsWhere(row.config, match, found);
  }
  return found;
}
/** Removes the matching rows in place, groups included, and says how many went. */
function removeRows(rows: unknown, match: (row: Row) => boolean): number {
  if (!Array.isArray(rows)) return 0;
  let removed = 0;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index] as Row | undefined;
    if (row && match(row)) { rows.splice(index, 1); removed++; } else if (row?.group) removed += removeRows(row.config, match);
  }
  return removed;
}
/** DSH's own editor for profile rows: the one its settings pages save through, which also reloads the row. */
export interface ConfigEditor {
  entries(): ConfigEntry[];
  edit(entry: ConfigEntry, change: (raw: unknown, inherited: unknown) => unknown): Promise<void>;
  configuration?(): { entry: ConfigEntry; inherited: unknown; override?: unknown }[];
}
interface ConfigEntry { options: { id?: string; name?: string; config?: unknown } }
const PRESET = '@deepseek-ai/dsh-agent-preset';
const isPreset = (entry: ConfigEntry) => entry.options.name === PRESET;
const plugins = (config: unknown) => (config as { plugins?: unknown } | undefined)?.plugins;
const usesWorldCompaction = (config: unknown) => rowsWhere(plugins(config), row => row.name === OURS).length > 0;
export const hasAgentPresets = (editor: ConfigEditor | undefined) => editor?.entries().some(isPreset) ?? false;

function overriddenCompactionPreset(editor: ConfigEditor, id: string) {
  if (!editor.entries().some(entry => isPreset(entry) && presetId(entry) === id && usesWorldCompaction(entry.options.config))) return;
  return editor.configuration?.().find(({ entry, override }) => isPreset(entry) && presetId(entry) === id && usesWorldCompaction(override));
}

export function compactionPresetOverride(editor: ConfigEditor, id: string, profileDir: string | undefined) {
  const row = overriddenCompactionPreset(editor, id);
  return row ? { preset: id, canRestore: Boolean(profileDir && Array.isArray(plugins(row.inherited))) } : null;
}

/** Return the inherited value through DSH's editor so it removes the profile override. */
export async function restoreCompactionPreset(editor: ConfigEditor, id: string, profileDir: string): Promise<void> {
  const row = overriddenCompactionPreset(editor, id);
  if (!row || !Array.isArray(plugins(row.inherited))) throw new Error(`预设 ${id} 没有可还原的压缩覆盖`);
  const file = join(profileDir, 'cordis.patch.yml');
  await editor.edit(row.entry, (raw, inherited) => {
    if (!isDeepStrictEqual(raw, row.override) || !Array.isArray(plugins(inherited))) throw new Error(`预设 ${id} 已变化，请刷新后再试`);
    backupBeside(file);
    return inherited;
  });
}

// DSH 0.2.2 folded `list_agents` into the subagent-control package. A preset copied on 0.2.1 still names this row, and
// DSH then refuses to mount that whole preset, so no session using it can be resumed.
const RETIRED = '@deepseek-ai/dsh-tool-subagent-control/list-agents';
const isRetired = (row: Row) => row.name === RETIRED;
/** The copied preset without the rows DSH itself no longer ships, or undefined when there is nothing to drop; the input is not changed. */
export function dropRetiredRows(config: unknown, inherited: unknown): unknown {
  if (rowsWhere((inherited as { plugins?: unknown } | undefined)?.plugins, isRetired).length) return undefined;
  const next = structuredClone(config) as { plugins?: unknown };
  return removeRows(next?.plugins, isRetired) ? next : undefined;
}
const presetId = (entry: ConfigEntry) => String((entry.options.config as { id?: unknown } | undefined)?.id ?? entry.options.id);
/**
 * On every start, drops the retired rows from each preset copied into the profile, with a backup of the profile patch
 * first. Only a row DSH no longer ships beneath the copy goes, so the same copy on DSH 0.2.1 is left alone. The editor
 * reloads the row; sessions that already failed to resume come back after a DSH restart.
 */
export async function repairCopiedPresets(deps: { editor: ConfigEditor; profileDir: string; report(message: string): void }): Promise<void> {
  const repaired: string[] = [];
  let backup = '（原来没有 cordis.patch.yml）';
  try {
    const broken = (deps.editor.configuration?.() ?? []).filter(({ entry, inherited }) => entry.options.name === PRESET && dropRetiredRows(entry.options.config, inherited) !== undefined);
    if (!broken.length) return;
    const file = join(deps.profileDir, 'cordis.patch.yml');
    if (existsSync(file)) backup = backupBeside(file);
    for (const { entry } of broken) {
      await deps.editor.edit(entry, (raw, inherited) => {
        const next = dropRetiredRows(raw, inherited);
        if (next === undefined) throw new Error(`预设 ${presetId(entry)} 在写入前变了`);
        return next;
      });
      repaired.push(presetId(entry));
    }
  } catch (error) {
    const done = repaired.length ? `已修好预设 ${repaired.join('、')}；` : '';
    deps.report(`${done}没能删掉 profile 预设里 DSH 已不再提供的 list-agents 那一行：${error instanceof Error ? error.message : String(error)}。用这个预设的会话会打不开，可以退出 DSH 后在 cordis.patch.yml 里手动删掉 ${RETIRED} 那一行（原文件备份在 ${backup}）。`);
    return;
  }
  deps.report(`已从 profile 里的预设 ${repaired.join('、')} 删掉 DSH 已不再提供的 list-agents 那一行（原文件备份在 ${backup}）。重启 DSH 后，用这个预设的会话就能正常打开。`);
}

/**
 * Once per world, when the plugin first runs in a profile: make the profile use the tool-free compaction. The attempt is
 * remembered only when it succeeded or was already done, so a partner who later puts the stock one back is left alone,
 * while a profile this could not read is looked at again next start.
 */
export function swapCompactionOnce(deps: { enabled: boolean; profileDir: string | undefined; done(): boolean; markDone(): void; report(message: string): void }): void {
  if (!deps.enabled || deps.done() || !deps.profileDir) return;
  let result: CompactionSwap;
  try { result = swapStockCompaction(deps.profileDir); }
  catch (error) { deps.report(`没能把压缩换成 dsh-world 的“只留对话”压缩：${error instanceof Error ? error.message : String(error)}`); return; }
  if (result.status === 'unchanged') { deps.report(`没有换成 dsh-world 的“只留对话”压缩（${result.reason}）：自动压缩仍由预设自带的压缩负责，dsh-world 的 75% 触发线不生效；控制台的“压缩家会话”和回顾后压缩使用原有引擎。`); return; }
  deps.markDone();
  if (result.status !== 'swapped') return;
  deps.report(`已把 profile 的压缩换成 dsh-world 的“只留对话”压缩，重启 DSH 后生效（原文件备份在 ${result.backup}）。不想换：恢复备份，并在 dsh-world 配置里写 replaceCompaction: false。`);
}
