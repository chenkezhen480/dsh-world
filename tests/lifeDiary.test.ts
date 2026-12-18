import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDiaryReader, selfWriteRefusal, wikiRefusal } from 'dsh-world-core/internal/life/diary';
import { DEFAULT_WIKI_CATALOG_MAX_CHARS } from 'dsh-world-core/internal/wiki';

async function diaryDir(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-diary-')); t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, '鲸鲸的日记'); await mkdir(dir);
  await writeFile(join(dir, '2026-10-22.md'), '# 2026-10-22\n\n今天有人给我起了名字。\n被看见了。');
  await writeFile(join(dir, '2026-10-23.md'), '# 2026-10-23\n\n他去上班了。');
  await writeFile(join(dir, 'notes.txt'), 'not a diary');
  await writeFile(join(root, 'secret.md'), 'outside');
  return dir;
}
test('the reader lists dates newest first, reads one day', async t => {
  const diary = createDiaryReader(await diaryDir(t));
  assert.deepEqual(diary.datePage(), { dates: ['2026-10-23', '2026-10-22'], nextCursor: null });
  assert.match(diary.read('2026-10-22')!, /起了名字/);
  assert.equal(diary.read('../secret'), undefined);
});
test('a missing diary directory reads as empty', () => {
  assert.deepEqual(createDiaryReader(join(tmpdir(), 'no-such-diary-dsh')).datePage(), { dates: [], nextCursor: null });
});
test('the reader returns a file whole, including CRLF and a BOM, and skips non-date names', async t => {
  const dir = await diaryDir(t);
  const raw = '\uFEFF海风\r\n第二行\r\n';
  await writeFile(join(dir, '2026-10-20.md'), raw);
  await mkdir(join(dir, '2026-10-24.md'));
  assert.equal(createDiaryReader(dir).read('2026-10-20'), raw);
  assert.equal(createDiaryReader(dir).read('2026-01-01'), undefined);
});
test('self writes and edits count the whole file and accept existing Markdown headings', async t => {
  const dir = await diaryDir(t);
  const file = join(dir, '我是谁.md');
  const self = '# 我\r\n\r\n## 性子\r\n' + '鲸'.repeat(801) + '\r\n\r\n## 和伙伴的关系\r\n相处';
  const write = (content: string, limit = 5000) => selfWriteRefusal('write', { file_path: '我是谁.md', content }, file, dir, limit);
  assert.equal(write(self), undefined);
  assert.equal(write('🐋\r\n', 2), undefined);
  assert.match(write('🐋\r\n ', 2)!, /2 字/);
  await writeFile(file, self);
  const edit = (newString: string) => selfWriteRefusal('edit', { file_path: file, old_string: '相处', new_string: newString }, file, dir, 5000);
  assert.equal(edit('常联系'), undefined);
  assert.match(edit('鲸'.repeat(5000))!, /5000 字/);
});

test('an existing 「我」 above the limit can be kept or shortened, and only growth is refused (#110)', async t => {
  const dir = await diaryDir(t);
  const file = join(dir, '我是谁.md');
  const body = '鲸'.repeat(5000);
  await writeFile(file, `# 我\n\n## 性子\n${body}`);
  const edit = (newString: string) => selfWriteRefusal('edit', { file_path: file, old_string: body, new_string: newString }, file, dir, 5000);
  assert.equal(edit(body), undefined, '维持原长度可以');
  assert.equal(edit('鲸'.repeat(4000)), undefined, '缩短可以，而且允许分几次改到合规');
  assert.match(edit(`${body}鲸`)!, /维持原长度或缩短/, '只有让它更长时才拒绝');
});

test('the wiki catalog accepts groups and notes within the total character limit', async t => {
  const dir = join(await diaryDir(t), '认识');
  await mkdir(dir);
  const file = join(dir, '目录.md');
  const write = (content: string, maxChars?: number) => wikiRefusal('write', { file_path: file, content }, dir, dir, true, maxChars);
  assert.equal(write('# 目录\n## 手艺\n- [[厨房]]：做过的菜\n补充备注\n[[厨房]]：练习'), undefined);
  assert.equal(write('🐋'.repeat(DEFAULT_WIKI_CATALOG_MAX_CHARS)), undefined);
  assert.ok(write('字'.repeat(DEFAULT_WIKI_CATALOG_MAX_CHARS + 1))?.includes(`${DEFAULT_WIKI_CATALOG_MAX_CHARS} 字`));
  assert.equal(write('🐋甲', 2), undefined);
  assert.match(write('🐋甲乙', 2)!, /最多写 2 字/);
  assert.equal(wikiRefusal('write', { file_path: '小林.md', content: '字'.repeat(DEFAULT_WIKI_CATALOG_MAX_CHARS + 1) }, dir, dir, true), undefined);
  assert.match(wikiRefusal('write', { file_path: '小林.md', content: '' }, dir, dir, false)!, /只在家里/);
});

test('an existing wiki catalog above the limit can be edited without making it longer', async t => {
  const dir = await diaryDir(t);
  const file = join(dir, '目录.md');
  await writeFile(file, '## 手艺\n旧备注\n' + '字'.repeat(DEFAULT_WIKI_CATALOG_MAX_CHARS));
  const edit = (newString: string) => wikiRefusal('edit', { file_path: file, old_string: '旧备注', new_string: newString }, dir, dir, true);
  assert.equal(edit('新备注'), undefined);
  assert.equal(edit('备注'), undefined);
  assert.match(edit('更多备注')!, /字/);
});
