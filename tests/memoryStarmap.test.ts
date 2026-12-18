import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMemoryStarmap, memoryStarmapRoute } from '../src/console/memoryStarmap.ts';
import { createMemory, type MemoryService } from 'dsh-world-core/internal/memory';
import type { MemoryItem, MemoryKind } from 'dsh-world-core/internal/memoryStore';
import { createNotes } from 'dsh-world-core/internal/notes';
import type { Persona } from 'dsh-world-core/internal/persona';
import { createArchiveStore } from 'dsh-world-core/internal/store';
import { record } from './fixtures.ts';

const persona: Persona = { 名字: '小鱼', 我是谁: '海里的记录员', 性格: '好奇', 说话方式: '', 愿景: '', 补充: '' };
const prefix = '/dsh-world/worlds/fish';
const sample = (kind: MemoryKind, id: string): MemoryItem => ({ kind, ref: 'ref-' + id, sourceId: id, title: `${kind}标题`, time: '2026-12-10', timeBasis: 'fileObserved', current: true, excerpt: '真实片段', origin: { speakerId: 'private-account' } });
const empty = { persona: { name: '小鱼', role: '世界人设', summary: '', traits: [] }, memory: [], diary: [], wiki: [], notes: [], tools: [], coverage: 'ready' as const };

test('memory map projects only bounded, real records with world persona and no demo data', async () => {
  const calls: unknown[] = [];
  const find: MemoryService['find'] = async input => {
    calls.push(input);
    const kind = (input.kinds as MemoryKind[])[0]!;
    return { items: [sample(kind, 'same"identifier'), ...Array.from({ length: 100 }, (_, i) => sample(kind, `item-${i}`))], remaining: 0, coverage: { state: 'ready', failures: [], checkedAt: '' }, search: { method: 'browse', elapsedMs: 0 } };
  };
  const starmap = createMemoryStarmap({ find, readPersona: () => persona, name: () => '回退名', notes: async () => Array.from({ length: 90 }, (_, i) => `- 2026-12-10 笔记 ${i}`) });
  const data = await starmap();
  assert.deepEqual(calls.map(x => (x as { kinds: string[] }).kinds), [['conversation'], ['diary'], ['wiki']]);
  assert.deepEqual(data.persona, { name: '小鱼', role: '世界人设', summary: '海里的记录员', traits: [['性格', '好奇']] });
  assert.deepEqual([data.memory.length, data.diary.length, data.wiki.length, data.notes.length, data.tools.length], [24, 16, 16, 24, 0]);
  assert.match(data.notes.at(-1)!.text, /笔记 89/);
  assert.equal(data.wiki[0]?.text, '真实片段');
  assert.equal(data.wiki[0]?.ref, 'ref-same"identifier');
  assert(!JSON.stringify(data).includes('private-account'));
  const records = [...data.memory, ...data.diary, ...data.wiki, ...data.notes];
  assert(records.every(item => /^[a-z0-9-]+$/.test(item.id)));
  assert.equal(new Set(records.map(x => x.id)).size, records.length);
  assert.deepEqual(await createMemoryStarmap({ name: () => '小鱼' })(), empty);
});

test('memory map keeps a read-only world route, allowlists media and supports browser byte ranges', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-memory-starmap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'starmap.html'), '<!doctype html><title>星图</title>');
  writeFileSync(join(root, 'starmap-background.webm'), '0123456789');
  writeFileSync(join(root, 'private.js'), 'not an asset');
  const route = memoryStarmapRoute(prefix, [], async () => empty, root);
  const server = createServer((req, res) => { void route.handler(req, res); }).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const address = server.address(); assert(address && typeof address === 'object');
  const uri = `http://127.0.0.1:${address.port}`, map = `${uri}${prefix}/memory-starmap/`;
  const page = await fetch(map); assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'self'/);
  const data = await fetch(map + 'data.json'); assert.deepEqual(await data.json(), empty); assert.equal(data.headers.get('cache-control'), 'no-store');
  const media = await fetch(map + 'starmap-background.webm', { headers: { Range: 'bytes=3-5' } });
  assert.equal(media.status, 206); assert.equal(media.headers.get('content-range'), 'bytes 3-5/10'); assert.equal(await media.text(), '345');
  assert.equal((await fetch(map + 'data.json', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(map + 'data.json', { method: 'POST' })).status, 405);
  assert.equal((await fetch(map + 'private.js')).status, 404);
  assert.equal((await fetch(`${uri}/dsh-world/worlds/not-fish/memory-starmap/data.json`)).status, 404);
});

