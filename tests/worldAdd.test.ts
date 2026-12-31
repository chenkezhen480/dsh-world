// tests/worldAdd.test.ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { load } from 'js-yaml';
import { addWorldEntry, removeWorldEntry } from 'dsh-world-core/internal/worldAdd';
import { worldListRoute } from 'dsh-world-core/internal/worldRoutes';

const PATCH = `# my patch layer\n- id: ui-chat\n  name: "@deepseek-ai/dsh-client-ui-chat"\n  config:\n    transcriptView: standard\n\n# dsh-world: 鲸鲸\n- id: dsh-world\n  name: dsh-world\n  config:\n    worldId: jingjing\n    companionName: 鲸鲸\n`;
const ROW = (id: string, name?: string) => `# dsh-world：从世界控制台新增的世界。\n- insert:\n    - id: dsh-world-${id}\n      name: dsh-world\n      config:\n        worldId: ${id}\n${name ? `        companionName: ${JSON.stringify(name)}\n` : ''}`;
function patchFile(t: test.TestContext, content?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'world-add-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'cordis.patch.yml');
  if (content !== undefined) writeFileSync(file, content);
  return file;
}

test('a new world is appended as its own row, and every line already in the file stays as it was', t => {
  const file = patchFile(t, PATCH);
  addWorldEntry(file, 'tata', '塔塔');
  assert.equal(readFileSync(file, 'utf8'), `${PATCH}\n${ROW('tata', '塔塔')}`);
  addWorldEntry(file, 'third', '');
  assert.equal(readFileSync(file, 'utf8'), `${PATCH}\n${ROW('tata', '塔塔')}\n${ROW('third')}`);
  const windows = patchFile(t, PATCH.replace(/\n/g, '\r\n'));
  addWorldEntry(windows, 'tata', '');
  assert.equal(readFileSync(windows, 'utf8').startsWith(PATCH.replace(/\n/g, '\r\n').trimEnd()), true);
});

test('a profile with no patch yet gets one; one that is not a list of rows is left alone', t => {
  for (const before of [undefined, '', '[]\n']) {
    const file = patchFile(t, before);
    addWorldEntry(file, 'tata', '');
    assert.equal(readFileSync(file, 'utf8'), ROW('tata'));
  }
  // What the host writes into a new profile: its comment, then an empty list.
  for (const before of ['# nothing yet\n', '# nothing yet\n[]\n', '# nothing yet\r\n[]\r\n']) {
    const commented = patchFile(t, before);
    addWorldEntry(commented, 'tata', '');
    assert.equal(readFileSync(commented, 'utf8').replace(/\r/g, ''), `# nothing yet\n\n${ROW('tata')}`);
    addWorldEntry(commented, 'third', '');
    assert.equal(readFileSync(commented, 'utf8').replace(/\r/g, ''), `# nothing yet\n\n${ROW('tata')}\n${ROW('third')}`);
  }
  const flow = patchFile(t, '[{ id: a, name: b }]\n');
  assert.throws(() => addWorldEntry(flow, 'tata', ''), /不是逐条列出的格式，请手动添加/);
  assert.equal(readFileSync(flow, 'utf8'), '[{ id: a, name: b }]\n');
});
test('a YAML-looking world ID stays a string', t => {
  const file = patchFile(t);
  for (const id of ['123', 'true', 'null', '1e3']) addWorldEntry(file, id, '');
  const rows = load(readFileSync(file, 'utf8')) as { insert: { config: { worldId: string } }[] }[];
  assert.deepEqual(rows.map(row => row.insert[0]?.config.worldId), ['123', 'true', 'null', '1e3']);
});

test('a world that is already there, or a name that could not be a folder, is refused and nothing is written', t => {
  const file = patchFile(t, PATCH);
  assert.throws(() => addWorldEntry(file, 'jingjing', ''), /配置里已经有 jingjing 这个世界了/);
  assert.throws(() => addWorldEntry(file, 'JingJing', ''), /已经有/, 'folders differ by more than case');
  assert.throws(() => addWorldEntry(file, '../x', ''), /只能用字母、数字/);
  assert.throws(() => addWorldEntry(file, '塔塔', ''), /只能用字母、数字/);
  addWorldEntry(file, 'jing', '');
  assert.throws(() => addWorldEntry(file, 'jing', ''), /已经有 jing /, 'a name that only starts another is its own');
  assert.equal(readFileSync(file, 'utf8'), `${PATCH}\n${ROW('jing')}`);
});

