import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { createMemory, MemoryError } from 'dsh-world-core/internal/memory';
import { bestMatch, queryTerms, sections } from 'dsh-world-core/internal/memoryMatch';
import { record } from './fixtures.ts';

const code = (expected: string) => (error: unknown) => error instanceof MemoryError && error.code === expected;

test('a query is its words: split on any white space, full-width too, each once; commas stay inside a word', () => {
  assert.deepEqual(queryTerms('老周'), ['老周']);
  assert.deepEqual(queryTerms('老周 上铺　朋友圈\t点赞\n老周'), ['老周', '上铺', '朋友圈', '点赞']);
  assert.deepEqual(queryTerms('  老周  '), ['老周']);
  assert.deepEqual(queryTerms('番茄、牛腩'), ['番茄、牛腩'], 'a comma is part of a sentence she copied');
  assert.throws(() => queryTerms('一 二 三 四 五 六'), (error: unknown) => code('invalidQuery')(error) && /query 最多 5 个词，用空格隔开/.test((error as Error).message));
  assert.throws(() => queryTerms(' 　\t'), (error: unknown) => code('invalidQuery')(error) && /query 里没有可找的词/.test((error as Error).message));
});

test('a page is cut at its headings, each heading in its section; a page name counts in every section', () => {
  const text = '开头的话\n# 早上\n喝了咖啡\n## 晚上\n写日记\n####### 不是标题\n';
  assert.deepEqual(sections(text).map(unit => unit.text), ['开头的话\n', '# 早上\n喝了咖啡\n', '## 晚上\n写日记\n####### 不是标题\n']);
  assert.deepEqual(sections(text).map(unit => unit.offset), [0, 5, 15]);
  assert.deepEqual(sections('没有标题的一页').map(unit => unit.text), ['没有标题的一页']);
  assert.deepEqual(sections('# 一\n二', '老周').map(unit => unit.title), ['老周']);
  assert.deepEqual(sections('#没有空格不算标题\n正文').length, 1);
});

test('the best place has the most words; the excerpt centers on the first of them in its text', () => {
  const text = '# 早上\n有点怀疑\n# 晚上\n写日记\n# 夜里\n怀疑写日记有没有用';
  const match = bestMatch(sections(text), ['怀疑', '日记']);
  assert.deepEqual(match, { hits: 2, missing: [], at: text.indexOf('怀疑写日记') });
  assert.deepEqual(bestMatch(sections('# 早上\n有点怀疑\n# 晚上\n写日记'), ['怀疑', '日记']), { hits: 1, missing: ['日记'], at: '# 早上\n有点'.length }, 'words in two sections count one each');
  assert.deepEqual(bestMatch(sections('一\n# 二\n老周'), ['老周']), { hits: 1, missing: [], at: '一\n# 二\n'.length }, 'one word centers where it first appears');
  assert.deepEqual(bestMatch(sections('# 一\n上铺\n# 二\n别的', '老周'), ['老周', '上铺']), { hits: 2, missing: [], at: '# 一\n'.length }, 'the page name and a section are one place');
  assert.deepEqual(bestMatch(sections('# 一\n别的', '老周'), ['老周']).at, 0, 'a word only in the name centers at the section start');
  assert.deepEqual(bestMatch(sections('什么都没有'), ['老周', '上铺']), { hits: 0, missing: ['老周', '上铺'], at: 0 });
});

async function setup(t: test.TestContext, visible: (id: string) => boolean = () => true) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-match-'));
  const paths = { diaryDir: join(root, '日记'), wikiDir: join(root, '认识') };
  await mkdir(paths.diaryDir, { recursive: true }); await mkdir(paths.wikiDir, { recursive: true });
  const store = createArchiveStore({ root, worldId: 'fish', timeZone: 'Asia/Seoul', agentPreset: 'companion' });
  const memory = createMemory({ store: store.memory, timeZone: 'Asia/Seoul', sources: paths, visible });
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  return { paths, store, memory };
}