test('memory map follows actual world files, archive membership and source changes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-memory-starmap-worlds-'));
  function world(id: string) {
    const store = createArchiveStore({ root, worldId: id, timeZone: 'Asia/Shanghai', agentPreset: 'companion' });
    const path = join(root, 'worlds', id), diaryDir = join(path, 'diary'), wikiDir = join(path, 'room', '认识'), noteFile = join(path, 'room', 'note.md');
    mkdirSync(diaryDir, { recursive: true });
    mkdirSync(wikiDir, { recursive: true });
    const sessions = new Set([id + '-home']);
    const memory = createMemory({ store: store.memory, timeZone: 'Asia/Shanghai', sources: { diaryDir, wikiDir }, visible: session => sessions.has(session) });
    const notes = createNotes({ file: noteFile, timeZone: 'Asia/Shanghai', retire: () => {} });
    const starmap = createMemoryStarmap({ name: () => id, find: memory.find, notes: notes.lines });
    return { store, sessions, memory, starmap, diaryDir, wikiDir, noteFile };
  }
  const a = world('fish'), b = world('whale');
  t.after(() => { a.store.close(); b.store.close(); rmSync(root, { recursive: true, force: true }); });
  const diary = join(a.diaryDir, '2026-12-10.md'), wiki = join(a.wikiDir, '星图.md');
  writeFileSync(diary, '鱼的真实日记');
  writeFileSync(wiki, '鱼的真实认识');
  writeFileSync(a.noteFile, '- 2026-12-10 08:01 鱼的真实笔记\n');
  await a.store.commitRecords([
    record('a1', { sourceSessionId: 'fish-home', content: '只属于鱼的聊天' }),
    record('a2', { sourceSessionId: 'different-workspace', content: '超出当前归档范围' }),
  ]);
  await b.store.commitRecords([record('b1', { worldId: 'whale', sourceSessionId: 'whale-home', content: '只属于鲸的聊天' })]);
  const [fish, whale] = await Promise.all([a.starmap(), b.starmap()]);
  assert.deepEqual(fish.memory.map(node => node.text), ['只属于鱼的聊天']);
  assert.deepEqual(whale.memory.map(node => node.text), ['只属于鲸的聊天']);
  assert.equal((await a.memory.read({ ref: fish.memory[0]!.ref })).content, '只属于鱼的聊天');
  await assert.rejects(b.memory.read({ ref: fish.memory[0]!.ref }));
  assert.equal(fish.diary[0]?.text, '鱼的真实日记');
  assert.equal(fish.wiki[0]?.text, '鱼的真实认识');
  assert.equal(fish.notes[0]?.text, '鱼的真实笔记');
  assert.deepEqual([whale.diary, whale.wiki, whale.notes], [[], [], []]);
  a.sessions.clear();
  writeFileSync(wiki, '已有改动的认识正文');
  assert.deepEqual((await a.starmap()).memory, []);
  assert.equal((await a.starmap()).wiki[0]?.text, '已有改动的认识正文');
  await assert.rejects(a.memory.read({ ref: fish.wiki[0]!.ref }), { code: 'sourceChanged' });

  rmSync(a.noteFile);
  mkdirSync(a.noteFile);
  const partial = await a.starmap();
  assert.equal(partial.coverage, 'partial');
  assert.equal(partial.diary[0]?.text, '鱼的真实日记');
  assert.deepEqual(partial.notes, []);
  assert(!JSON.stringify(partial).includes(root));
});
