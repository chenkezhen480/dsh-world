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

test('hostContract exposes named record wrappers on DSH 0.2 without dsh-session-store', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-entry-02-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const loader = join(root, 'dsh02.mjs');
  const sessionUrl = 'data:text/javascript,' + encodeURIComponent(
    'export function appendPluginRecord(s, k, d) { return { via: "dsh-session", s, k, d }; }\n'
    + 'export function pluginRecordOf(e) { return { via: "dsh-session", e }; }\n',
  );
  await writeFile(loader, [
    'export async function resolve(specifier, context, nextResolve) {',
    '  if (specifier === "@deepseek-ai/dsh-session") return { url: ' + JSON.stringify(sessionUrl) + ', shortCircuit: true };',
    '  if (specifier === "@deepseek-ai/dsh-session-store") { const err = new Error("Cannot find package"); err.code = "ERR_MODULE_NOT_FOUND"; throw err; }',
    '  return nextResolve(specifier, context);',
    '}',
  ].join('\n'));
  const script = `
    import assert from 'node:assert/strict';
    const hc = await import(${JSON.stringify(new URL('../packages/core/src/hostContract.ts', import.meta.url).href)});
    assert.equal(typeof hc.appendPluginRecord, 'function');
    assert.equal(typeof hc.pluginRecordOf, 'function');
    assert.deepEqual(hc.appendPluginRecord('S', 'T', { a: 1 }), { via: 'dsh-session', s: 'S', k: 'T', d: { a: 1 } });
    assert.deepEqual(hc.pluginRecordOf('E'), { via: 'dsh-session', e: 'E' });
  `;
  execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--loader', pathToFileURL(loader).href, '--input-type=module', '-e', script], { stdio: 'pipe' });
});

test('hostContract resolves named record wrappers from dsh-session-store on DSH 0.3', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-entry-03-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const loader = join(root, 'dsh03.mjs');
  const sessionUrl = 'data:text/javascript,' + encodeURIComponent('export const SessionSeq = 0;\n');
  const storeUrl = 'data:text/javascript,' + encodeURIComponent(
    'export function appendPluginRecord(s, k, d) { return { via: "dsh-session-store", s, k, d }; }\n'
    + 'export function pluginRecordOf(e) { return { via: "dsh-session-store", e }; }\n',
  );
  await writeFile(loader, [
    'export async function resolve(specifier, context, nextResolve) {',
    '  if (specifier === "@deepseek-ai/dsh-session") return { url: ' + JSON.stringify(sessionUrl) + ', shortCircuit: true };',
    '  if (specifier === "@deepseek-ai/dsh-session-store") return { url: ' + JSON.stringify(storeUrl) + ', shortCircuit: true };',
    '  return nextResolve(specifier, context);',
    '}',
  ].join('\n'));
  const script = `
    import assert from 'node:assert/strict';
    const hc = await import(${JSON.stringify(new URL('../packages/core/src/hostContract.ts', import.meta.url).href)});
    assert.deepEqual(hc.appendPluginRecord('S', 'T', { b: 2 }), { via: 'dsh-session-store', s: 'S', k: 'T', d: { b: 2 } });
    assert.deepEqual(hc.pluginRecordOf('E'), { via: 'dsh-session-store', e: 'E' });
  `;
  execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--loader', pathToFileURL(loader).href, '--input-type=module', '-e', script], { stdio: 'pipe' });
});

test('hostContract refuses to degrade silently when neither session nor store provides record helpers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-entry-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const loader = join(root, 'missing.mjs');
  const emptyUrl = 'data:text/javascript,' + encodeURIComponent('export const ok = true;\n');
  await writeFile(loader, [
    'export async function resolve(specifier, context, nextResolve) {',
    '  if (specifier === "@deepseek-ai/dsh-session") return { url: ' + JSON.stringify(emptyUrl) + ', shortCircuit: true };',
    '  if (specifier === "@deepseek-ai/dsh-session-store") return { url: ' + JSON.stringify(emptyUrl) + ', shortCircuit: true };',
    '  return nextResolve(specifier, context);',
    '}',
  ].join('\n'));
  assert.throws(() => {
    execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--loader', pathToFileURL(loader).href, '--input-type=module', '-e', 'await import(process.argv[1])', new URL('../packages/core/src/hostContract.ts', import.meta.url).href], { stdio: 'pipe' });
  }, /host session record helpers/);
});
