import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as plugin from 'dsh-world';

// check-package copies this probe into the temporary consumer before running it.
const directory = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
assert.ok(require.resolve('dsh-world/package.json').startsWith(join(directory, 'node_modules') + sep), 'dsh-world must come from the freshly installed package');
assert.equal(typeof plugin.apply, 'function');
const anModule = await import(new URL('./node_modules/dsh-world/src/ecosystem/an/index.js', import.meta.url));
assert.equal(typeof anModule.startManagedAn, 'function');
const updaterHelp = execFileSync(process.execPath, [join(directory, 'node_modules/dsh-world/scripts/update-world.mjs'), '--help'], { encoding: 'utf8' });
assert.match(updaterHelp, /--profile/);
// Packed dsh-world must not bundle VA-CfC weights; verify clean error without weights and full SDK with external weights.
const { createCfcSdk } = await import(new URL('./node_modules/dsh-world/lib/cfc/sdk.js', import.meta.url));
const { existsSync } = await import('node:fs');
const savedWeightsEnv = process.env.DSH_CFC_WEIGHTS_DIR;
const savedDshHome = process.env.DSH_HOME;
process.env.DSH_CFC_WEIGHTS_DIR = '';
process.env.DSH_HOME = join(directory, '.empty-dsh-home');
try {
  assert.throws(() => createCfcSdk(['00:00', '07:00']), /找不到 VA-CfC 权重文件/);
} finally {
  if (savedWeightsEnv === undefined) delete process.env.DSH_CFC_WEIGHTS_DIR;
  else process.env.DSH_CFC_WEIGHTS_DIR = savedWeightsEnv;
  if (savedDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedDshHome;
}
const externalDir = process.env.DSH_SMOKE_EXTERNAL_WEIGHTS;
if (externalDir && existsSync(externalDir)) {
  const cfc = createCfcSdk(['00:00', '07:00'], undefined, externalDir);
  cfc.engine.onEvent({ type: 'self_emotional_hook', ts: '2026-12-14T15:00:00+08:00' });
  assert.equal(cfc.engine.probe('2026-12-14T15:15:00+08:00').action, 'followup');
  cfc.engine.onEvent({ type: 'partner_reply', ts: '2026-12-14T15:20:00+08:00' });
  assert.equal(cfc.engine.probe('2026-12-14T18:20:00+08:00').action, 'reflection');
  assert.equal(cfc.dimension, 128);
  assert.ok(Number.isFinite(cfc.head.predictVA(new Array(cfc.dimension).fill(1)).pulse_v));
}
const { createBridge } = await import(new URL('./node_modules/dsh-world/lib/ecosystem/qq-native/onebot.js', import.meta.url));
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
const bridge = createBridge({ wsUrl: `ws://127.0.0.1:${server.address().port}` });
try {
  await bridge.start();
  assert.equal(bridge.getState(), 'online');
} finally {
  await bridge.stop();
  await new Promise(resolve => server.close(resolve));
}
process.stdout.write('Packed plugin entry, CfC weights and native OneBot QQ connection passed without external QQ SDK.\n');
