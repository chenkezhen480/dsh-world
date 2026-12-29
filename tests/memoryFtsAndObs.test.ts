import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createMemory } from 'dsh-world-core/internal/memory';
import { ftsMatchExpression, ftsTermQuery, tokenizeForFts } from 'dsh-world-core/internal/memoryFts';
import {
  createWikiObservations,
  isIsoCalendarDate,
  readObservationsFile,
  uncoveredObservations,
  validateObservation,
  wikiObservationTools,
} from 'dsh-world-core/internal/wikiObservations';
import { queryTerms, wikiMatchingLines } from 'dsh-world-core/internal/memoryMatch';
import { record } from './fixtures.ts';

async function setupArchive(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-fts-'));
  const store = createArchiveStore({ root, worldId: 'w', timeZone: 'Asia/Shanghai', agentPreset: 'companion' });
  const memory = createMemory({ store: store.memory, timeZone: 'Asia/Shanghai', sources: {}, visible: () => true });
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  return { root, store, memory };
}

test('memoryFts tokenizes CJK bigrams and keeps ASCII words for Porter stemming', () => {
  assert.equal(tokenizeForFts('表姐小芸住在杭州'), '表姐 姐小 小芸 芸住 住在 在杭 杭州');
  assert.equal(tokenizeForFts('Max的狗 loves running!'), 'Max 的狗 loves running');
  assert.equal(ftsTermQuery('杭州'), '"杭州"');
  assert.equal(ftsTermQuery('天文馆'), '"天文 文馆"');
  assert.equal(ftsTermQuery('tech-for-good'), '"tech for good"');
  assert.equal(ftsTermQuery('猫'), undefined, 'single-char CJK falls back to exact literal scan');
  assert.equal(ftsTermQuery('...'), undefined, 'punctuation-only falls back to exact literal scan');
  assert.equal(ftsMatchExpression(['run', '猫']), undefined);
});

test('FTS5/BM25 finds stemmed English words, exact CJK substrings, and keeps scope & updates accurate', async t => {
  const s = await setupArchive(t);
  await s.store.commitRecords([
    record('r1', { content: 'She studies astronomy and visited Rome last spring.', occurredAt: '2026-05-01T10:00:00.000Z' }),
    record('r2', { content: '表姐小芸住在杭州，养了一只叫 Max 的狗。', occurredAt: '2026-05-02T10:00:00.000Z' }),
    record('r3', { content: '我们去天文馆看了望远镜。', occurredAt: '2026-05-03T10:00:00.000Z' }),
    record('r4', { content: '天文爱好者的场馆很大。', occurredAt: '2026-05-04T10:00:00.000Z' }),
  ]);

  const stemmed = await s.memory.findText({ query: 'study visit' });
  assert.equal(stemmed.search.method, 'fts');
  assert.deepEqual(stemmed.items.map(i => i.content), ['She studies astronomy and visited Rome last spring.']);
  assert.equal(stemmed.items[0]!.missing, undefined, 'Porter-stemmed hits count as matched in memory.ts');

  const cjk2 = await s.memory.findText({ query: '杭州' });
  assert.equal(cjk2.search.method, 'fts');
  assert.equal(cjk2.items.length, 1);

  const cjk3 = await s.memory.findText({ query: '天文馆' });
  assert.equal(cjk3.search.method, 'fts');
  assert.deepEqual(cjk3.items.map(i => i.content), ['我们去天文馆看了望远镜。'], 'adjacent bigram phrase prevents gap false positives');

  const singleChar = await s.memory.findText({ query: '狗' });
  assert.equal(singleChar.search.method, 'scan');
  assert.equal(singleChar.items.length, 1);

  await s.store.updateRecord('r1', () => ({ content: 'She moved to Kyoto in autumn.' }));
  assert.equal((await s.memory.findText({ query: 'Rome' })).items.length, 0);
  assert.equal((await s.memory.findText({ query: 'kyoto' })).items.length, 1);
  assert.equal(s.store.memory.find({ order: 'newest', limit: 5, query: 'kyoto', terms: queryTerms('kyoto') }, ['a'], s.store.memory.snapshot().head, 5).length, 1);
});

test('memory.find caps remaining count on large match sets while preserving exact counts below cap', async t => {
  const s = await setupArchive(t);
  await s.store.commitRecords(Array.from({ length: 240 }, (_, i) =>
    record(`m${i}`, { content: `林澄今天聊了第 ${i} 次`, occurredAt: new Date(Date.UTC(2026, 4, 1, 0, i)).toISOString() })));

  const capped = await s.memory.findText({ query: '林澄' });
  assert.equal(capped.search.method, 'fts');
  assert.equal(capped.items.length, 8);
  assert.equal(capped.remainingCapped, true);
  assert.ok(capped.nextCursor);
  assert.equal(s.store.memory.count({ order: 'newest', limit: 20, query: '林澄', terms: ['林澄'] }, ['a'], s.store.memory.snapshot().head), 240, 'direct store.count stays exact when maxCount is omitted');

  const exact = await s.memory.findText({ query: '100' });
  assert.equal(exact.items.length, 1);
  assert.equal(exact.remainingCapped, undefined);
});

