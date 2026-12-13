import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

test('QQ native transport needs no @snowluma/sdk dependency and installation needs no repair script', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.dependencies?.['@snowluma/sdk'], undefined);
  assert.equal(manifest.optionalDependencies?.['@snowluma/sdk'], undefined);
  assert.equal(manifest.peerDependencies?.['@snowluma/sdk'], undefined);
  assert.equal(manifest.devDependencies?.['@snowluma/sdk'], undefined);
  assert.equal(manifest.scripts.postinstall, undefined);
});

test('the plugin entry loads in a plain Node process with no SDK resolver or enabled QQ config', () => {
  execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', 'await import(process.argv[1])', new URL('../src/index.ts', import.meta.url).href], { stdio: 'pipe' });
});

test('an unavailable QQ SDK does not prevent loading the core entry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const loader = join(root, 'block-sdk.mjs');
  await writeFile(loader, "export async function resolve(specifier, context, nextResolve) { if (specifier === '@snowluma/sdk') throw new Error('SDK unavailable'); return nextResolve(specifier, context); }");
  execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--loader', pathToFileURL(loader).href, '--input-type=module', '-e', 'await import(process.argv[1])', new URL('../src/index.ts', import.meta.url).href], { stdio: 'pipe' });
});

test('the plugin entry loads when the host llm module has no lastAssistantStreamChunk export', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-entry-llm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const loader = join(root, 'without-stream-helper.mjs');
  const target = import.meta.resolve('@deepseek-ai/dsh-llm');
  const names = Object.keys(await import('@deepseek-ai/dsh-llm')).filter(name => name !== 'lastAssistantStreamChunk');
  const source = 'export { ' + names.join(', ') + ' } from ' + JSON.stringify(target);
  const url = 'data:text/javascript,' + encodeURIComponent(source);
  await writeFile(loader, 'export async function resolve(specifier, context, nextResolve) { if (specifier === "@deepseek-ai/dsh-llm") return { url: ' + JSON.stringify(url) + ', shortCircuit: true }; return nextResolve(specifier, context); }');
  execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--loader', pathToFileURL(loader).href, '--input-type=module', '-e', 'await import(process.argv[1])', new URL('../src/index.ts', import.meta.url).href], { stdio: 'pipe' });
});
