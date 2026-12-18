import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactionPresetOverride, repairCopiedPresets, restoreCompactionPreset, swapCompactionOnce, swapStockCompaction, type ConfigEditor } from 'dsh-world-core/internal/compactionSwap';

const stockRow = (quote = "'") => `      - id: compaction-basic\n        name: ${quote}@deepseek-ai/dsh-compaction-basic${quote}\n`;
const patch = (rows: string) => `- id: compaction\n  name: cordis:group\n  config:\n${rows}      - id: command-compact\n        name: '@deepseek-ai/dsh-command-compact'\n`;
function profile(t: import('node:test').TestContext, text?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'dw-swap-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (text !== undefined) writeFileSync(join(dir, 'cordis.patch.yml'), text, 'utf8');
  return { dir, file: join(dir, 'cordis.patch.yml'), read: () => readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'), backups: () => readdirSync(dir).filter(name => name.endsWith('.bak')) };
}

test('the one stock compaction row is replaced, with a backup of the whole file, whatever the quoting or line endings', t => {
  for (const [name, text] of [['single quotes', patch(stockRow("'"))], ['double quotes', patch(stockRow('"'))], ['bare', patch(stockRow(''))], ['CRLF', patch(stockRow()).replace(/\n/g, '\r\n')], ['BOM', '﻿' + patch(stockRow())]] as const) {
    const p = profile(t, text);
    const result = swapStockCompaction(p.dir);
    assert.equal(result.status, 'swapped', name);
    const swapped = p.read();
    assert.match(swapped, /name: 'dsh-world\/compaction'/, name);
    assert.doesNotMatch(swapped, /dsh-compaction-basic/, name);
    assert.equal(swapped.replace("'dsh-world/compaction'", 'X').replace(/\r/g, ''), text.replace(/@deepseek-ai\/dsh-compaction-basic/, 'X').replace(/['"]X['"]|X/, 'X').replace(/\r/g, '').replace(/name: ['"]?X['"]?/, 'name: X'), `${name}: nothing else in the file changed`);
    assert.equal(swapped.startsWith('﻿'), text.startsWith('﻿'), `${name}: the byte order mark is kept`);
    assert.equal(p.backups().length, 1); assert.equal(readFileSync(join(p.dir, p.backups()[0]!), 'utf8'), text, `${name}: the backup is the original`);
    assert.equal(readdirSync(p.dir).filter(file => file.endsWith('.tmp')).length, 0);
    assert.equal((result as { backup: string }).backup, join(p.dir, p.backups()[0]!));
  }
});

test('a profile that already uses it, has none to swap, or is ambiguous is left exactly as it is', t => {
  const already = profile(t, patch("      - id: compaction-basic\n        name: 'dsh-world/compaction'\n"));
  assert.deepEqual(swapStockCompaction(already.dir), { status: 'already' });
  const none = profile(t, patch(''));
  assert.equal(swapStockCompaction(none.dir).status, 'unchanged'); assert.match((swapStockCompaction(none.dir) as { reason: string }).reason, /没有找到/);
  const two = profile(t, patch(stockRow() + stockRow()));
  const before = two.read();
  assert.match((swapStockCompaction(two.dir) as { reason: string }).reason, /2 条/);
  const missing = profile(t);
  assert.equal(swapStockCompaction(missing.dir).status, 'unchanged');
  for (const p of [already, none, two]) assert.equal(p.backups().length, 0, 'no backup when nothing changed');
  assert.equal(two.read(), before);
});
test('a line that looks like a plugin name inside a YAML block is preserved', t => {
  const block = "- id: notes\n  config:\n    text: |\n      name: dsh-world/compaction\n      name: '@deepseek-ai/dsh-compaction-basic'\n";
  const p = profile(t, block + patch(stockRow()));
  assert.equal(swapStockCompaction(p.dir).status, 'swapped');
  assert.equal(p.read(), block + patch("      - id: compaction-basic\n        name: 'dsh-world/compaction'\n"));
});

test('only names on plugin rows are candidates, including rows under insert', t => {
  const config = (value: string) => `- id: custom\n  name: custom-plugin\n  config:\n    name: '${value}'\n`;
  const onlyConfig = profile(t, config('@deepseek-ai/dsh-compaction-basic'));
  assert.equal(swapStockCompaction(onlyConfig.dir).status, 'unchanged');
  assert.equal(onlyConfig.read(), config('@deepseek-ai/dsh-compaction-basic'));
  const inserted = "- insert:\n    - id: compaction-basic\n      name: '@deepseek-ai/dsh-compaction-basic' # keep this\n";
  const realPlugin = profile(t, config('dsh-world/compaction') + inserted);
  assert.equal(swapStockCompaction(realPlugin.dir).status, 'swapped');
  assert.equal(realPlugin.read(), config('dsh-world/compaction') + inserted.replace('@deepseek-ai/dsh-compaction-basic', 'dsh-world/compaction'));
});

test('it is tried once: a swap or an existing one is remembered, a profile it could not read is looked at again, and it can be switched off', async t => {
  const run = async (p: ReturnType<typeof profile>, overrides: Partial<Parameters<typeof swapCompactionOnce>[0]> = {}) => {
    let done = false; const reports: string[] = [];
    const deps = { enabled: true, profileDir: p.dir, done: () => done, markDone: () => { done = true; }, report: (message: string) => { reports.push(message); }, ...overrides };
    await swapCompactionOnce(deps);
    return { done: () => done, reports, again: () => swapCompactionOnce(deps) };
  };
  const fresh = profile(t, patch(stockRow()));
  const first = await run(fresh);
  assert.equal(first.done(), true); assert.equal(first.reports.length, 1); assert.match(first.reports[0]!, /重启 DSH 后生效[\s\S]*备份在[\s\S]*replaceCompaction: false/);
  await first.again(); assert.equal(fresh.backups().length, 1, 'the second start does nothing');
  // The partner puts the stock row back by hand: it is not swapped again once it has been done.
  writeFileSync(fresh.file, patch(stockRow()), 'utf8');
  await first.again(); assert.match(fresh.read(), /dsh-compaction-basic/);

  const existing = await run(profile(t, patch("      - id: compaction-basic\n        name: 'dsh-world/compaction'\n")));
  assert.equal(existing.done(), true); assert.deepEqual(existing.reports, [], 'nothing to say when it was already so');
  const unreadable = await run(profile(t, patch('')));
  assert.equal(unreadable.done(), false, 'not remembered, so a later start looks again');
  assert.match(unreadable.reports[0]!, /没有找到原版压缩那一行[\s\S]*75% 触发线不生效/, 'a skipped swap says what is still in effect');
  assert.equal((await run(profile(t, patch(stockRow())), { enabled: false })).done(), false);
  assert.equal((await run(profile(t, patch(stockRow())), { profileDir: undefined })).done(), false);
  const unreadableFile = profile(t);
  mkdirSync(unreadableFile.file);
  const failing = await run(unreadableFile);
  assert.equal(failing.done(), false); assert.match(failing.reports[0]!, /没能把压缩换成/);
});

// The shape of DSH's Web standard preset: compaction sits in an isolated group inside the preset's plugin list.
const webPreset = (compaction = '@deepseek-ai/dsh-compaction-basic') => ({
  id: 'standard', order: 1,
  plugins: [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'You are a coding agent.' } },
    { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', config: { disabled: { __jsExpr: "process.platform === 'win32'" } } },
    { id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true }, config: [
      { id: 'compaction-basic', name: compaction },
      { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
    ] },
  ],
});
test('restore refuses inherited compaction and a changed override without touching the profile', async t => {
  const p = profile(t, '[]\n');
  const config = webPreset('dsh-world/compaction');
  const inherited = webPreset();
  const entry = { options: { id: 'preset-standard', name: '@deepseek-ai/dsh-agent-preset', config } };
  let override: unknown = {};
  const editor: ConfigEditor = {
    entries: () => [entry],
    configuration: () => [{ entry, inherited, override }],
    edit: async (_target, change) => { change({ ...config, order: 2 }, inherited); },
  };
  assert.equal(compactionPresetOverride(editor, 'standard', p.dir), null);
  await assert.rejects(restoreCompactionPreset(editor, 'standard', p.dir), /没有可还原/);
  override = config;
  await assert.rejects(restoreCompactionPreset(editor, 'standard', p.dir), /已变化/);
  assert.equal(p.read(), '[]\n');
  assert.deepEqual(p.backups(), []);
});

const retired = { id: 'tool-subagent-list-agents', name: '@deepseek-ai/dsh-tool-subagent-control/list-agents' };
// The delegation group as DSH 0.2.1 shipped it; DSH 0.2.2 ships it without the list-agents row.
const delegation = (...rows: object[]) => ({ id: 'delegation', name: 'cordis:group', group: true, config: [{ id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' }, ...rows] });
const copiedOn021 = () => ({ ...webPreset('dsh-world/compaction'), plugins: [...webPreset('dsh-world/compaction').plugins, delegation(retired)] });
const shippedBy = (...rows: object[]) => ({ ...webPreset(), plugins: [...webPreset().plugins, delegation(...rows)] });
function repairEditor(config: unknown, inherited: unknown, options: { configuration?: false; fail?: string } = {}) {
  const entry = { options: { id: 'preset-standard', name: '@deepseek-ai/dsh-agent-preset', config } };
  const written: unknown[] = [];
  const editor: ConfigEditor = {
    entries: () => [entry],
    edit: async (target, change) => { assert.equal(target, entry); if (options.fail) throw new Error(options.fail); written.push(change(structuredClone(config), structuredClone(inherited))); },
    ...(options.configuration === false ? {} : { configuration: () => [{ entry: { options: { id: 'dsh-world', name: 'dsh-world', config: {} } }, inherited: {} }, { entry, inherited: structuredClone(inherited) }] }),
  };
  return { editor, written };
}
async function repair(p: { dir: string }, editor: ConfigEditor, homeDir?: string) {
  const reports: string[] = [];
  await repairCopiedPresets({ editor, profileDir: p.dir, homeDir, report: message => { reports.push(message); } });
  return reports;
}

test('a preset copied on DSH 0.2.1 loses only the list-agents row DSH 0.2.2 no longer ships, with a backup, and says a restart brings its sessions back', async t => {
  const p = profile(t, "- id: preset-standard\n  name: '@deepseek-ai/dsh-agent-preset'\n");
  const { editor, written } = repairEditor(copiedOn021(), shippedBy());
  const reports = await repair(p, editor);
  assert.deepEqual(written, [{ ...copiedOn021(), plugins: [...webPreset('dsh-world/compaction').plugins, delegation()] }], 'everything else in the copy, our compaction and an unevaluated !!js expression included, stays');
  assert.equal(p.backups().length, 1, 'the profile patch is backed up first');
  assert.equal(reports.length, 1);
  assert.match(reports[0]!, /预设 standard[\s\S]*list-agents[\s\S]*重启 DSH/);
});

test('a copied standard preset retains World compaction when DSH replaces its office tool', async t => {
  const p = profile(t, '[]\n');
  const office = { id: 'tool-office', name: '@deepseek-ai/dsh-tool-office', disabled: true };
  const document = { id: 'tool-document', name: '@deepseek-ai/dsh-tool-document' };
  const worldPreset = webPreset('dsh-world/compaction');
  const copy = { ...worldPreset, plugins: [...worldPreset.plugins, office] };
  const stock = webPreset();
  const inherited = { ...stock, plugins: [...stock.plugins, document] };
  const { editor, written } = repairEditor(copy, inherited);
  await repair(p, editor);
  assert.deepEqual(written, [{ ...worldPreset, plugins: [...worldPreset.plugins, { ...office, name: document.name }] }]);
  assert.equal(p.backups().length, 1);
  const olderHost = repairEditor(copy, { ...stock, plugins: [...stock.plugins, office] });
  await repair(p, olderHost.editor);
  assert.deepEqual(olderHost.written, []);
});

test('preset migration backs up a DSH home override before the host editor can write it', async t => {
  const p = profile(t);
  const home = profile(t, '# home patch\n');
  const { editor } = repairEditor(copiedOn021(), shippedBy());
  const edit = editor.edit;
  editor.edit = (entry, change) => edit(entry, (current, inherited) => {
    const next = change(current, inherited);
    assert.equal(home.backups().length, 1);
    assert.equal(readFileSync(join(home.dir, home.backups()[0]!), 'utf8'), '# home patch\n');
    return next;
  });
  const reports = await repair(p, editor, home.dir);
  assert.match(reports[0]!, /已迁移.*\.bak/);
  assert.equal(p.backups().length, 0);
});

test('the copy is left alone while DSH still ships the row, when it has no such row, or when the host cannot say what it ships', async t => {
  const p = profile(t, '');
  for (const [name, copy, inherited, options] of [
    ['DSH 0.2.1 still ships it', copiedOn021(), shippedBy(retired), {}],
    ['nothing retired in the copy', shippedBy(), shippedBy(), {}],
    ['an older host editor', copiedOn021(), shippedBy(), { configuration: false }],
  ] as const) {
    const { editor, written } = repairEditor(copy, inherited, options);
    assert.deepEqual(await repair(p, editor), [], name);
    assert.deepEqual(written, [], name);
  }
  assert.equal(p.backups().length, 0, 'nothing written, nothing backed up');
});

test('a failed repair is reported with the manual fix and never rejects the startup chain', async t => {
  const p = profile(t, '');
  const reports = await repair(p, repairEditor(copiedOn021(), shippedBy(), { fail: 'Configuration entry is no longer available' }).editor);
  assert.equal(reports.length, 1);
  assert.match(reports[0]!, /没能迁移[\s\S]*Configuration entry is no longer available[\s\S]*cordis\.patch\.yml/);
});

test('standalone dsh-world-core swaps to dsh-world-core/compaction and detects its preset overrides', t => {
  const p = profile(t, patch(stockRow()));
  const swapped = swapStockCompaction(p.dir, 'dsh-world-core/compaction');
  assert.equal(swapped.status, 'swapped');
  assert.match(p.read(), /name: 'dsh-world-core\/compaction'/);
  assert.deepEqual(swapStockCompaction(p.dir, 'dsh-world-core/compaction'), { status: 'already' });
  assert.deepEqual(swapStockCompaction(p.dir), { status: 'already' }, 'either world compaction satisfies already-swapped');

  const config = webPreset('dsh-world-core/compaction');
  const inherited = webPreset();
  const entry = { options: { id: 'preset-standard', name: '@deepseek-ai/dsh-agent-preset', config } };
  const editor: ConfigEditor = {
    entries: () => [entry],
    configuration: () => [{ entry, inherited, override: config }],
    edit: async () => {},
  };
  assert.deepEqual(compactionPresetOverride(editor, 'standard', p.dir), { preset: 'standard', canRestore: true });

  const onceProfile = profile(t, patch(stockRow()));
  let done = false;
  const reports: string[] = [];
  swapCompactionOnce({
    enabled: true, profileDir: onceProfile.dir, compactionName: 'dsh-world-core/compaction',
    done: () => done, markDone: () => { done = true; }, report: msg => { reports.push(msg); },
  });
  assert.equal(done, true);
  assert.match(onceProfile.read(), /name: 'dsh-world-core\/compaction'/);
  assert.match(reports[0]!, /dsh-world-core/);
});
