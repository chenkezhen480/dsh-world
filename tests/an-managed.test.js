import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAnManager } from '../src/ecosystem/an/managed.ts'
import { startManagedAn } from '../src/ecosystem/an/index.js'
import { createServer } from 'node:http'
import { once } from 'node:events'

test('an is off by default, shares one listener and revokes worlds independently', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'an-managed-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let started = 0, stopped = 0, access, revoked = []
  const ctx = { logger: { warn() {} } }
  const manager = createAnManager(ctx, dir, dir, (_ctx, config, policy) => {
    started++; access = policy
    assert.match(config.secret, /^[a-f0-9]{64}$/)
    return { ready: Promise.resolve(), listening: () => true, revoke: id => revoked.push(id), async stop() { stopped++ } }
  })
  const register = id => {
    let state = { enabled: false, management: false }
    return manager.register(id, {
      access: () => state, setAccess: next => { state = next }, ready: () => true,
      homeSessionId: () => id + '-home', origin: () => 'http://127.0.0.1:7000',
      name: () => id, say: async () => ({ id }), changed() {},
    })
  }
  const offA = register('a'), offB = register('b')
  await manager.reconcile()
  assert.equal(started, 0)
  await assert.rejects(readFile(join(dir, '.world-an-access.json')))
  const first = await manager.configure('a', { enabled: true, management: false, port: 8899 })
  assert.equal(first.listening, true)
  assert.deepEqual(access.worldIds(), ['a'])
  assert.equal(access.canManage('a'), false)
  assert.equal(access.door('b'), undefined)
  await assert.rejects(access.hand('b', 'hello'))
  await assert.rejects(manager.configure('b', { enabled: true, management: true, port: 8900 }))
  await manager.configure('b', { enabled: true, management: true, port: 8899 })
  assert.equal(started, 1)
  assert.equal(access.canManage('b'), true)
  assert.equal((await access.hand('b', 'hello')).id, 'b')
  assert.ok(manager.address('b')[0].endsWith('?world=b'))
  assert.ok(!JSON.stringify(manager.status('b')).includes('/an/'))
  await manager.configure('a', { enabled: false, management: false, port: 8899 })
  assert.deepEqual(access.worldIds(), ['b'])
  assert.deepEqual(revoked, ['a'])
  assert.equal(stopped, 0)
  await manager.configure('b', { enabled: false, management: false, port: 8899 })
  assert.equal(stopped, 1)
  offA(); offB(); await manager.reconcile()
})

test('managed HTTP refuses disabled worlds, hides CfC and removes session listener on stop', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'an-http-'))
  const upstream = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ running: false, cfc: { private: true } }))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); await rm(dir, { recursive: true, force: true }) })
  const reserve = createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening')
  const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve))
  let ids = ['a', 'b'], listeners = 0
  const ctx = { logger: { info() {}, warn() {}, error() {} }, on() { listeners++; return () => { listeners-- } } }
  const service = startManagedAn(ctx, { worldId: 'a', host: '127.0.0.1', port, secret: 'x'.repeat(64) }, {
    dshHome: dir, settingsFile: join(dir, 'prefs.json'), worldIds: () => ids, canManage: () => false,
    ready: () => false, homeSessionId: () => undefined, hand: async () => { throw Error('cold') },
    door: id => ids.includes(id) ? { origin: 'http://127.0.0.1:' + upstream.address().port, sayPath: '/dsh-world/worlds/' + id + '/bridge/say', name: id } : undefined,
  })
  t.after(() => service.stop())
  await service.ready
  assert.equal(listeners, 1)
  const base = 'http://127.0.0.1:' + port + '/an/' + 'x'.repeat(64)
  const snap = await fetch(base + '/w/console/snapshot?world=a')
  assert.equal(snap.status, 200)
  assert.deepEqual(await snap.json(), { running: false })
  assert.equal((await fetch(base + '/w/console/an/address?world=a', { method: 'POST' })).status, 403)
  ids = ['b']; service.revoke('a')
  assert.equal((await fetch(base + '/health?world=a')).status, 404)
  assert.equal((await fetch(base + '/health?world=b')).status, 200)
  await service.stop()
  assert.equal(listeners, 0)
  assert.equal(service.listening(), false)
})

test('bundle has no second plugin entry or unverified resource payloads', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['./an'], undefined)
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(patch, /name:\s*dsh-world\/an/)
  assert.ok(pkg.files.includes('src/ecosystem/an/index.js'))
  assert.ok(pkg.files.includes('src/ecosystem/an/web/page.html'))
  for (const name of ['atlas.json', 'bobo.glb', 'companion-kit.js']) {
    assert.ok(!pkg.files.includes('src/ecosystem/an/web/' + name))
    await assert.rejects(readFile(new URL('../src/ecosystem/an/web/' + name, import.meta.url)))
  }
})
