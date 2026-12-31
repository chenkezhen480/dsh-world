// tests/desktopLive.test.ts
// On the real desktop: set DSH_WORLD_DESKTOP_TEST=1. Read-only check of the trimmed Windows helper (windows, cursor, screen).
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Faults } from 'dsh-world-core/internal/faults';
import { createDesktopDriver } from '../src/ecosystem/computer/desktop/driver.ts';

const live = { skip: !process.env.DSH_WORLD_DESKTOP_TEST || process.platform !== 'win32' };

test('Windows helper lists windows, reads cursor, and captures the screen without touching input', live, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-win-live-'));
  const faults = new Faults();
  const driver = createDesktopDriver({ faults });
  t.after(() => { driver.stop(); rmSync(dir, { recursive: true, force: true }); });
  const listed = await driver.call('windows');
  assert.ok(Array.isArray(listed.windows));
  const cursor = await driver.call('cursor');
  assert.ok(Array.isArray(cursor.cursor) && cursor.cursor.length === 2);
  const file = join(dir, 'screen.png');
  const shot = await driver.call('screen', { file, edge: 1280, grow: 1, x: 0, y: 0, w: 0, h: 0, marks: [] });
  assert.ok(Number(shot.width) > 0 && Number(shot.height) > 0);
  assert.ok(readFileSync(file).length > 10_000);
  assert.deepEqual(faults.list(), []);
});
