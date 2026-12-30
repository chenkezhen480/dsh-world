import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = fileURLToPath(new URL('../packages/dsh-world-room/', import.meta.url));
const read = (rel: string) => readFileSync(join(PKG, rel), 'utf8');

test('the album bridge now opens the handbook, phone and vault instead of the retired shelf UI', () => {
  const src = read('js/album-bridge.js');
  assert.match(src, /import \{ openHandbook, closeHandbook \} from '\.\/handbook-bridge\.js';/);
  assert.match(src, /import \{ openPhone, closePhone, getPhoneState \} from '\.\/phone-shell\.js';/);
  assert.match(src, /import \{ openVault, closeVault, isVaultOpen \} from '\.\/vault\.js';/);
  assert.match(src, /openHandbook\(\{ book: 'gallery' \}\)/, 'the picture frame opens the gallery book directly');
  assert.match(src, /openHandbook\(\)/);
  assert.match(src, /openPhone\(\)/);
  assert.match(src, /openVault\(\)/);
  assert.doesNotMatch(src, /art-reasons|shelf-data|shelf\.js|archive-quick|initShelf|openBookById/, 'no private/old shelf modules are imported or called');
  // The js/ shim must stay a shim; the package-root bridge is the implementation (a shim there would loop).
  assert.match(read('js/handbook-bridge.js'), /export \* from '\.\.\/handbook-bridge\.js';/);
  assert.ok(read('js/handbook-bridge.js').length < 400);
  assert.ok(read('handbook-bridge.js').length > 10_000, 'the package-root handbook-bridge.js is the implementation');
  assert.match(read('handbook-bridge.js'), /export function openHandbook\(/);
  // The old private modules are gone; the vault placeholder replaces the old shelf vault view.
  for (const gone of ['js/art-reasons.js', 'js/shelf.js', 'js/shelf-data.js', 'js/archive-quick.js']) {
    assert.throws(() => read(gone), { code: 'ENOENT' }, gone);
  }
  assert.match(read('js/vault.js'), /保险箱，还没打开/);
  assert.match(read('js/panels.js'), /归档暂不可读/);
  assert.doesNotMatch(read('js/panels.js'), /2026-11|MONTH_FALLBACK|archive-quick\.js|\.\/archive/);
  // Full-room overlays share the host chat relief class and close one another when switching.
  for (const file of ['handbook-bridge.js', 'js/phone-shell.js', 'js/vault.js', 'js/panels.js']) {
    assert.match(read(file), /roomshelf-parent-open/, `${file} hides the host chat bar while open`);
  }
  assert.match(read('handbook-bridge.js'), /dsh-handbook:close/);
  assert.match(read('handbook-bridge.js'), /setParentRelief\(true\)/);
  assert.match(read('handbook-bridge.js'), /setParentRelief\(false\)/);
  assert.match(read('js/panels.js'), /closeOtherLayers\(\)/);
  assert.match(read('js/panels.js'), /dsh-handbook:close/);
});

test('vault and handbook bridge load safely in Node and expose their small public API', async () => {
  // @ts-expect-error plain browser module, no types
  const vault = await import('../packages/dsh-world-room/js/vault.js');
  assert.deepEqual(Object.keys(vault).sort(), ['closeVault', 'getVaultState', 'isVaultOpen', 'openVault']);
  assert.equal(vault.openVault(), false, 'no DOM: opening is a safe no-op');
  assert.equal(vault.isVaultOpen(), false);
  assert.deepEqual(vault.getVaultState(), { open: false, lastReason: '' });
  assert.doesNotThrow(() => vault.closeVault());
  assert.equal(vault.isVaultOpen(), false);

  // @ts-expect-error plain browser module, no types
  const handbook = await import('../packages/dsh-world-room/handbook-bridge.js');
  assert.equal(typeof handbook.openHandbook, 'function');
  assert.equal(typeof handbook.closeHandbook, 'function');
  assert.equal(typeof handbook.isHandbookOpen, 'function');
  assert.equal(handbook.isHandbookOpen(), false);
  assert.doesNotThrow(() => handbook.closeHandbook());
});