test('standalone dsh-world-core appends a dsh-world-core entry and prevents id collisions', t => {
  const corePatch = '# standalone\n- id: dsh-world-core\n  name: dsh-world-core\n  config:\n    worldId: main\n';
  const file = patchFile(t, corePatch);
  addWorldEntry(file, 'second', '小核', 'dsh-world-core');
  const content = readFileSync(file, 'utf8');
  assert.match(content, /# dsh-world-core：从世界控制台新增的世界。/);
  assert.match(content, /id: dsh-world-core-second/);
  assert.match(content, /name: dsh-world-core/);
  assert.match(content, /worldId: second/);
  assert.match(content, /companionName: "小核"/);
  assert.throws(() => addWorldEntry(file, 'second', '', 'dsh-world-core'), /已经有 second/);
  // When dsh-world-core is already present, adding worldId='core' under dsh-world collides with id: dsh-world-core.
  assert.throws(() => addWorldEntry(file, 'core', '', 'dsh-world'), /已经有 core/);
});

async function ask(route: ReturnType<typeof worldListRoute>, method: string, headers: Record<string, string>, body?: unknown) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: '/dsh-world/worlds', headers: { host: 'localhost:3000', ...headers } }) as unknown as IncomingMessage;
  let status = 0, text = '';
  const res = { writeHead: (code: number) => { status = code; }, end: (chunk: string) => { text = chunk; } } as unknown as ServerResponse;
  await route.handler(req, res);
  return { status, body: JSON.parse(text) as Record<string, unknown> };
}
const WRITE = { 'x-dsh-world': '1', 'content-type': 'application/json' };

test('the world endpoint rejects and closes an oversized request before its body ends', { timeout: 3000 }, async t => {
  const route = worldListRoute(new Map([['fish', []]]), async () => assert.fail('oversized request reached the writer'));
  const server = createServer((req, res) => void route.handler(req, res)).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const client = request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/dsh-world/worlds', method: 'POST', headers: WRITE });
  t.after(() => client.destroy());
  const result = once(client, 'response');
  client.write(Buffer.alloc(8192, 'a'));
  const [response] = await result as [IncomingMessage];
  assert.equal(response.statusCode, 400);
  assert.equal(response.headers.connection, 'close');
  response.resume();
  await once(response, 'end');
});

test('the world list takes a new world only as a write from this machine, and says a restart is needed', async () => {
  const added: [string, string][] = [];
  const route = worldListRoute(new Map([['jingjing', []]]), async (id, name) => { if (id === 'jingjing') throw new Error('jingjing 这个世界已经加载了'); added.push([id, name]); });
  assert.deepEqual(await ask(route, 'POST', WRITE, { worldId: ' tata ', companionName: ' 塔塔 ' }), { status: 200, body: { ok: true, worldId: 'tata', restartRequired: true } });
  assert.deepEqual(added, [['tata', '塔塔']]);
  assert.deepEqual(await ask(route, 'POST', WRITE, { worldId: 'jingjing' }), { status: 409, body: { error: 'jingjing 这个世界已经加载了' } });
  assert.equal((await ask(route, 'POST', { 'content-type': 'application/json' }, { worldId: 'x' })).status, 400, 'without the write header');
  assert.equal((await ask(route, 'POST', WRITE, { companionName: '塔塔' })).status, 400);
  assert.equal((await ask(route, 'POST', WRITE, { worldId: 'x', companionName: '长'.repeat(41) })).status, 400);
  assert.equal((await ask(route, 'POST', { ...WRITE, 'sec-fetch-site': 'cross-site' }, { worldId: 'x' })).status, 403);
  assert.equal((await ask(route, 'POST', { ...WRITE, host: 'evil.example' }, { worldId: 'x' })).status, 403);
  assert.equal(added.length, 1);
  assert.deepEqual((await ask(route, 'GET', {})).body, { worldIds: ['jingjing'], nextOffset: null });
  assert.equal((await ask(worldListRoute(new Map([['jingjing', []]])), 'POST', WRITE, { worldId: 'x' })).status, 405, 'a list that cannot add says so');
});

