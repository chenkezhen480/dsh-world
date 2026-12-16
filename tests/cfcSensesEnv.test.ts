import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectSystemPython, probeCfcEnvironment, sharedCfcDir, sharedCfcPaths, verifyModelDirectory } from '../src/senses/cfc/env.ts';
import { downloadQwenEmbeddingModel, type ModelManifestEntry } from '../src/senses/cfc/modelDownload.ts';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

test('probeCfcEnvironment reuses valid legacy configured paths before downloading into shared dir', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const legacyModel = join(root, 'legacy-model');
  mkdirSync(legacyModel, { recursive: true });
  const safetensors = Buffer.from('fake-safetensors');
  writeFileSync(join(legacyModel, 'config.json'), '{}');
  writeFileSync(join(legacyModel, 'tokenizer.json'), '{}');
  writeFileSync(join(legacyModel, 'tokenizer_config.json'), '{}');
  writeFileSync(join(legacyModel, 'model.safetensors'), safetensors);

  const probeCalls: string[][] = [];
  const res = await probeCfcEnvironment({
    sharedDir: sharedCfcDir(root),
    configured: { modelPath: legacyModel, pythonPath: '/legacy/python' },
    expectedModelSha256: sha256(safetensors),
    runProbe: async (cmd, args) => { probeCalls.push([cmd, ...args]); return JSON.stringify({ ok: true }); },
  });
  assert.deepEqual(res, { ready: true, modelPath: legacyModel, pythonPath: '/legacy/python', source: 'configured' });
  assert.equal(probeCalls[0]?.[0], '/legacy/python');
});

test('detectSystemPython selects first usable Python 3.10-3.13 interpreter', async () => {
  const seen: string[] = [];
  const python = await detectSystemPython(async (cmd, args) => {
    seen.push(`${cmd}:${args.join(' ')}`);
    if (cmd === 'py') throw new Error('missing');
    if (cmd === 'python') return JSON.stringify({ major: 3, minor: 9, venv: true, exe: '/old/py' });
    if (cmd === 'python3') return JSON.stringify({ major: 3, minor: 11, venv: true, exe: '/usr/bin/python3.11' });
    throw new Error('unexpected');
  }, ['py', 'python', 'python3']);
  assert.equal(python, '/usr/bin/python3.11');
  assert.equal(seen.length, 3);
});

test('downloadQwenEmbeddingModel falls back to mirror, verifies SHA-256, rejects corrupt downloads, and promotes atomically', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-dl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const modelDir = join(root, 'model');
  const tmpDir = join(root, 'model.tmp');
  const cfg = Buffer.from('{"model_type":"qwen3"}');
  const tok = Buffer.from('{"tok":1}');
  const tcfg = Buffer.from('{}');
  const weights = Buffer.from('valid-model-weights-bytes');
  const manifest: ModelManifestEntry[] = [
    { path: 'config.json', size: cfg.byteLength, sha256: sha256(cfg) },
    { path: 'tokenizer.json', size: tok.byteLength, sha256: sha256(tok) },
    { path: 'tokenizer_config.json', size: tcfg.byteLength, sha256: sha256(tcfg) },
    { path: 'model.safetensors', size: weights.byteLength, sha256: sha256(weights) },
  ];
  const files: Record<string, Buffer> = {
    'config.json': cfg, 'tokenizer.json': tok, 'tokenizer_config.json': tcfg, 'model.safetensors': weights,
  };
  const progress: number[] = [];
  await downloadQwenEmbeddingModel({
    modelDir, tmpDir, manifest, hosts: ['https://primary.test', 'https://mirror.test'],
    signal: new AbortController().signal,
    onProgress: p => progress.push(p.downloadedBytes),
    fetch: (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.startsWith('https://primary.test')) throw new Error('network timeout');
      const name = s.split('/resolve/')[1]!.split('/').slice(1).join('/');
      return new Response(new Uint8Array(files[name]!), { status: 200, headers: { 'content-length': String(files[name]!.byteLength) } });
    }) as typeof fetch,
  });
  assert.equal(existsSync(tmpDir), false);
  assert.equal(readFileSync(join(modelDir, 'model.safetensors')).equals(weights), true);
  assert.equal(progress.at(-1), cfg.byteLength + tok.byteLength + tcfg.byteLength + weights.byteLength);
  assert.deepEqual(await verifyModelDirectory(modelDir, sha256(weights)), { ok: true });

  // Corrupt SHA-256 on retry must fail and never promote into modelDir2.
  const modelDir2 = join(root, 'model2'), tmpDir2 = join(root, 'model2.tmp');
  await assert.rejects(() => downloadQwenEmbeddingModel({
    modelDir: modelDir2, tmpDir: tmpDir2, manifest, hosts: ['https://mirror.test'],
    signal: new AbortController().signal,
    fetch: (async (url: string | URL | Request) => {
      const name = String(url).split('/resolve/')[1]!.split('/').slice(1).join('/');
      const payload = name === 'model.safetensors' ? Buffer.from('corrupt-bytes-wrong-len!!') : files[name]!;
      return new Response(new Uint8Array(payload), { status: 200 });
    }) as typeof fetch,
  }), /校验|大小|SHA-256/i);
  assert.equal(existsSync(modelDir2), false);

  // Path traversal in manifest must be rejected before writing anything.
  await assert.rejects(() => downloadQwenEmbeddingModel({
    modelDir: join(root, 'model3'), tmpDir: join(root, 'model3.tmp'),
    manifest: [{ path: '../escape.txt', size: 1 }],
    hosts: ['https://mirror.test'], signal: new AbortController().signal,
    fetch: (async () => new Response('x', { status: 200 })) as typeof fetch,
  }), /路径/);
  assert.ok(sharedCfcPaths(sharedCfcDir(root)).venvPython);
});
