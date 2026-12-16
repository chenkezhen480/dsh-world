import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../src/ecosystem/an/index.js';

test('the world package exports an and its bundle patch carries the phone entry off by default', async () => {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  assert.equal(manifest.exports['./an'], './src/ecosystem/an/index.js');
  assert.ok(manifest.files.includes('src/ecosystem/an/index.js'));
  assert.ok(manifest.files.includes('src/ecosystem/an/web'));
  const patch = await readFile(new URL('cordis.patch.yml', root), 'utf8');
  assert.match(patch, /- id: dsh-world-an\s+name: dsh-world\/an\b/);
  assert.doesNotMatch(patch, /id: dsh-world-an[\s\S]{0,200}port:\s*[1-9]/, 'bundled an must not ship enabled');
});

test('bundled an stays off while another shore entry is active', () => {
  const warnings = [];
  const ctx = {
    effect() { assert.fail('must not listen while another shore is active'); },
    logger: { warn: message => warnings.push(message), error() {} },
    get: name => name === 'loader' ? { entries: () => [{ id: 'dsh-an-shore', disabled: false, options: { id: 'dsh-an-shore', name: 'dsh-an-shore' } }] } : undefined,
  };
  apply(ctx, { port: 8899, secret: 'fixture-secret', host: '127.0.0.1' });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /另一个岸实例/);
});

test('bundled an starts when only a disabled standalone entry remains', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-an-bundle-test-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(dir, { recursive: true, force: true });
  });
  const listen = Server.prototype.listen;
  let server;
  t.mock.method(Server.prototype, 'listen', function (_port, host, onListening) {
    server = this;
    return listen.call(this, 0, host, onListening);
  });
  const effects = [];
  const handlers = new Map();
  apply({
    effect: start => effects.push(start()),
    on: (name, handler) => handlers.set(name, handler),
    logger: { info() {}, warn() {}, error(message) { assert.fail(message); } },
    get: name => name === 'loader' ? {
      entries: () => [
        { id: 'dsh-an-shore', disabled: true, options: { id: 'dsh-an-shore', name: 'dsh-an-shore' } },
        { id: 'dsh-world', disabled: false, options: { id: 'dsh-world', name: 'dsh-world' } },
      ],
    } : undefined,
  }, { port: 8899, secret: 'fixture-secret', host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    for (const dispose of effects.reverse()) dispose();
    await closed;
  });
  assert.ok(effects.length > 0);
  assert.ok(handlers.has('session/event'));
});
