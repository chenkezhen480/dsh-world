import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createArchiveStore } from './build/store.js';
import { createMemoryStore as newStore, decodeRef } from './build/memoryStore.js';
import { createMemory as newMemory } from './build/memory.js';
import { createMemoryStore as oldStore } from '../full-text-wrong-20261130/lib/memoryStore.js';
import { createMemory as oldMemory } from '../full-text-wrong-20261130/lib/memory.js';
import { localTime, records } from '../seed.mjs';
import { questionTurn } from './answer.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const prior = '../full-text-wrong-20261130/results';
const here = '../multi-term-20261130';
const selected = json(`${prior}/comparison.json`).rows;
const gold = json('./answers.json');
const annotated = new Map(json('../../longmemeval/sample.json').map(question => {
  const sessions = question.haystack_sessions.map((turns, i) => ({ turns, at: localTime(question.haystack_dates[i]) })).sort((a, b) => a.at - b.at);
  return ['lme-' + question.question_id, new Set(sessions.flatMap(({ turns }, s) =>
    turns.flatMap((turn, t) => turn.has_answer ? [`lme-${s + 1}-${t + 1}`] : [])))];
}));
const timeZone = 'Asia/Shanghai', worldId = 'lab';
const labRoot = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(labRoot, 'replay-data-'));
const evidence = (id, item) => {
  if (gold[id].evidence) return item.content.includes(gold[id].evidence);
  if (id === 'own-relative') return /表姐小芸|小芸.{0,14}表姐/.test(item.content);
  if (id === 'own-update') return /城西.{0,24}(离公司|走路十分钟)/.test(item.content);
  return item.kind === 'conversation' && annotated.get(id)?.has(decodeRef(item.ref).recordId);
};
const variants = [
  (db, diaryDir) => oldMemory({ store: oldStore(db, { timeZone }), sources: { diaryDir }, timeZone, visible: id => id.startsWith('lme-') }),
  (db, diaryDir) => newMemory({ store: newStore(db, { timeZone }), sources: { diaryDir }, timeZone, visible: id => id.startsWith('lme-') }),
];

const rows = [];
try {
  for (const { name } of selected) {
    const result = json(`${prior}/${name}/result.json`), id = result.case;
    if (gold[id].abstention) continue;
    const data = json(`${here}/cases/${id}.json`);
    const first = questionTurn(result).calls.find(call => call.name === 'memory_find' && !call.error && call.result);
    if (!first) continue;
    const args = typeof first.args === 'string' ? JSON.parse(first.args) : first.args;
    const work = join(root, name), diaryDir = join(work, 'diary');
    const archive = createArchiveStore({ root: work, worldId, timeZone, agentPreset: 'standard' });
    try { await archive.commitRecords(records(data)); } finally { archive.close(); }
    mkdirSync(diaryDir, { recursive: true });
    for (const [day, text] of Object.entries(data.diary ?? {})) writeFileSync(join(diaryDir, day + '.md'), text);
    const db = new DatabaseSync(join(work, 'worlds', worldId, 'archive.sqlite'), { readOnly: true });
    try {
      const pages = [];
      for (const variant of variants) pages.push(await variant(db, diaryDir).findText(args));
      rows.push({ name, args, before: pages[0].items.findIndex(item => evidence(id, item)) + 1,
        after: pages[1].items.findIndex(item => evidence(id, item)) + 1 });
    } finally { db.close(); }
  }
} finally {
  if (dirname(resolve(root)) === labRoot) rmSync(root, { recursive: true, force: true });
}

const db = new DatabaseSync(fileURLToPath(new URL(`${here}/bench/multi/worlds/lab/archive.sqlite`, import.meta.url)), { readOnly: true });
const diaryDir = fileURLToPath(new URL(`${here}/bench/multi/diary`, import.meta.url));
const bench = [];
try {
  const engines = variants.map(variant => variant(db, diaryDir));
  for (const query of ['林澄', '林澄 天文馆', '的 了']) {
    const timings = [[], []];
    let matches;
    for (let i = 0; i < 17; i++) {
      for (const arm of [i % 2, (i + 1) % 2]) {
        const page = await engines[arm].findText({ query });
        matches = page.items.length + page.remaining;
        if (i >= 2) timings[arm].push(page.search.elapsedMs);
      }
    }
    const [before, after] = timings.map(times => times.sort((a, b) => a - b)[7]);
    bench.push({ query, matches, before, after });
  }
} finally { db.close(); }

const summary = { rows, benchmark: bench };
writeFileSync(new URL('results/replay.json', import.meta.url), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
