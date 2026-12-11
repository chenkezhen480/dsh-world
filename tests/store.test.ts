import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile, mkdir, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createArchiveStore } from '../src/store.ts';
import { Faults } from '../src/faults.ts';
import { record } from './fixtures.ts';

async function setup(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-'));
  const stores: ReturnType<typeof createArchiveStore>[] = [];
  const open = (faults?: Faults) => { const store = createArchiveStore({ root, worldId: 'fish', timeZone: 'Asia/Seoul', agentPreset: 'companion' }, faults); stores.push(store); return store; };
  t.after(async () => { for (const s of stores) s.close(); await rm(root, { recursive: true, force: true }); });
  return { root, open, path: (date: string) => join(root, 'worlds/fish/conversations', `${date}.jsonl`) };
}
test('midnight files preserve actual timestamps, turn identity and replay uniqueness', async t => {
  const s = await setup(t); const store = s.open();
  const records = [record('a', { occurredAt: '2026-10-23T14:59:59.000Z', turnId: 'same' }), record('b', { occurredAt: '2026-10-23T15:00:00.000Z', turnId: 'same' })];
  await store.commitRecords(records); await store.commitRecords(records);
  for (const [day, r] of [['2026-10-23', records[0]], ['2026-10-24', records[1]]] as const) assert.deepEqual((await readFile(s.path(day), 'utf8')).trim().split('\n').map(line => JSON.parse(line)), [r]);
});
test('the archived latest private partner message is sorted by sender time when known', async t => {
  const s = await setup(t); const store = s.open();
  await store.commitRecords([
    record('late', { speakerId: 'qq:42', role: 'user', occurredAt: '2026-10-23T15:10:00.000Z', sentAt: '2026-10-23T15:00:00.000Z', content: '晚到的旧话' }),
    record('latest', { channel: 'wechat', conversationType: 'private', speakerId: 'wechat:friend', role: 'user', occurredAt: '2026-10-23T15:03:00.000Z', sentAt: '2026-10-23T15:02:00.000Z', content: '最新原话' }),
    record('unknown', { speakerId: 'qq:99', role: 'user', occurredAt: '2026-10-23T15:11:00.000Z' }),
    record('outbound', { speakerId: 'qq:42', role: 'assistant', occurredAt: '2026-10-23T15:12:00.000Z' }),
    record('legacyGroup', { channel: 'qq', speakerId: 'qq:42', role: 'user', conversationType: 'group', occurredAt: '2026-10-23T15:13:00.000Z' }),
    record('wechatGroup', { channel: 'wechat', speakerId: 'wechat:friend', role: 'user', conversationType: 'group', occurredAt: '2026-10-23T15:13:30.000Z', content: '群里说的' }),
    record('native', { role: 'user', occurredAt: '2026-10-23T15:01:00.000Z', content: '以前在家说的话' }),
  ]);
  assert.deepEqual(store.latestPartnerMessage(new Set(['qq:42', 'wechat:friend']), new Date('2026-10-23T15:14:00.000Z')),
    { text: '最新原话', at: Date.parse('2026-10-23T15:02:00.000Z'), channel: '微信' }, 'a newer group line never becomes her last words, and an untyped legacy line stays unknown');
  assert.deepEqual(store.latestPartnerMessage(new Set(), new Date('2026-10-23T15:14:00.000Z')),
    { text: '以前在家说的话', at: Date.parse('2026-10-23T15:01:00.000Z'), channel: '屋子里' });
});
test('stable pagination excludes later appends including backdated records', async t => {
  const s = await setup(t); const store = s.open();
  await store.commitRecords(['a', 'b', 'c', 'd'].map(id => record(id)));
  const first = await store.readPage({ limit: 2 });
  assert.deepEqual(first.records.map(r => r.recordId), ['d', 'c']);
  await store.commitRecords([record('e'), record('aa')]);
  const second = await store.readPage({ before: first.nextCursor, limit: 2 });
  assert.deepEqual(second.records.map(r => r.recordId), ['b', 'a']);
  assert.equal(second.nextCursor, undefined);
});

