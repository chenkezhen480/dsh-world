import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createArchiveStore } from './base/lib/store.js';
import { createArchiveStore as createMultiStore } from './multi/lib/store.js';
import { createMemory as oldMemory } from './base/lib/memory.js';
import { createMemory as newMemory } from './multi/lib/memory.js';
import { records } from '../seed.mjs';

const data = JSON.parse(readFileSync('cases/own-common-telescope.json', 'utf8'));
const labRows = records(data);
const size = 50_000, extraCount = size - labRows.length;
const fill = labRows.filter(row => !row.content.includes('林澄') && row.content.length > 20);
const start = Date.parse('2025-01-01T00:00:00.000Z');
const baseRoot = 'bench/base', multiRoot = 'bench/multi';
const timeZone = 'Asia/Shanghai';
const config = root => ({ root, worldId: 'lab', agentPreset: 'standard', timeZone });
if (!existsSync(multiRoot)) {
  mkdirSync(join(baseRoot, 'diary'), { recursive: true });
  for (const [day, text] of Object.entries(data.diary)) writeFileSync(join(baseRoot, 'diary', day + '.md'), text);
  const seed = createArchiveStore(config(baseRoot));
  try {
    const extra = Array.from({ length: extraCount }, (_, i) => {
      const source = fill[i % fill.length], id = 'offline-' + (i + 1);
      return { ...source, recordId: id, sourceMessageId: id, sourceSessionId: 'lme-offline', turnId: id, sourceSeq: i + 1,
        occurredAt: new Date(start + i * 60_000).toISOString() };
    });
    await seed.commitRecords([...extra, ...labRows]);
  } finally { seed.close(); }
  cpSync(baseRoot, multiRoot, { recursive: true });
}

const older = createArchiveStore(config(baseRoot)), newer = createMultiStore(config(multiRoot));
const deps = (archive, root) => ({ store: archive.memory, sources: { diaryDir: join(root, 'diary') }, timeZone, visible: id => id.startsWith('lme-') });
const old = oldMemory(deps(older, baseRoot)), multi = newMemory(deps(newer, multiRoot));
const variants = [
  ['baselineSingle', old, '林澄'], ['candidateSingle', multi, '林澄'],
  ['baselineLiteralPhrase', old, '林澄 天文馆'], ['candidateMulti', multi, '林澄 天文馆'],
];
const store = Object.fromEntries(variants.map(([name]) => [name, []]));
const results = new Map();
try {
  for (let trial = 0; trial < 35; trial++) {
    for (let i = 0; i < variants.length; i++) {
      const [name, memory, query] = variants[(trial + i) % variants.length];
      const page = await memory.find({ query, limit: 8 });
      if (trial >= 5) store[name].push(page.search.elapsedMs);
      results.set(name, page.items);
    }
  }
  const evidence = item => item.excerpt.includes('林澄那次在天文馆借的是蓝色望远镜');
  assert.deepEqual(results.get('baselineSingle'), results.get('candidateSingle'));
  assert.ok(!results.get('baselineSingle').some(evidence));
  assert.equal(results.get('baselineLiteralPhrase').length, 0);
  assert.ok(evidence(results.get('candidateMulti')[0]));
  const rounded = n => Math.round(n * 100) / 100;
  const summary = { size, note: 'one lab archive with synthetic repetitions added, warm alternating queries, 30 samples per query', timings: Object.fromEntries(Object.entries(store).map(([name, values]) => {
    values.sort((a, b) => a - b);
    return [name, { results: results.get(name).length, medianMs: rounded((values[14] + values[15]) / 2), p95Ms: values[28] }];
  })) };
  writeFileSync('results/benchmark.json', JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally { older.close(); newer.close(); }