test('wikiObservations enforces anchored YYYY-MM-DD dates, deduplicates, and exposes home-only tools', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-obs-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.equal(isIsoCalendarDate('2026-05-21'), true);
  assert.equal(isIsoCalendarDate('2026-02-31'), false);
  assert.equal(isIsoCalendarDate('yesterday'), false);
  assert.throws(() => validateObservation({ date: 'last summer', subject: 'Joanna', claim: 'Visited Indiana' }), /YYYY-MM-DD/);

  const obs = createWikiObservations({ wikiDir: root, now: () => new Date('2026-12-29T05:00:00.000Z') });
  const batch = await obs.addBatch([
    { date: '2021-07-15', rawDate: 'last summer', subject: 'Joanna', kind: 'event', claim: 'Hiked near Fort Wayne, Indiana.', aliases: ['Fort Wayne', 'Indiana'] },
    { date: '2021-07-15', subject: 'Joanna', kind: 'event', claim: 'Hiked near Fort Wayne, Indiana.' },
    { date: 'yesterday', subject: 'Joanna', kind: 'event', claim: 'Bad relative date.' },
  ], { source: 'dream' });

  assert.equal(batch.added.length, 1);
  assert.equal(batch.duplicates, 1);
  assert.equal(batch.rejected.length, 1);
  assert.match(obs.reviewDigest()!, /2021-07-15 \[Joanna\] \(event\) Hiked near Fort Wayne, Indiana\./);

  const obsTools = wikiObservationTools(obs, { inside: () => true, sessionId: 'group-1' });
  assert.deepEqual(obsTools.map(tool => tool.name), ['wiki_obs_add', 'wiki_obs_done']);

  const addedText = await obsTools[0]!.execute({
    items: [{ date: '2026-05-29', subject: '[伙伴]', kind: 'update', claim: '积分接近 300', previousValue: '2026-05-21: 200' }],
  }, {} as never);
  assert.match(String(addedText), /已记录原子观测 1 条/);
  assert.equal(obs.pending().length, 2);

  const doneText = await obsTools[1]!.execute({ ids: [batch.added[0]!.id], summary: 'merged Joanna' }, {} as never);
  assert.match(String(doneText), /已标记合并观测 1 条，剩余待合并 1 条/);
  assert.equal(obs.pending().length, 1);
});

test('uncovered observations stay searchable via memory_find and readable via memory_read, and coverage ignores shared refs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-obs-search-'));
  const wikiDir = join(root, 'room', '认识');
  await mkdir(wikiDir, { recursive: true });
  const store = createArchiveStore({ root, worldId: 'w', timeZone: 'Asia/Shanghai', agentPreset: 'companion' });
  const memory = createMemory({ store: store.memory, timeZone: 'Asia/Shanghai', sources: { wikiDir }, visible: () => true });
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });

  await store.commitRecords([
    record('g1', { content: 'I play CS:GO, Fortnite, and Overwatch.', occurredAt: '2022-10-30T10:00:00Z' }),
  ]);
  const [chatHit] = (await memory.find({ query: 'CS:GO' })).items;
  const sharedRef = chatHit!.ref;

  // Simulate Dreaming JSONL lines without `type` / `id` alongside a covered CS:GO observation sharing the exact same ref.
  await writeFile(join(wikiDir, 'John.md'), `# John\n- 2022-10-30: [John] plays CS:GO [mem:${sharedRef}]\n`);
  await writeFile(join(wikiDir, '目录.md'), '- [[John]]｜games\n');
  await writeFile(join(wikiDir, '_observations.jsonl'), [
    JSON.stringify({ date: '2022-10-30', subject: 'John', kind: 'fact', claim: 'John plays CS:GO.', aliases: ['CS:GO'], ref: sharedRef, source: 'dream' }),
    JSON.stringify({ date: '2022-10-30', subject: 'John', kind: 'event', claim: 'John held a tournament playing Fortnite and Overwatch.', aliases: ['Fortnite', 'Overwatch'], ref: sharedRef, source: 'dream' }),
    JSON.stringify({ date: '2023-09-12', subject: 'Jolene', kind: 'event', claim: 'Jolene visited a meditation retreat in Phuket.', rawDate: 'last weekend', aliases: ['Phuket'], source: 'dream' }),
  ].join('\n') + '\n');

  const allObs = readObservationsFile(wikiDir);
  assert.equal(allObs.length, 3);
  const uncovered = uncoveredObservations(allObs, [{ title: 'John', content: `- 2022-10-30: [John] plays CS:GO [mem:${sharedRef}]` }]);
  assert.deepEqual(uncovered.map(o => o.subject), ['John', 'Jolene']);
  assert.match(uncovered[0]!.claim, /Fortnite/, 'shared [mem:ref] must not hide dropped Fortnite/Overwatch observations');

  // Covered CS:GO obs does not duplicate John.md, while uncovered Fortnite obs IS found and readable.
  const csgo = await memory.findText({ query: 'CS:GO', kinds: ['wiki'] });
  assert.deepEqual(csgo.items.map(i => i.title), ['John']);

  const fortnite = await memory.findText({ query: 'Fortnite', kinds: ['wiki'] });
  assert.equal(fortnite.items.length, 1);
  assert.equal(fortnite.items[0]!.title, '观测：John');
  assert.match(fortnite.items[0]!.matches![0]!.text, new RegExp(`Fortnite and Overwatch.*\\[mem:${sharedRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`));

  const readObs = await memory.read({ ref: fortnite.items[0]!.ref });
  assert.match(readObs.content, /Fortnite and Overwatch/);
  assert.match(readObs.content, /关键词：Fortnite、Overwatch/);

  // Lint flags dream-written observations missing from `.md` pages.
  const lintText = await memory.wiki.lint();
  assert.match(lintText!, /2 条原子观测尚未写进认识页/);

  // Linked lookup resolves from the original chat ref to the citing observation.
  const linked = await memory.find({ linkedTo: sharedRef, kinds: ['wiki'] });
  assert.ok(linked.items.some(i => i.title === '观测：John'));

  // wikiMatchingLines now returns up to 10 matching lines by default.
  const manyLines = Array.from({ length: 12 }, (_, i) => `- item ${i + 1} hobby`).join('\n');
  assert.equal(wikiMatchingLines(manyLines, ['hobby']).length, 10);
});

