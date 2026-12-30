import { readFileSync, statSync } from 'node:fs';
import { load } from 'js-yaml';
import { durableWrite, writeWithFilePermissions } from './life/lifeStore.ts';
import { validWorldId } from './worldRoutes.ts';

/** The loader id of a world added from the console; the first world keeps whatever id its partner gave it. */
export const worldEntryId = (worldId: string, packageName = 'dsh-world') => `${packageName}-${worldId}`;

const said = (line: string) => line.trim() !== '' && !line.trimStart().startsWith('#');
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Adds one more world to the profile's patch file, as the row the README has partners write by hand. The host's
 * config editor can only change rows that are already loaded, so the row is appended as text: every line already
 * there, comments included, stays as it is. The host reads the file when it starts, so the world appears after a
 * restart. Refuses, with the reason, anything it cannot add safely.
 */
export function addWorldEntry(patchFile: string, worldId: string, companionName: string, packageName = 'dsh-world'): void {
  if (!validWorldId(worldId)) throw new Error('世界的名字只能用字母、数字、- 和 _，以字母或数字开头，最多 64 个字符');
  const existing = statSync(patchFile, { throwIfNoEntry: false });
  const before = existing ? readFileSync(patchFile, 'utf8') : '';
  const lines = before.split(/\r?\n/);
  const rows = lines.filter(said);
  // A new profile's patch is the host's comment and an empty list; the list is what the first row replaces.
  const emptyList = rows.length === 1 && rows[0]!.trim() === '[]';
  // Appending a row is only safe to a block list; any other shape is left for its owner to edit.
  if (rows.length && !emptyList && !rows.some(line => line.startsWith('- '))) throw new Error(`配置文件 ${patchFile} 不是逐条列出的格式，请手动添加（见 README「添加第二个世界」）`);
  const entryId = worldEntryId(worldId, packageName);
  const taken = new RegExp(String.raw`^\s*(?:-\s+)?(?:worldId:\s*['"]?${escapeRegExp(worldId)}['"]?|id:\s*['"]?${escapeRegExp(entryId)}['"]?)\s*(?:#.*)?$`, 'i');
  if (rows.some(line => taken.test(line))) throw new Error(`配置里已经有 ${worldId} 这个世界了`);
  const row = [
    `# ${packageName}：从世界控制台新增的世界。`,
    '- insert:',
    `    - id: ${entryId}`,
    `      name: ${packageName}`,
    '      config:',
    `        worldId: ${/^(?:\d|true$|false$|null$)/i.test(worldId) ? JSON.stringify(worldId) : worldId}`,
    ...(companionName ? [`        companionName: ${JSON.stringify(companionName)}`] : []),
    '',
  ].join('\n');
  const kept = (emptyList ? before.replace(/^[ \t]*\[\][ \t]*\r?\n?/m, '') : before).replace(/\s*$/, '');
  const next = kept ? `${kept}\n\n${row}` : row;
  if (existing) writeWithFilePermissions(patchFile, next, patchFile);
  else durableWrite(patchFile, next);
}

/**
 * Removes a single console-added `- insert:` world block from the profile's patch file, leaving every other line,
 * comment, and line ending intact. Refuses default/hand-merged entries and never deletes `<dshHome>/worlds/<worldId>`.
 */
export function removeWorldEntry(patchFile: string, worldId: string, packageName = 'dsh-world'): void {
  if (!validWorldId(worldId)) throw new Error('世界的名字只能用字母、数字、- 和 _，以字母或数字开头，最多 64 个字符');
  const existing = statSync(patchFile, { throwIfNoEntry: false });
  if (!existing) throw new Error(`找不到配置文件 ${patchFile}`);
  const before = readFileSync(patchFile, 'utf8');
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const lines = before.split(/\r?\n/);
  const rows = lines.filter(said);
  if (!rows.length || !rows.some(line => line.startsWith('- '))) {
    throw new Error(`配置文件 ${patchFile} 不是逐条列出的格式，请手动移除`);
  }
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) if (lines[i]!.startsWith('- ')) starts.push(i);
  const targetEntryId = worldEntryId(worldId, packageName).toLowerCase();
  const marker = `# ${packageName}：从世界控制台新增的世界。`;
  let match: { start: number; end: number } | undefined;
  for (let idx = 0; idx < starts.length; idx++) {
    const start = starts[idx]!;
    let end = idx + 1 < starts.length ? starts[idx + 1]! : lines.length;
    while (end > start && lines[end - 1]!.trim() === '') end--;
    while (end > start && lines[end - 1]!.trimStart().startsWith('#')) end--;
    let parsed: unknown;
    try { parsed = load(lines.slice(start, end).join('\n')); }
    catch { continue; }
    if (!Array.isArray(parsed) || parsed.length !== 1) continue;
    const item = parsed[0] as { insert?: unknown } | null;
    if (!item || typeof item !== 'object' || !Array.isArray(item.insert) || item.insert.length !== 1) continue;
    const row = item.insert[0] as { id?: unknown; name?: unknown; config?: { worldId?: unknown } } | null;
    if (!row || typeof row !== 'object') continue;
    const rowId = typeof row.id === 'string' ? row.id.toLowerCase() : '';
    const rowWorldId = row.config && row.config.worldId !== undefined ? String(row.config.worldId).toLowerCase() : '';
    if (rowId === targetEntryId || (row.name === packageName && rowWorldId === worldId.toLowerCase())) {
      const commentStart = start > 0 && lines[start - 1]!.trim() === marker ? start - 1 : start;
      match = { start: commentStart, end };
      break;
    }
  }
  if (!match) {
    throw new Error(`配置文件 ${patchFile} 里没有找到可从控制台移除的「${worldId}」新增条目（默认或手动条目请直接编辑该文件，或设为 disabled: true）`);
  }
  const beforeLines = lines.slice(0, match.start);
  const afterLines = lines.slice(match.end);
  while (beforeLines.length && beforeLines.at(-1)!.trim() === '' && afterLines.length && afterLines[0]!.trim() === '') {
    afterLines.shift();
  }
  const merged = [...beforeLines, ...afterLines];
  while (merged.length && merged.at(-1)!.trim() === '') merged.pop();
  const next = merged.length ? `${merged.join(eol)}${eol}` : `[]${eol}`;
  writeWithFilePermissions(patchFile, next, patchFile);
}
