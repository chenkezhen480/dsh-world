import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';
import { privateMemoryAccess } from 'dsh-world-core/internal/console/memoryAccess';

const request = (headers: IncomingMessage['headers'] = { host: 'localhost' }, localAddress = '::1', remoteAddress = '::1') =>
  ({ headers, socket: { localAddress, remoteAddress } }) as IncomingMessage;

test('memory uses DSH owner admission on modern hosts, without a loopback bypass', () => {
  const local = request();
  let decision: object = { rejection: 401 };
  const access = privateMemoryAccess(() => ({ admit(req: IncomingMessage) { assert.equal(req, local); return decision; } }));
  assert.equal(access(local)?.status, 401);
  decision = { peer: { principal: { kind: 'guest' } } };
  assert.equal(access(local)?.status, 403);
  decision = { peer: { principal: { kind: 'owner' } } };
  assert.equal(access(local), undefined);
});

test('memory honors an already-admitted host peer before calling connection.admit', () => {
  const local = request();
  let calls = 0;
  const access = privateMemoryAccess(() => ({ admit() { calls += 1; throw new Error('unexpected admit call'); } }));
  assert.equal(access(local, { principal: { kind: 'owner' } }), undefined);
  assert.equal(access(local, { principal: { kind: 'guest' } })?.status, 403);
  assert.equal(access(local, {})?.status, 403);
  assert.equal(calls, 0);
});

test('old hosts without admission can read memory on direct loopback only', () => {
  const access = privateMemoryAccess();
  assert.equal(access(request()), undefined);
  assert.equal(access(request({ host: '127.0.0.1:3080' }, '127.0.0.1', '::ffff:127.0.0.1')), undefined);
  assert.equal(access(request({ host: 'localhost', forwarded: 'present' }))?.status, 403);
  assert.equal(access(request({ host: 'localhost', 'x-forwarded-for': 'present' }))?.status, 403);
  assert.equal(access(request({ host: 'local.example' }))?.status, 403);
  assert.equal(access(request({ host: 'localhost' }, '10.0.0.2', '10.0.0.3'))?.status, 403);
});
