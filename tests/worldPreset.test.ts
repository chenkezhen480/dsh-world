import assert from 'node:assert/strict';
import test from 'node:test';
import { replaceCompactionRow, registerWorldPreset } from 'dsh-world-core/internal/worldPreset';

test('replaceCompactionRow replaces nested stock compaction without mutating input or touching !!js values', () => {
  const jsExpr = { __jsExpr: 'process.platform === "win32"' };
  const original = [
    { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: jsExpr },
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true },
      config: [
        { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', config: { auto: true } },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
      ],
    },
  ];
  const { plugins, replaced } = replaceCompactionRow(original, 'dsh-world/compaction', { timeZone: 'Asia/Shanghai' });
  assert.equal(replaced, true);
  // Original array and rows stay untouched.
  assert.equal((original[1]!.config as { name: string }[])[0]!.name, '@deepseek-ai/dsh-compaction-basic');
  const group = (plugins[1] as { config: { id: string; name: string; config?: Record<string, unknown> }[] }).config;
  assert.deepEqual(group[0], {
    id: 'compaction-basic',
    name: 'dsh-world/compaction',
    config: { auto: true, timeZone: 'Asia/Shanghai' },
  });
  assert.equal(group[1]!.name, '@deepseek-ai/dsh-command-compact');
  assert.equal((plugins[0] as { disabled: unknown }).disabled, jsExpr, 'opaque expression objects stay intact');
});

test('registerWorldPreset registers a dedicated preset derived from standard without modifying standard', async () => {
  const registered: { id: string; name?: string; plugins: unknown[] }[] = [];
  const standardPlugins = [
    { id: 'persona', name: '@deepseek-ai/dsh-persona' },
    { id: 'compaction', group: true, config: [{ id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' }] },
  ];
  const editor = {
    entries: () => [{ options: { id: 'preset-standard', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'standard', plugins: standardPlugins } } }],
    edit: async () => { throw new Error('must never edit standard preset'); },
  };
  let disposed = false;
  const agentPresets = {
    list: async () => registered.map(item => ({ id: item.id })),
    register: async (def: { id: string; name?: string; plugins: unknown[] }) => {
      registered.push(def);
      return async () => { disposed = true; };
    },
  };
  const warnings: string[] = [];
  const unregister = await registerWorldPreset({
    presetId: 'dsh-world',
    compactionName: 'dsh-world/compaction',
    timeZone: 'Asia/Shanghai',
    agentPresets,
    configEditor: editor,
    warn: message => warnings.push(message),
  });
  assert.equal(warnings.length, 0);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]!.id, 'dsh-world');
  assert.equal((standardPlugins[1]!.config as { name: string }[])[0]!.name, '@deepseek-ai/dsh-compaction-basic');
  const group = (registered[0]!.plugins[1] as { config: { name: string; config: { timeZone: string } }[] }).config;
  assert.equal(group[0]!.name, 'dsh-world/compaction');
  assert.equal(group[0]!.config.timeZone, 'Asia/Shanghai');

  // Second world / duplicate registration skips cleanly.
  const second = await registerWorldPreset({
    presetId: 'dsh-world',
    compactionName: 'dsh-world/compaction',
    timeZone: 'UTC',
    agentPresets,
    configEditor: editor,
    warn: message => warnings.push(message),
  });
  assert.equal(second, undefined);
  assert.equal(registered.length, 1);
  assert.equal(warnings.length, 0);

  await unregister?.();
  assert.equal(disposed, true);
});