test('the world list remembers the last selected world across openings and drops stale ones', async () => {
  let saved: string | undefined;
  const route = worldListRoute(
    new Map([['alpha', []], ['beta', []]]),
    undefined,
    { get: () => saved, set: id => { saved = id; } },
  );
  assert.deepEqual((await ask(route, 'GET', {})).body, { worldIds: ['alpha', 'beta'], nextOffset: null });
  assert.equal((await ask(route, 'PUT', { 'content-type': 'application/json' }, { worldId: 'beta' })).status, 400, 'requires write header');
  assert.equal((await ask(route, 'PUT', { ...WRITE, 'sec-fetch-site': 'cross-site' }, { worldId: 'beta' })).status, 403);
  assert.equal((await ask(route, 'PUT', WRITE, { worldId: 'missing' })).status, 400, 'refuses unknown worlds');
  assert.deepEqual(await ask(route, 'PUT', WRITE, { worldId: ' beta ' }), { status: 200, body: { ok: true, worldId: 'beta' } });
  assert.equal(saved, 'beta');
  assert.deepEqual((await ask(route, 'GET', {})).body, { worldIds: ['alpha', 'beta'], nextOffset: null, defaultWorldId: 'beta' });
  saved = 'removed';
  assert.deepEqual((await ask(route, 'GET', {})).body, { worldIds: ['alpha', 'beta'], nextOffset: null }, 'stale saved world falls back on client');
});

test('removeWorldEntry deletes only the targeted insert block and keeps comments, siblings, and line endings', t => {
  const file = patchFile(t, PATCH);
  addWorldEntry(file, 'tata', '塔塔');
  const withComment = `${readFileSync(file, 'utf8')}\n# 保留这条注释\n${ROW('third')}`;
  writeFileSync(file, withComment);
  removeWorldEntry(file, 'tata');
  assert.equal(readFileSync(file, 'utf8'), `${PATCH}\n# 保留这条注释\n${ROW('third')}`);
  removeWorldEntry(file, 'third');
  assert.equal(readFileSync(file, 'utf8'), `${PATCH}\n# 保留这条注释\n`);
  writeFileSync(file, PATCH);

  // Hand-merged primary row and non-insert blocks are refused instead of guessed away.
  assert.throws(() => removeWorldEntry(file, 'jingjing'), /没有找到可从控制台移除/);
  assert.equal(readFileSync(file, 'utf8'), PATCH);

  // Multi-item insert block is also left untouched.
  const multi = `${PATCH}\n- insert:\n    - id: dsh-world-a\n      name: dsh-world\n      config:\n        worldId: a\n    - id: dsh-world-b\n      name: dsh-world\n      config:\n        worldId: b\n`;
  const multiFile = patchFile(t, multi);
  assert.throws(() => removeWorldEntry(multiFile, 'a'), /没有找到可从控制台移除/);
  assert.equal(readFileSync(multiFile, 'utf8'), multi);

  // CRLF line endings stay intact.
  const crlf = patchFile(t, PATCH.replace(/\n/g, '\r\n'));
  addWorldEntry(crlf, 'tata', '');
  writeFileSync(crlf, readFileSync(crlf, 'utf8').replace(/\r?\n/g, '\r\n'));
  removeWorldEntry(crlf, 'tata');
  assert.equal(readFileSync(crlf, 'utf8'), PATCH.replace(/\n/g, '\r\n'));
});

test('the world endpoint removes a world only via protected local DELETE and reports restartRequired', async () => {
  const removed: string[] = [];
  const route = worldListRoute(
    new Map([['alpha', []], ['beta', []]]),
    undefined,
    undefined,
    async id => { if (id === 'alpha') throw new Error('请先停止「alpha」再移除'); removed.push(id); },
  );
  assert.equal((await ask(route, 'DELETE', { 'content-type': 'application/json' }, { worldId: 'beta' })).status, 400, 'requires write header');
  assert.equal((await ask(route, 'DELETE', { ...WRITE, 'sec-fetch-site': 'cross-site' }, { worldId: 'beta' })).status, 403);
  assert.equal((await ask(route, 'DELETE', WRITE, { worldId: 'missing' })).status, 404);
  assert.deepEqual(await ask(route, 'DELETE', WRITE, { worldId: 'alpha' }), { status: 409, body: { error: '请先停止「alpha」再移除' } });
  assert.deepEqual(await ask(route, 'DELETE', WRITE, { worldId: ' beta ' }), { status: 200, body: { ok: true, worldId: 'beta', restartRequired: true, dataPreserved: true } });
  assert.deepEqual(removed, ['beta']);
  assert.equal((await ask(worldListRoute(new Map([['alpha', []]])), 'DELETE', WRITE, { worldId: 'alpha' })).status, 405);
});
