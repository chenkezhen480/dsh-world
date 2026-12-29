import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { noteRefusal } from 'dsh-world-core/internal/life/diary';
import { blockShares, createNotes, NOTE_LINES } from 'dsh-world-core/internal/notes';
import { noteTools } from 'dsh-world-core/internal/memoryTools';

async function place(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-world-note-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'note.md');
}

test('note_add is described in English as a fleeting short-term reminder pointing durable facts to wiki pages', async t => {
  const notes = createNotes({ file: await place(t), timeZone: 'UTC', retire() {} });
  const { name, description } = noteTools(notes, () => true)[0]!;
  assert.equal(name, 'note_add');
  assert.doesNotMatch(description, /\p{Script=Han}/u);
  assert.match(description, /fleeting, short-term timestamped reminder[^\n]*200 characters[^\n]*supersedes[^\n]*wiki pages/i);
});

test('a block keeps 20 turns and gives her notes the rest; places her notes do not fill go to older turns', () => {
  assert.deepEqual(blockShares(100, 0), { notes: 0, turns: 100 }, 'no notes: the block reads as before');
  assert.deepEqual(blockShares(100, 50), { notes: 50, turns: 50 }, 'each note pushes out the oldest turn');
  assert.deepEqual(blockShares(100, 120), { notes: 80, turns: 20 });
  assert.deepEqual(blockShares(300, 80), { notes: 80, turns: 220 }, 'a larger block keeps more turns once her notes are all in');
  assert.deepEqual(blockShares(10, 5), { notes: 0, turns: 10 }, 'a block of fewer than 20 places is all turns');
});

test('a note is added at the end with the local time, on one line and without the list mark she typed; the file is made by the first note', async t => {
  const file = await place(t);
  const notes = createNotes({ file, timeZone: 'Asia/Shanghai', retire: () => assert.fail('nothing leaves yet'), now: () => new Date('2026-11-29T13:40:00Z') });
  assert.deepEqual(await notes.lines(), [], 'no file is no notes');
  assert.deepEqual(await notes.add({ notes: ['- 表姐小芸 12 月在杭州办婚礼，\n阿青要请两天假', '答应周末教他做番茄炖牛腩'] }), { count: 2, time: '2026-11-29 21:40' });
  assert.deepEqual(await notes.add({ notes: '他 11-09 搬到城西了' }), { count: 1, time: '2026-11-29 21:40' }, 'one note given as a string is still a note');
  assert.equal(await readFile(file, 'utf8'), '- 2026-11-29 21:40 表姐小芸 12 月在杭州办婚礼， 阿青要请两天假\n- 2026-11-29 21:40 答应周末教他做番茄炖牛腩\n- 2026-11-29 21:40 他 11-09 搬到城西了\n');
});

test('past 80 lines the oldest leave the file for the archive, in order, before the file is rewritten', async t => {
  const file = await place(t);
  await writeFile(file, Array.from({ length: NOTE_LINES - 1 }, (_, i) => `- 2026-11-01 21:00 第 ${i + 1} 条`).join('\n'), 'utf8');
  const retired: string[][] = [];
  const notes = createNotes({ file, timeZone: 'UTC', retire: lines => { retired.push([...lines]); }, now: () => new Date('2026-11-29T21:00:00Z') });
  await notes.add({ notes: ['新的一条', '又一条', '第三条'] });
  assert.deepEqual(retired, [['- 2026-11-01 21:00 第 1 条', '- 2026-11-01 21:00 第 2 条']]);
  const lines = await notes.lines();
  assert.equal(lines.length, NOTE_LINES);
  assert.equal(lines[0], '- 2026-11-01 21:00 第 3 条');
  assert.equal(lines.at(-1), '- 2026-11-29 21:00 第三条');
});

test('a note she cannot keep is refused whole, saying which one, and the file stays as it was', async t => {
  const file = await place(t);
  await writeFile(file, '- 2026-11-01 21:00 旧的\n', 'utf8');
  const notes = createNotes({ file, timeZone: 'UTC', retire: () => {} });
  await assert.rejects(notes.add({ notes: ['好', '长'.repeat(201)] }), /第 2 条超过 200 字.*拆成几条再记；这次一条都没记/);
  await assert.rejects(notes.add({ notes: ['好', '  '] }), /第 2 条是空的/);
  await assert.rejects(notes.add({ notes: [] }), /notes 写要记的条目/);
  await assert.rejects(notes.add({ notes: Array.from({ length: 21 }, () => '多') }), /1 到 20 条/);
  assert.equal(await readFile(file, 'utf8'), '- 2026-11-01 21:00 旧的\n');
});

test('a file that cannot be read is never written over, and a failure to keep the leaving lines leaves the file whole', async t => {
  const file = await place(t);
  await writeFile(file, Buffer.from([0x2d, 0x20, 0xff, 0xfe, 0x0a]));
  const broken = createNotes({ file, timeZone: 'UTC', retire: () => {} });
  await assert.rejects(broken.lines(), /不是有效的 UTF-8 文本/);
  await assert.rejects(broken.add({ notes: ['新的'] }), /不是有效的 UTF-8 文本/);
  assert.deepEqual([...await readFile(file)], [0x2d, 0x20, 0xff, 0xfe, 0x0a]);

  const full = await place(t);
  const before = Array.from({ length: NOTE_LINES }, (_, i) => `- 2026-11-01 21:00 第 ${i + 1} 条`).join('\n') + '\n';
  await writeFile(full, before, 'utf8');
  const notes = createNotes({ file: full, timeZone: 'UTC', retire: () => { throw new Error('archive write failed'); } });
  await assert.rejects(notes.add({ notes: ['挤出一条'] }), /archive write failed/);
  assert.equal(await readFile(full, 'utf8'), before);
  assert.equal((await notes.add({ notes: [] }).catch(error => error)).message.includes('notes 写要记的条目'), true, 'one failed write does not stop the next');
});

test('her file tools never change note.md, from any session; reading it and writing her other files are not judged', () => {
  const cwd = resolve('world', 'room'), file = join(cwd, 'note.md');
  const write = (path: string) => ({ file_path: path, content: '…' });
  assert.match(noteRefusal('write', write(file), file, cwd)!, /笔记只用 note_add 往后加.*事情变了就记一条新的，写明以新的为准/);
  assert.match(noteRefusal('edit', write('note.md'), file, cwd)!, /笔记只用 note_add/, 'a relative path resolves against the session\'s folder');
  assert.equal(noteRefusal('read', write(file), file, cwd), undefined);
  assert.equal(noteRefusal('write', write(join(cwd, 'notes.md')), file, cwd), undefined);
});

test('two note owners on the same file serialize both successful writes', async t => {
  const file = await place(t);
  const deps = { file, timeZone: 'UTC', retire: () => {}, now: () => new Date('2026-11-29T10:00:00Z') };
  const notes = createNotes(deps), other = createNotes(deps);
  await Promise.all([notes.add({ notes: ['家里记的', '家里第二条'] }), other.add({ notes: '微信里记的' })]);
  assert.deepEqual(await notes.lines(), ['- 2026-11-29 10:00 家里记的', '- 2026-11-29 10:00 家里第二条', '- 2026-11-29 10:00 微信里记的']);
});
