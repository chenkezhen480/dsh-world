import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { apply } from '../src/ecosystem/an/index.js';

test('an stays off without a port or a valid secret', () => {
  const messages = [];
  const ctx = {
    effect() { assert.fail('must stay off'); },
    logger: { error: message => messages.push(message) },
  };
  apply(ctx);
  assert.deepEqual(messages, []);
  apply(ctx, { port: 8899 });
  apply(ctx, { port: 8899, secret: 'invalid/secret' });
  assert.equal(messages.length, 2);
});

test('an serves the phone page behind its secret and only streams configured home sessions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-an-test-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(dir, { recursive: true, force: true });
  });
  const handlers = new Map();
  const deliveries = [];
  const bridge = createServer((req, res) => {
    const world = req.url.includes('/other/') ? 'other' : 'default';
    deliveries.push(world);
    const id = world + '-' + deliveries.length;
    const emit = handlers.get('session/event');
    const session = { id: world + '-home' };
    emit(session, { type: 'user/message', data: { id, source: { kind: 'user' } } });
    emit(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '早到回话' }] } } });
    emit(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    res.writeHead(202, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id }));
  });
  bridge.listen(0, '127.0.0.1');
  await once(bridge, 'listening');
  t.after(() => bridge.close());
  for (const id of ['default', 'other']) {
    const worldDir = join(dir, 'worlds', id);
    await mkdir(worldDir, { recursive: true });
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ homeSessionId: `${id}-home` }));
    await writeFile(join(worldDir, 'bridge.json'), JSON.stringify({
      origin: `http://127.0.0.1:${bridge.address().port}`, sayPath: `/dsh-world/worlds/${id}/bridge/say`, token: 'fixture',
      name: id === 'default' ? '青鱼' : '蓝鱼 <&>',
    }));
  }
  await writeFile(join(dir, 'an-shore-settings.json'), JSON.stringify({ listen: true, pageTitle: '旧标题' }));
  const archive = join(dir, 'worlds', 'other', 'conversations');
  await mkdir(archive, { recursive: true });
  await writeFile(join(archive, '2026-12-03.jsonl'), Array.from({ length: 45 }, (_, n) => JSON.stringify({
    role: 'user', content: '同时间记录 ' + n, occurredAt: '2026-12-03T01:00:00.000Z',
  })).join('\n'));
  const outsideWiki = join(dir, 'outside-know');
  await mkdir(outsideWiki);
  await writeFile(join(outsideWiki, '机密.md'), '# 宿主文件');
  const room = join(dir, 'worlds', 'other', 'room');
  await mkdir(room);
  await symlink(outsideWiki, join(room, '认识'), 'junction');

  const effects = [];
  const listen = Server.prototype.listen;
  let server;
  t.mock.method(Server.prototype, 'listen', function (_port, host, onListening) {
    server = this;
    return listen.call(this, 0, host, onListening);
  });
  const secret = 'fixture-an-secret';
  apply({
    effect: start => effects.push(start()),
    on: (name, handler) => handlers.set(name, handler),
    logger: { info() {}, warn() {}, error(message) { assert.fail(message); } },
  }, { host: '127.0.0.1', port: 8899, secret, worldIds: ['other'] });
  t.after(async () => {
    const closed = once(server, 'close');
    for (const dispose of effects.reverse()) dispose();
    await closed;
  });
  await once(server, 'listening');

  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `/an/${secret}`;
  const root = await fetch(origin, { redirect: 'manual' });
  assert.equal(root.status, 404);
  assert.equal(root.headers.get('location'), null);
  await root.text();
  const page = await fetch(`${origin}${base}/chat`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const html = await page.text();
  assert.match(html, /function editAvatar\(/);
  assert.match(html, /id="coast"/);
  assert.doesNotMatch(html, /\/\* AN_[A-Z_]+ \*\//);
  const client = html.split('<script>').at(-1).split('</script>')[0];
  assert.doesNotThrow(() => new Function(client));
  assert.match(html, /function bindWorldStatus\(/);
  assert.match(html, /id="world-status-stop" data-management hidden/);
  assert.doesNotMatch(html, /AN_WORLD_STATUS|AN_JOURNAL/);
  assert.match(html, /function bindJournal\(/);
  assert.match(html, /function createJournal\(/);
  assert.match(html, /'我是谁'/);
  assert.match(html, /data-world="default"/);
  assert.match(html, /data-an-scope="[a-f0-9]{24}" data-manage-world="false"/);
  const outbox = html.slice(html.indexOf('  var OUTBOX_PREFIX'), html.indexOf('  async function sendPending'));
  assert.match(outbox, /function savePending/);
  const localStorage = Object.create({
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = value; },
    removeItem(key) { delete this[key]; },
  });
  const browser = selectedWorld => ({ selectedWorld, localStorage, document: { documentElement: { dataset: { anScope: 'fixture' } } } });
  runInNewContext(outbox + 'savePending({ id: "same-id", text: "只给 A", at: 1 });', browser('default'));
  assert.equal(runInNewContext(outbox + 'loadOutbox().length', browser('other')), 0);
  assert.equal(runInNewContext(outbox + 'loadOutbox()[0].text', browser('default')), '只给 A');
  assert.match(html, /<title>青鱼<\/title>/);
  assert.match(html, /id="title">青鱼<\/span>/);
  assert.match(html, /<h2 id="menu-title">青鱼<\/h2>/);
  const otherPage = await (await fetch(`${origin}${base}/chat?world=other`)).text();
  assert.match(otherPage, /data-world="other"/);
  assert.match(otherPage, /<title>蓝鱼 &lt;&amp;&gt;<\/title>/);
  assert.match(otherPage, /<h2 id="menu-title">蓝鱼 &lt;&amp;&gt;<\/h2>/);
  const settings = await (await fetch(`${origin}${base}/settings?world=other`)).json();
  assert.equal(settings.name, '蓝鱼 <&>');
  assert.equal('pageTitle' in settings.settings, false);
  const unknown = await (await fetch(`${origin}${base}/chat?world=unknown`)).text();
  assert.match(unknown, /data-world="default"/);
  assert.match(unknown, /<title>青鱼<\/title>/);

  const onEvent = handlers.get('session/event');
  for (const id of ['unfinished-project', 'other-home']) {
    onEvent({ id }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: id }] } } });
    onEvent({ id }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  }
  const homeInbox = await (await fetch(`${origin}${base}/inbox`)).json();
  const otherInbox = await (await fetch(`${origin}${base}/inbox?world=other`)).json();
  assert.deepEqual(homeInbox.items, []);
  assert.deepEqual(otherInbox.items.map(item => item.text), ['other-home']);

  const post = (path, body) => fetch(origin + base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const msg = { clientId: 'same-client-id', text: '记得回复' };
  assert.equal((await post('/w/console/modules', { qq: true })).status, 403);
  assert.equal((await post('/tunnel', {})).status, 403);
  assert.equal((await post('/say?world=removed', msg)).status, 404);
  assert.equal((await post('/say', { text: '🌊'.repeat(2001) })).status, 413);
  assert.deepEqual(deliveries, []);
  const first = await (await post('/say?world=other', msg)).json();
  assert.deepEqual(await (await post('/say?world=other', msg)).json(), first);
  assert.equal((await post('/say?world=other', { ...msg, text: '另一句' })).status, 409);
  let result;
  for (let attempt = 0; attempt < 25; attempt++) {
    result = await (await fetch(`${origin}${base}/result?world=other&id=${first.id}`)).json();
    if (result.status !== 'pending') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(result, { status: 'done', text: '早到回话' });
  assert.deepEqual(deliveries, ['other']);
  assert.equal((await fetch(`${origin}${base}/result?id=${first.id}`)).status, 404);
  const again = await (await post('/say?world=default', msg)).json();
  assert.notEqual(again.id, first.id);
  assert.equal((await post('/say', { text: '🌊'.repeat(2000) })).status, 202);

  assert.deepEqual(await (await fetch(`${origin}${base}/know?world=other`)).json(), { pages: [] });
  assert.equal((await fetch(`${origin}${base}/know?world=other&page=${encodeURIComponent('机密')}`)).status, 404);
  const history = `${origin}${base}/history?world=other&day=2026-12-03&limit=20`;
  const records = [];
  let cursor = null;
  do {
    const page = await (await fetch(history + (cursor ? '&cursor=' + cursor : ''))).json();
    records.unshift(...page.items.map(record => record.text));
    cursor = page.nextCursor;
    assert.ok(records.length <= 45, 'pagination must advance');
  } while (cursor);
  assert.deepEqual(records, Array.from({ length: 45 }, (_, n) => '同时间记录 ' + n));
});
