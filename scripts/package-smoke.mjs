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
const updaterHelp = execFileSync(process.execPath, [join(directory, 'node_modules/dsh-world/scripts/update-world.mjs'), '--help'], { encoding: 'utf8' });
assert.match(updaterHelp, /--profile/);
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
process.stdout.write('Packed plugin entry and native OneBot QQ connection passed without external QQ SDK.\n');