test('multi-term FTS5 pagination stays deterministic across pages, promotes cross-line turns, and falls back on symbol queries', async t => {
  const s = await setupArchive(t);
  // Regression: semantic symbols (`+`, `#`, `:`, `$`) must fall back to literal scan instead of stripping to bare `C` or `CS GO`.
  for (const sym of ['C++', 'C#', 'CS:GO', '$100']) {
    assert.equal(ftsTermQuery(sym), undefined, `${sym} should fall back to literal scan`);
  }
  await s.store.commitRecords([
    record('plain-c', { content: 'Vitamin C is good for colds.', occurredAt: '2026-05-01T01:00:00Z' }),
    record('cpp', { content: 'He writes C++ engines for fun.', occurredAt: '2026-05-01T02:00:00Z' }),
    record('cs-space', { content: 'CS GO tournament later', occurredAt: '2026-05-01T03:00:00Z' }),
    record('cs-colon', { content: 'CS:GO tournament later', occurredAt: '2026-05-01T04:00:00Z' }),
  ]);
  assert.deepEqual((await s.memory.findText({ query: 'C++' })).items.map(i => i.content), ['He writes C++ engines for fun.']);
  assert.deepEqual((await s.memory.findText({ query: 'CS:GO' })).items.map(i => i.content), ['CS:GO tournament later']);

  // Regression: multi-term FTS pagination must never duplicate/skip rows when BM25 differs from recency,
  // and must rank an older cross-line turn matching both terms ahead of short newer single-term hits.
  const rows = [
    record('cross-a', { turnId: 'cross:1', sourceSeq: 1, content: 'alpha ' + 'filler '.repeat(40), occurredAt: '2026-05-02T01:00:00Z' }),
    record('cross-b', { turnId: 'cross:1', sourceSeq: 2, content: 'beta ' + 'filler '.repeat(40), occurredAt: '2026-05-02T01:01:00Z' }),
    ...Array.from({ length: 18 }, (_, i) => record(`single-${i}`, {
      turnId: `single:${i}`,
      sourceSeq: 1,
      // Older single-term lines are very short (high BM25); newer ones are long (low BM25).
      content: i < 9 ? 'alpha' : `alpha ${'longword '.repeat(25)}${i}`,
      occurredAt: new Date(Date.UTC(2026, 4, 3, 0, i)).toISOString(),
    })),
  ];
  await s.store.commitRecords(rows);

  const seenRefs: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await s.memory.findText({ query: 'alpha beta', ...(cursor ? { cursor } : {}) });
    assert.equal(page.search.method, 'fts');
    seenRefs.push(...page.items.map(i => i.ref));
    cursor = page.nextCursor;
  } while (cursor);

  assert.equal(seenRefs.length, 20, 'all 20 matching rows must be returned across pages');
  assert.equal(new Set(seenRefs).size, 20, 'no row may repeat across pages');
  const firstPage = await s.memory.findText({ query: 'alpha beta' });
  assert.deepEqual(firstPage.items.slice(0, 2).map(i => i.turnId), ['cross:1', 'cross:1'], 'cross-line full-turn match ranks first');
  assert.equal(firstPage.items[0]!.matchedInTurn, true);
});
