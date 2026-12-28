import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  buildPairingPayload, normalizePeers, parsePeerStatus, readShoreSecret, phoneLinkRoute, validShorePath,
  type PhoneLinkHost, type PhoneLinkPairing, type PhoneLinkStatus,
} from '../src/console/phoneLink.ts';

const BASE = {
  networkName: 'shore-test', networkSecret: 's3cret', phoneIpv4: '10.88.88.2', prefixLength: 24,
  lanIp: '192.168.1.20', shorePort: 8899, peers: ['tcp://1.2.3.4:11010'], shorePath: '/an/abcdef123456',
};

test('buildPairingPayload keeps the v1 phone pairing shape and refuses missing pieces', () => {
  const payload = JSON.parse(buildPairingPayload(BASE));
  assert.deepEqual(payload, {
    v: 1, n: 'shore-test', s: 's3cret', i: '10.88.88.2', p: 24, r: '192.168.1.20', rp: 8899,
    peers: ['tcp://1.2.3.4:11010'], e: '/an/abcdef123456',
  });
  assert.throws(() => buildPairingPayload({ ...BASE, shorePath: '' }), /dsh-an-shore/);
  assert.throws(() => buildPairingPayload({ ...BASE, lanIp: '' }), /局域网地址/);
  assert.equal(validShorePath('/an/abcdef'), true);
  assert.equal(validShorePath('/an/ab?x=1'), false);
  assert.equal(validShorePath('/an/../etc'), false);
});

test('normalizePeers trims, dedupes and rejects malformed lists', () => {
  assert.deepEqual(normalizePeers([' tcp://1.2.3.4:11010 ', '', 'tcp://1.2.3.4:11010', 'udp://example.com:11010']), ['tcp://1.2.3.4:11010', 'udp://example.com:11010']);
  assert.throws(() => normalizePeers(['not a peer']), /格式不对/);
  assert.throws(() => normalizePeers([]), /至少保留一个/);
  assert.throws(() => normalizePeers('tcp://1.2.3.4:11010'), /必须是数组/);
  assert.throws(() => normalizePeers(Array.from({ length: 9 }, (_, i) => `tcp://10.0.0.${i + 1}:11010`)), /最多 8 个/);
});

test('parsePeerStatus reads the easytier-cli peer table for the phone node', () => {
  const table = [
    '| ipv4 | hostname | cost | lat(ms) | loss | rx | tx | tunnel | NAT | version |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 10.88.88.1/24 | shore-pc | Local | - | - | - | - | - | Symmetric | 2.7.2 |',
    '| 10.88.88.2/24 | shore-phone | p2p | 21.50 | 0.0% | 1.2 kB | 2.0 kB | udp6 | Symmetric | 2.7.2 |',
  ].join('\n');
  const p2p = parsePeerStatus(table, '10.88.88.2', 24);
  assert.equal(p2p.connected, true);
  assert.equal(p2p.p2p, true);
  assert.equal(p2p.tunnel, 'udp6');
  assert.match(p2p.status, /手机已直连 · udp6 · 21\.50 ms/);

  const relay = parsePeerStatus('| 10.88.88.2/24 | shore-phone | relay | 88 | 0.0% | 1 | 1 | tcp | Symmetric | 2.7.2 |', '10.88.88.2', 24);
  assert.equal(relay.connected, true);
  assert.equal(relay.p2p, false);
  assert.match(relay.status, /中继 relay/);

  const waiting = parsePeerStatus(table.split('\n').slice(0, 3).join('\n'), '10.88.88.2', 24);
  assert.equal(waiting.connected, false);
  assert.equal(waiting.status, '等待手机连接…');
});

test('readShoreSecret only takes dsh-an-shore own secret block', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-link-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'cordis.patch.yml'), [
    '- id: other-plugin',
    '  config:',
    "    secret: 'not-this-one'",
    '- id: dsh-an-shore',
    '  name: dsh-an-shore',
    '  config:',
    "    secret: 'abc123def456'",
    '- id: after-plugin',
    "  secret: 'nope'",
  ].join('\n'));
  assert.equal(readShoreSecret(dir), 'abc123def456');
  assert.equal(readShoreSecret(join(dir, 'missing')), '');
});

test('phoneLinkRoute rejects cross-site requests and hides unknown subpaths', async () => {
  const status: PhoneLinkStatus = { ok: true, available: true, core: true, connected: false, p2p: false, attached: false, status: '等待手机连接…', time: '00:00:00' };
  const pairing: PhoneLinkPairing = { ok: true, payload: '{"v":1}', qr: 'data:image/gif;base64,AAAA', qrError: '', peers: [], networkName: 'n', host: '192.168.1.2', port: 8899, phoneIp: '10.88.88.2/24', status };
  const host: PhoneLinkHost = {
    available: () => true, boot() {}, dispose: async () => {},
    status: async () => status, pairing: async () => pairing, reconnect: async () => status, regenerate: async () => pairing, setPeers: async () => pairing,
  };
  const route = phoneLinkRoute('/dsh-world/worlds/default', ['dsh.lan'], host);
  assert.equal(route.path, '/dsh-world/worlds/default/phone-link');

  async function call(req: { method: string; url: string; headers?: Record<string, string>; body?: string }) {
    let status = 0, text = '';
    const res = { writeHead(code: number) { status = code; }, end(chunk?: string | Buffer) { text += chunk ? String(chunk) : ''; } };
    const stream = Object.assign(Readable.from(req.body === undefined ? [] : [Buffer.from(req.body)]), { method: req.method, url: req.url, headers: { host: 'dsh.lan', ...(req.headers ?? {}) } });
    await route.handler(stream as never, res as never);
    return { status, text };
  }

  const blocked = await call({ method: 'GET', url: route.path + '/status', headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(blocked.status, 403);
  const missing = await call({ method: 'GET', url: route.path + '/nope' });
  assert.equal(missing.status, 404);
  const ok = await call({ method: 'GET', url: route.path + '/status' });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.text), status);
  const postMissing = await call({ method: 'POST', url: route.path + '/status', body: '{}' });
  assert.equal(postMissing.status, 404);
});
