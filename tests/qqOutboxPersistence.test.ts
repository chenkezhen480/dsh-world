import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOutbox } from '../src/ecosystem/qq-native/outbox.ts';

test('a persisted QQ retry waits for a durable dequeue before sending', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = mkdtempSync(join(tmpdir(), 'qq-outbox-durable-dequeue-'));
  const file = join(dir, 'outbox.json'), backup = join(dir, 'old.json');
  const delivered: string[] = [];
  let offline = true;
  const outbox = createOutbox<string>({
    file, intervalMs: 100,
    send: async item => {
      if (offline) throw new Error('transport offline');
      delivered.push(item);
    },
    dropped: () => assert.fail('a transient persistence error must not drop the message'),
  });
  t.after(() => { outbox.stop(); rmSync(dir, { recursive: true, force: true }); });
  outbox.start();
  assert.equal(await outbox.send('queued'), false);
  assert.equal(outbox.size, 1);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1);

  // Block the atomic rename while retaining the last durable snapshot.
  renameSync(file, backup);
  mkdirSync(file);
  offline = false;
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(delivered.length, 0, 'do not send while the stale on-disk record can be restored');
  assert.equal(outbox.size, 1);

  rmSync(file, { recursive: true });
  renameSync(backup, file);
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.deepEqual(delivered, ['queued']);
  assert.equal(outbox.size, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), []);

  // A replacement sender must not resurrect the message already delivered.
  outbox.stop();
  const replacement = createOutbox<string>({
    file, intervalMs: 100,
    send: async item => { delivered.push(item); },
    dropped: () => assert.fail('nothing should remain'),
  });
  replacement.start();
  t.mock.timers.tick(100);
  await Promise.resolve();
  replacement.stop();
  assert.deepEqual(delivered, ['queued']);
});