test('a memory flash draws only from the partner’s own scoped home or private messages in the date window', async t => {
  const s = await setup(t); const store = s.open();
  const content = '等发了工资想去看看那把机械键盘。';
  const own = { sourceSessionId: 'home', role: 'user', content, occurredAt: '2026-11-18T09:30:00.000Z' } as const;
  const privateChat = { sourceSessionId: 'private', channel: 'wechat', conversationType: 'private', speakerId: 'wechat:owner' } as const;
  const from = new Date('2026-10-07T10:00:00.000Z'), to = new Date('2026-11-29T10:00:00.000Z'), now = new Date('2026-12-06T10:00:00.000Z');
  const allowed = new Set(['home', 'private', 'other']);
  const accounts = new Set(['wechat:owner', 'qq:owner']);
  const sample = () => store.samplePartnerMessage('home', accounts, allowed, from, to, now);
  await store.commitRecords([
    record('old', { ...own, occurredAt: '2026-10-01T00:00:00.000Z' }),
    record('new', { ...own, occurredAt: '2026-12-02T00:00:00.000Z' }),
    record('short', { ...own, content: '嗯' }),
    record('assistant', { ...own, role: 'assistant' }),
    record('wrong-room', { ...own, sourceSessionId: 'other' }),
    record('wechat-group', { ...own, ...privateChat, conversationType: 'group' }),
    record('qq-group', { ...own, channel: 'qq', speakerId: 'qq:owner', conversationType: 'group' }),
    record('wrong-account', { ...own, ...privateChat, speakerId: 'wechat:someone-else' }),
    record('hidden', { ...own, ...privateChat, sourceSessionId: 'hidden' }),
  ]);
  assert.equal(sample(), undefined);
  await store.commitRecords([record('late', { ...own, ...privateChat, sentAt: own.occurredAt, occurredAt: '2026-12-05T00:00:00.000Z' })]);
  assert.deepEqual(sample(), { date: '2026-11-18', text: content, kind: 'conversation' });
});
test('failed export reports error and recovers canonical records plus source progress on reopen', async t => {
  const s = await setup(t); const store = s.open();
  await mkdir(s.path('2026-10-23'));
  await assert.rejects(store.commitRecords([record('a')], { sessionId: 'a', nextSeq: 4, turn: 1 }), /archive write failed/);
  assert.deepEqual((await store.readPage({ limit: 10 })).records.map(r => r.recordId), ['a']);
  await rm(s.path('2026-10-23'), { recursive: true });
  store.close(); const resumed = s.open();
  assert.equal(resumed.progress('a').nextSeq, 4);
  assert.deepEqual((await resumed.readPage({ limit: 10 })).records.map(r => r.recordId), ['a']);
});
test('existing source cursors remain readable and new admissions survive cursor updates', async t => {
  const s = await setup(t);
  const world = join(s.root, 'worlds/fish');
  await mkdir(world, { recursive: true });
  const old = new DatabaseSync(join(world, 'archive.sqlite'));
  try {
    old.exec('CREATE TABLE progress (sessionId TEXT PRIMARY KEY, nextSeq INTEGER NOT NULL, turn INTEGER NOT NULL)');
    old.prepare('INSERT INTO progress VALUES (?,?,?)').run('existing', 8, 3);
  } finally { old.close(); }
  const store = s.open();
  assert.deepEqual(store.progress('existing'), { sessionId: 'existing', nextSeq: 8, turn: 3, admittedAt: 0 });
  await store.commitRecords([], { sessionId: 'new', nextSeq: 4, turn: 1 });
  const admittedAt = store.progress('new').admittedAt!;
  assert.ok(admittedAt > 0);
  await store.commitRecords([], { sessionId: 'new', nextSeq: 2, turn: 1 });
  assert.equal(store.progress('new').nextSeq, 4);
  await store.commitRecords([], { sessionId: 'new', nextSeq: 9, turn: 2 });
  store.close();
  const reopened = s.open();
  assert.deepEqual(reopened.progress('new'), { sessionId: 'new', nextSeq: 9, turn: 2, admittedAt });
  reopened.forgetProgress('new');
  await reopened.commitRecords([], { sessionId: 'new', nextSeq: 1, turn: 1 });
  assert.equal(reopened.progress('new').nextSeq, 1);
});
test('crash after file write before progress and partial tail recover without duplication', async t => {
  const s = await setup(t); const store = s.open();
  await mkdir(s.path('2026-10-23'));
  await assert.rejects(store.commitRecords([record('a'), record('b')]), /archive write failed/);
  await rm(s.path('2026-10-23'), { recursive: true });
  await writeFile(s.path('2026-10-23'), JSON.stringify(record('a')) + '\n' + JSON.stringify(record('b')).slice(0, 30));
  store.close(); const resumed = s.open();
  await resumed.readPage({ limit: 10 });
  assert.equal((await readFile(s.path('2026-10-23'), 'utf8')).trim().split('\n').length, 2);
});
test('a shortened export is rebuilt from the database on the next write to that day', async t => {
  const s = await setup(t); const store = s.open();
  await store.commitRecords([record('a'), record('b')]);
  await truncate(s.path('2026-10-23'), 0);
  await store.commitRecords([record('c')]);
  assert.deepEqual((await readFile(s.path('2026-10-23'), 'utf8')).trim().split('\n').map(line => JSON.parse(line).recordId), ['a', 'b', 'c']);
});
test('paging an old day repairs missing and same-size damaged exports', async t => {
  const s = await setup(t);
  const store = s.open();
  const old = record('old', { occurredAt: '2026-10-22T10:00:00.000Z' });
  await store.commitRecords([old, record('new')]);
  const path = s.path('2026-10-22');
  const correct = await readFile(path, 'utf8');
  await writeFile(path, correct.replace('"old"', '"bad"'));
  const latest = await store.readPage({ limit: 1 });
  assert.equal(latest.records[0]?.recordId, 'new');
  for (const remove of [false, true]) {
    if (remove) await rm(path);
    const page = await store.readPage({ limit: 1, before: latest.nextCursor });
    assert.deepEqual(page.records, [old]);
    assert.equal(await readFile(path, 'utf8'), correct);
  }
});
test('canonical pages and turns remain readable when an export cannot be repaired', async t => {
  const s = await setup(t), faults = new Faults(), store = s.open(faults);
  const old = record('old', { occurredAt: '2026-10-22T10:00:00.000Z' });
  const recent = record('recent');
  await store.commitRecords([old, recent]);
  const path = s.path('2026-10-22');
  await rm(path); await mkdir(path);
  assert.deepEqual((await store.readPage({ limit: 2 })).records, [recent, old]);
  assert.deepEqual(await store.readTurn(old.turnId), [old]);
  assert.equal(faults.list().length, 1);
  assert.match(faults.list()[0]!, /2026-10-22.*导出/);
  await rm(path, { recursive: true });
  assert.deepEqual(await store.readTurn(old.turnId), [old]);
  assert.equal(await readFile(path, 'utf8'), JSON.stringify(old) + '\n');
  assert.deepEqual(faults.list(), []);
});
test('separate processes can write the same world day safely', async t => {
  const s = await setup(t); s.open();
  const run = (prefix: string) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'tests/storeWriter.ts', s.root, prefix], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let error = ''; child.stderr.on('data', data => error += data); child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(error)));
  });
  await Promise.all([run('left'), run('right')]);
  const rows = (await readFile(s.path('2026-10-23'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 40); assert.equal(new Set(rows.map(r => r.recordId)).size, 40);
});
test('a worldId that would leave the worlds directory is refused; the same world reopens under another time zone', async t => {
  const s = await setup(t); await s.open().commitRecords([record('a')]);
  assert.throws(() => createArchiveStore({ root: s.root, worldId: '../other', timeZone: 'UTC', agentPreset: 'companion' }), /worldId/);
  const moved = createArchiveStore({ root: s.root, worldId: 'fish', timeZone: 'UTC', agentPreset: 'companion' });
  try { assert.deepEqual((await moved.readPage({ limit: 10 })).records.map(r => r.recordId), ['a']); } finally { moved.close(); }
});
test('stats count records and distinct source sessions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-stats-'));
  const store = createArchiveStore({ root, worldId: 'fish', agentPreset: 'companion', timeZone: 'UTC' });
  t.after(() => store.close());
  t.after(() => rm(root, { recursive: true, force: true }));
  await store.commitRecords([record('a1', { sourceSessionId: 's1' }), record('a2', { sourceSessionId: 's1' }), record('a3', { sourceSessionId: 's2' })]);
  assert.deepEqual(store.stats(), { records: 3, sessions: 2, retiredNotes: 0 });
});

test('notes that leave note.md are kept once each, in the order they left, and a new store keeps the table', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-notes-'));
  const config = { root, worldId: 'fish', agentPreset: 'companion', timeZone: 'UTC' };
  const store = createArchiveStore(config);
  store.retireNotes(['- 2026-11-01 21:00 一', '- 2026-11-01 21:00 二']);
  store.retireNotes(['- 2026-11-01 21:00 二', '- 2026-11-02 21:00 三']);
  assert.equal(store.stats().retiredNotes, 3, 'a line kept again after a failed rewrite is not a second note');
  store.close();
  const reopened = createArchiveStore(config);
  t.after(() => { reopened.close(); return rm(root, { recursive: true, force: true }); });
  assert.equal(reopened.stats().retiredNotes, 3);
});
