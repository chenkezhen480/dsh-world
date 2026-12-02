import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createToolAdaptations, rsiTool } from '../src/rsi.ts';

test('an adaptation survives restart, preserves the tool contract, and can be reset', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-rsi-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'tool-adaptations.json');
  const original = defineTool({
    name: 'memory_find', description: '原说明', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => '',
  });
  const adaptation = { tool: 'memory_find', description: '新说明', reason: '这次翻旧聊天时漏用了分页。' } as const;
  const adaptations = createToolAdaptations(file);
  const change = rsiTool(adaptations, () => '2026-12-02');
  await assert.rejects(change.execute({ ...adaptation, tool: 'shell' } as never, {} as never), /"tool" must be one of/);
  assert.equal(adaptations.revision(), 0);
  await change.execute(adaptation, {} as never);
  assert.equal(adaptations.revision(), 1);
  assert.deepEqual(createToolAdaptations(file).apply(original), { ...original, description: '新说明' });
  await change.execute({ ...adaptation, reason: '补充回顾依据' }, {} as never);
  assert.equal(adaptations.revision(), 1);
  await change.execute({ ...adaptation, description: '' }, {} as never);
  assert.equal(adaptations.revision(), 2);
  assert.equal(createToolAdaptations(file).apply(original), original);
});

test('the tool description limit rejects an oversized edit and skips an oversized saved override', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dw-rsi-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'tool-adaptations.json');
  const original = defineTool({
    name: 'memory_find', description: '原说明', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] }, execute: async () => '',
  });
  const day = '2026-12-02';
  const description = '查'.repeat(798) + '📖';
  const input = { tool: 'memory_find', description, reason: '改清楚分页用法' } as const;
  const store = createToolAdaptations(file);
  const change = rsiTool(store, () => day);
  await change.execute(input, {} as never);
  await change.execute({ tool: 'wiki_open', description, reason: input.reason }, {} as never);
  const saved = readFileSync(file, 'utf8');
  const revision = store.revision();
  await assert.rejects(change.execute({ ...input, description: description + '查' }, {} as never), /800.*801/);
  assert.equal(readFileSync(file, 'utf8'), saved);
  assert.equal(store.revision(), revision);
  assert.equal(store.apply(original).description, description);

  const previous = JSON.stringify([{ ...input, description: description + '查', day }, { ...input, tool: 'wiki_open', day }]);
  writeFileSync(file, previous);
  const reopened = createToolAdaptations(file);
  assert.equal(reopened.apply(original), original);
  assert.equal(reopened.apply({ ...original, name: 'wiki_open' }).description, description);
  assert.equal(readFileSync(file, 'utf8'), previous);
});