test('in her diary, words in one section come before words split across sections and before one word; a tie goes by order', async t => {
  const s = await setup(t);
  await writeFile(join(s.paths.diaryDir, '2026-11-01.md'), '# 早上\n有点怀疑\n# 晚上\n写日记');
  await writeFile(join(s.paths.diaryDir, '2026-11-02.md'), '# 晚上\n怀疑写日记有没有用');
  await writeFile(join(s.paths.diaryDir, '2026-11-03.md'), '今天又写了日记');
  await writeFile(join(s.paths.diaryDir, '2026-10-30.md'), '# 夜里\n日记里写着怀疑');
  const page = await s.memory.find({ query: '怀疑 日记', kinds: ['diary'] });
  assert.deepEqual(page.items.map(item => item.sourceId), ['diary:2026-11-02.md', 'diary:2026-10-30.md', 'diary:2026-11-03.md', 'diary:2026-11-01.md']);
  assert.deepEqual(page.items.map(item => item.missing), [undefined, undefined, ['怀疑'], ['日记']], 'what a partial match lacks is said; a whole one says nothing');
  assert.match(page.items[0]!.excerpt, /^# 晚上\n怀疑写日记/);
  const oldest = await s.memory.find({ query: '怀疑 日记', kinds: ['diary'], order: 'oldest' });
  assert.deepEqual(oldest.items.map(item => item.sourceId).slice(0, 2), ['diary:2026-10-30.md', 'diary:2026-11-02.md'], 'a tie goes by order');
});

test('a wiki page\'s name and one of its sections are one place', async t => {
  const s = await setup(t);
  await writeFile(join(s.paths.wikiDir, '老周.md'), '# 是谁\n阿青的大学室友，以前睡上铺\n# 朋友圈\n第一个点赞');
  await writeFile(join(s.paths.wikiDir, '小芸.md'), '表姐，也提过老周');
  const page = await s.memory.find({ query: '老周 上铺', kinds: ['wiki'] });
  assert.deepEqual(page.items.map(item => [item.title, item.missing]), [['老周', undefined], ['小芸', ['上铺']]]);
  assert.match(page.items[0]!.excerpt, /^# 是谁\n阿青的大学室友，以前睡上铺/);
});

test('in chat, a line with both words comes first; the archive ranks the way the words count, and pages join across tiers', async t => {
  const s = await setup(t);
  const lines = [
    ['c1', '老周今天来了', '2026-11-05T12:00:00.000Z'], ['c2', '吃了火锅', '2026-11-06T12:00:00.000Z'], ['c3', '和老周吃火锅', '2026-11-01T12:00:00.000Z'],
    ['c4', '老周说想你', '2026-11-07T12:00:00.000Z'], ['c5', '火锅太辣了', '2026-11-08T12:00:00.000Z'], ['c6', '老周 火锅 又一次', '2026-10-01T12:00:00.000Z'],
  ] as const;
  await s.store.commitRecords(lines.map(([id, content, occurredAt]) => record(id, { content, occurredAt })));
  const all = await s.memory.find({ query: '老周 火锅', limit: 20 });
  assert.deepEqual(all.items.map(item => item.excerpt), ['和老周吃火锅', '老周 火锅 又一次', '火锅太辣了', '老周说想你', '吃了火锅', '老周今天来了']);
  assert.deepEqual(all.items.map(item => item.missing?.length ?? 0), [0, 0, 1, 1, 1, 1]);
  const pages: string[] = [];
  let cursor: string | undefined;
  do { const page = await s.memory.find({ query: '老周 火锅', limit: 2, ...(cursor ? { cursor } : {}) }); pages.push(...page.items.map(item => item.excerpt)); cursor = page.nextCursor; } while (cursor);
  assert.deepEqual(pages, all.items.map(item => item.excerpt), 'page by page, nothing repeated or skipped across the tiers');
  const first = await s.memory.find({ query: '老周 火锅', limit: 2 });
  assert.deepEqual(first.items.map(item => item.excerpt), ['和老周吃火锅', '老周 火锅 又一次'], 'the archive\'s limit keeps the lines with more of the words, though newer lines have fewer');
});

test('one word reads as it always did: no missing, newest first, the excerpt where it first appears', async t => {
  const s = await setup(t);
  await s.store.commitRecords([record('d1', { content: '老周', occurredAt: '2026-11-01T12:00:00.000Z' }), record('d2', { content: '前面的字 老周 后面', occurredAt: '2026-11-02T12:00:00.000Z' })]);
  const page = await s.memory.find({ query: '老周' });
  assert.deepEqual(page.items.map(item => item.excerpt), ['前面的字 老周 后面', '老周']);
  assert.ok(page.items.every(item => !('missing' in item)));
});

test('what did not change: the turn under way is left out, a turn reads in the order it was said, sessions out of scope stay out', async t => {
  const s = await setup(t, id => id !== 'secret');
  await s.store.commitRecords([
    record('e1', { content: '老周说', turnId: 't:1', sourceSeq: 1, occurredAt: '2026-11-01T12:01:00.000Z' }),
    record('e2', { content: '火锅好吃', turnId: 't:1', sourceSeq: 2, occurredAt: '2026-11-01T12:02:00.000Z' }),
    record('e3', { content: '老周和火锅', turnId: 't:1', sourceSeq: 3, occurredAt: '2026-11-01T12:03:00.000Z' }),
    record('e4', { content: '老周 火锅 现在说的', turnId: 'now:1', sourceSeq: 4 }), record('e5', { content: '老周 火锅 秘密', sourceSessionId: 'secret', turnId: 'secret:1' }),
  ]);
  const turn = await s.memory.find({ query: '老周 火锅', turnId: 't:1', order: 'oldest' });
  assert.deepEqual(turn.items.map(item => item.excerpt), ['老周说', '火锅好吃', '老周和火锅'], 'a turn is read in the order it was said, not by score');
  const page = await s.memory.find({ query: '老周 火锅' }, 'now:1');
  assert.deepEqual(page.items.map(item => item.excerpt), ['老周和火锅', '火锅好吃', '老周说']);
  const scoped = await s.memory.findText({ query: '老周 火锅' }, 'now:1');
  assert.deepEqual([scoped.items.length, scoped.remaining], [3, 0], 'neither the active turn nor the hidden session contributes to the count');
  await assert.rejects(s.memory.find({ query: '一 二 三 四 五 六' }), code('invalidQuery'));
  await assert.rejects(s.memory.find({ query: '　 ' }), code('invalidQuery'));
});

test('written hits expose only relevant lines from the best section, while a browse lists file refs', async t => {
  const s = await setup(t);
  await writeFile(join(s.paths.diaryDir, '2026-11-01.md'), '# 早上\r\n火锅\r\n# 晚上\r\n老周来了\r\n无关的一行\r\n和他吃火锅\r\n');
  await writeFile(join(s.paths.wikiDir, '老周.md'), `# 认识\n${'甲'.repeat(6000)}火锅${'乙'.repeat(6000)}`);
  const page = await s.memory.findText({ query: '老周 火锅' });
  const diary = page.items.find(item => item.kind === 'diary')!;
  assert.equal(diary.content, undefined);
  assert.equal(diary.path, join(s.paths.diaryDir, '2026-11-01.md'));
  assert.deepEqual(diary.matches, [{ line: 4, text: '老周来了' }, { line: 6, text: '和他吃火锅' }]);
  const wiki = page.items.find(item => item.kind === 'wiki')!;
  assert.equal(wiki.title, '老周'); assert.equal(wiki.missing, undefined);
  assert.equal(wiki.matches?.[0]?.line, 2);
  assert.match(wiki.matches?.[0]?.text ?? '', /火锅/);
  assert.ok((wiki.matches?.[0]?.text.length ?? Infinity) < 500);
  const browse = await s.memory.findText({ kinds: ['diary', 'wiki'] });
  assert.ok(browse.items.every(item => item.ref && item.title && item.content === undefined && item.matches === undefined));
  assert.match((await s.memory.read({ ref: diary.ref })).content, /无关的一行/);
});

test('archive-local days do not change paging order after a time zone change', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-ranking-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { root, worldId: 'fish', agentPreset: 'companion' };
  const put = (n: number, occurredAt: string) => record(`mixed${n}`, { content: `老周 火锅 ${n}`, occurredAt });
  const previous = createArchiveStore({ ...options, timeZone: 'Asia/Taipei' });
  try { await previous.commitRecords([put(1, '2026-11-02T01:00:00.000Z'), put(2, '2026-11-02T02:00:00.000Z')]); }
  finally { previous.close(); }
  const store = createArchiveStore({ ...options, timeZone: 'America/Los_Angeles' });
  try {
    await store.commitRecords([put(3, '2026-11-01T20:00:00.000-07:00'), put(4, '2026-11-01T21:00:00.000-07:00')]);
    const memory = createMemory({ store: store.memory, timeZone: 'America/Los_Angeles', sources: {}, visible: () => true });
    const page = await memory.findText({ query: '老周 火锅' });
    assert.deepEqual(page.items.map(item => item.content), ['老周 火锅 4', '老周 火锅 3', '老周 火锅 2', '老周 火锅 1']);
    assert.equal(page.remaining, 0); assert.equal(page.nextCursor, undefined);
    assert.equal(memory.hasConversations(Date.parse('2026-11-02T03:00:00Z'), Date.parse('2026-11-02T03:30:00Z')), true);
    assert.equal(memory.hasConversations(Date.parse('2026-11-02T03:00:00Z'), Date.parse('2026-11-02T04:00:00Z')), true);
    assert.equal(memory.hasConversations(Date.parse('2026-11-02T04:00:01Z'), Date.parse('2026-11-02T05:00:00Z')), false);
  } finally { store.close(); }
});

test('oversized chat keeps a bounded beginning and a real continuation in memory_read', async t => {
  const s = await setup(t);
  const content = `潮汐${'甲'.repeat(20_000)}盐度异常`;
  await s.store.commitRecords([record('huge', { content })]);
  const hit = (await s.memory.findText({ query: '潮汐 盐度异常' })).items[0]!;
  assert.ok(hit.nextOffset && hit.nextOffset < 10_000);
  assert.equal(hit.totalChars, content.length);
  assert.equal(hit.content, content.slice(0, hit.nextOffset));
  assert.match(hit.excerpt ?? '', /盐度异常/);
  assert.equal((await s.memory.read({ ref: hit.ref, offset: hit.nextOffset, limit: 10 })).content, content.slice(hit.nextOffset, hit.nextOffset + 10));
});
