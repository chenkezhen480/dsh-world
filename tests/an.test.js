import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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
  for (const id of ['default', 'other']) {
    const worldDir = join(dir, 'worlds', id);
    await mkdir(worldDir, { recursive: true });
    await writeFile(join(worldDir, 'life.json'), JSON.stringify({ homeSessionId: `${id}-home` }));
    await writeFile(join(worldDir, 'bridge.json'), JSON.stringify({
      origin: 'http://127.0.0.1:1', sayPath: `/dsh-world/worlds/${id}/bridge/say`, token: 'fixture',
      name: id === 'default' ? '青鱼' : '蓝鱼 <&>',
    }));
  }
  await writeFile(join(dir, 'an-shore-settings.json'), JSON.stringify({ listen: true, pageTitle: '旧标题' }));

  const effects = [];
  const handlers = new Map();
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
  assert.match(html, /'我是谁'/);
  assert.match(html, /data-world="default"/);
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
});
