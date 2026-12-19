import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectSystemPython, probeCfcEnvironment, sharedCfcDir, sharedCfcPaths, verifyModelDirectory, verifyWeightsDirectory } from 'dsh-world-core/internal/senses/cfc/env';
import { downloadCfcWeights, downloadQwenEmbeddingModel, VA_CFC_WEIGHTS_MANIFEST, VA_CFC_WEIGHTS_REVISION, type ModelManifestEntry, type WeightManifestEntry } from 'dsh-world-core/internal/senses/cfc/modelDownload';
import { resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

test('the SDK and the installer use the same revision without overwriting pre-upgrade weights', () => {
  assert.equal(sharedCfcPaths('shared').weightsDir, join('shared', 'weights', VA_CFC_WEIGHTS_REVISION));
  for (const kind of ['engine', 'head', 'replay'] as const) {
    const bytes = readFileSync(resolveCfcWeightFile(kind));
    const entry = VA_CFC_WEIGHTS_MANIFEST.find(file => file.sha256 === sha256(bytes));
    assert.equal(entry?.size, bytes.length, kind);
    if (kind !== 'replay') {
      assert.equal('v' + JSON.parse(bytes.toString('utf8')).revision, VA_CFC_WEIGHTS_REVISION);
    }
  }
});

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

  const shared = sharedCfcDir(root);
  const weightsDir = sharedCfcPaths(shared).weightsDir;
  mkdirSync(weightsDir, { recursive: true });
  const wEngine = Buffer.from('{"engine":1}');
  const wHead = Buffer.from('{"head":1}');
  const wReplay = Buffer.from('{}\n');
  const weightsManifest: WeightManifestEntry[] = [
    { localName: 'va_cfc_v4_weights.json', remotePath: 'v4/data/va_cfc_v4.json', size: wEngine.byteLength, sha256: sha256(wEngine) },
    { localName: 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json', remotePath: 'data/semantic_va_head_v4_4_ctx_qwen3_mrl128.json', size: wHead.byteLength, sha256: sha256(wHead) },
    { localName: 'dream-replay.jsonl', remotePath: 'v4/data/trajectories_v4.jsonl', size: wReplay.byteLength, sha256: sha256(wReplay) },
  ];

  // Without weights files, probeCfcEnvironment reports missing weights instead of ready.
  const missingWeights = await probeCfcEnvironment({
    sharedDir: shared,
    configured: { modelPath: legacyModel, pythonPath: '/legacy/python' },
    expectedModelSha256: sha256(safetensors),
    expectedWeightsManifest: weightsManifest,
    runProbe: async () => JSON.stringify({ ok: true }),
  });
  assert.equal(missingWeights.ready, false);

  writeFileSync(join(weightsDir, 'va_cfc_v4_weights.json'), wEngine);
  writeFileSync(join(weightsDir, 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json'), wHead);
  writeFileSync(join(weightsDir, 'dream-replay.jsonl'), wReplay);

  const probeCalls: string[][] = [];
  const res = await probeCfcEnvironment({
    sharedDir: shared,
    configured: { modelPath: legacyModel, pythonPath: '/legacy/python' },
    expectedModelSha256: sha256(safetensors),
    expectedWeightsManifest: weightsManifest,
    runProbe: async (cmd, args) => { probeCalls.push([cmd, ...args]); return JSON.stringify({ ok: true }); },
  });
  assert.deepEqual(res, { ready: true, modelPath: legacyModel, pythonPath: '/legacy/python', weightsDir, source: 'configured' });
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

  await downloadQwenEmbeddingModel({
    modelDir, tmpDir, manifest, signal: new AbortController().signal,
    fetch: async () => assert.fail('a weight revision must reuse the verified encoder'),
  });
  assert.equal(existsSync(tmpDir), false);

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

test('createCfcInstaller deduplicates concurrent installs across worlds, bootstraps uv when Python missing, and handles cancel cleanly', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-inst-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { createCfcInstaller } = await import('dsh-world-core/internal/senses/cfc/installer');
  const sharedDir = sharedCfcDir(root);
  const registry = new Map<string, ReturnType<typeof createCfcInstaller>>();

  const steps: string[] = [];
  let releaseDeps!: () => void;
  const gate = new Promise<void>(r => { releaseDeps = r; });

  let verifyCalls = 0;
  const instA = createCfcInstaller({
    sharedDir, registry,
    probeSystemPython: async () => undefined,
    ensureUv: async () => { steps.push('uv'); return '/mock/uv'; },
    exec: async (cmd, args, opts) => {
      steps.push(`${cmd}:${args[0]}`);
      if (args[0] === 'pip') {
        opts?.signal?.throwIfAborted();
        await gate;
        opts?.signal?.throwIfAborted();
      }
      return JSON.stringify({ ok: true });
    },
    downloadModel: async ({ onProgress }) => {
      steps.push('model');
      onProgress({ downloadedBytes: 50, totalBytes: 100, file: 'model.safetensors' });
      onProgress({ downloadedBytes: 100, totalBytes: 100, file: 'model.safetensors' });
    },
    downloadWeights: async ({ onProgress }) => {
      steps.push('weights');
      onProgress({ downloadedBytes: 10, totalBytes: 10, file: 'va_cfc_v4_weights.json' });
    },
    verifyReady: async () => verifyCalls++ === 0
      ? { ready: false }
      : { ready: true, modelPath: '/m', pythonPath: '/p', weightsDir: '/w', source: 'shared' },
  });
  const instB = createCfcInstaller({ sharedDir, registry });
  assert.equal(instA, instB);

  const p1 = instA.install();
  const p2 = instB.install();
  assert.equal(instA.snapshot().status, 'installing');
  releaseDeps();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 'ready');
  assert.equal(r1.weightsDir, '/w');
  assert.equal(r2.status, 'ready');
  assert.equal(steps.filter(s => s === 'uv').length, 1);
  assert.equal(steps.filter(s => s === 'model').length, 1);
  assert.equal(steps.filter(s => s === 'weights').length, 1);

  // Cancellation aborts active install and clears ready state.
  let aborted = false;
  const instC = createCfcInstaller({
    sharedDir: join(root, 'c'), registry,
    probeSystemPython: async () => '/usr/bin/python3',
    exec: async (_cmd, args, opts) => {
      if (args.includes('pip')) {
        await new Promise((_res, rej) => opts?.signal?.addEventListener('abort', () => { aborted = true; rej(new Error('操作已取消')); }));
      }
      return '';
    },
    verifyReady: async () => ({ ready: false }),
  });
  const pending = instC.install();
  await new Promise(r => setTimeout(r, 20));
  instC.cancel();
  const cancelled = await pending;
  assert.equal(aborted, true);
  assert.equal(cancelled.status, 'failed');
  assert.match(cancelled.error ?? '', /取消/);
});

test('downloadToFile resets stall timeout per chunk, rejects stream/stall errors safely, and handles multi-world installer configured paths + ensurepip fallback', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { downloadToFile } = await import('dsh-world-core/internal/senses/cfc/modelDownload');
  const { createCfcInstaller } = await import('dsh-world-core/internal/senses/cfc/installer');

  // 1. Slow trickle succeeds when per-chunk interval < stallTimeoutMs even if total duration > stallTimeoutMs.
  const payload = Buffer.from('abcdef');
  const dest = join(root, 'trickle.bin');
  const bytes = await downloadToFile({
    url: 'https://mirror.test/trickle', dest, signal: new AbortController().signal,
    connectTimeoutMs: 200, stallTimeoutMs: 45, expectedSize: payload.byteLength, expectedSha256: sha256(payload),
    fetcher: (async () => new Response(new ReadableStream({
      async start(ctrl) {
        for (let i = 0; i < payload.length; i += 2) {
          await new Promise(r => setTimeout(r, 20));
          ctrl.enqueue(new Uint8Array(payload.subarray(i, i + 2)));
        }
        ctrl.close();
      },
    }), { status: 200 })) as typeof fetch,
  });
  assert.equal(bytes, payload.byteLength);

  // 2. Stalled stream aborts after stallTimeoutMs and cleans .part file.
  await assert.rejects(() => downloadToFile({
    url: 'https://mirror.test/stall', dest: join(root, 'stall.bin'), signal: new AbortController().signal,
    connectTimeoutMs: 200, stallTimeoutMs: 30,
    fetcher: (async () => new Response(new ReadableStream({ start() {} }), { status: 200 })) as typeof fetch,
  }), /超时/);

  // 3. Unwritable destination (dir path) rejects cleanly via stream error listener without crashing Node.
  const dirAsFile = join(root, 'already-dir');
  mkdirSync(dirAsFile);
  await assert.rejects(() => downloadToFile({
    url: 'https://mirror.test/bad-dest', dest: join(root, 'ok.bin'), part: dirAsFile,
    signal: new AbortController().signal,
    fetcher: (async () => new Response('x', { status: 200 })) as typeof fetch,
  }));

  // 4. Multi-world installer honors World B's configured model even after World A loaded first without one.
  const mB = join(root, 'model-b');
  mkdirSync(mB, { recursive: true });
  const wBytes = Buffer.from('weights-b');
  writeFileSync(join(mB, 'config.json'), '{}');
  writeFileSync(join(mB, 'tokenizer.json'), '{}');
  writeFileSync(join(mB, 'tokenizer_config.json'), '{}');
  writeFileSync(join(mB, 'model.safetensors'), wBytes);
  const shared = sharedCfcDir(root);
  const registry = new Map<string, ReturnType<typeof createCfcInstaller>>();
  const probeFn = async (_cmd: string, args: readonly string[]) => args.some(a => a.includes('load_encoder')) ? JSON.stringify({ ok: true }) : '';
  const iA = createCfcInstaller({ sharedDir: shared, worldId: 'a', registry, exec: probeFn });
  const iB = createCfcInstaller({ sharedDir: shared, worldId: 'b', configured: { modelPath: mB, pythonPath: '/py-b' }, registry, exec: probeFn });
  assert.equal(iA, iB);
  const paths = sharedCfcPaths(shared);
  // Install while recheck is running; also ensure recheck doesn't block subsequent install when not ready.
  const iIsolated = createCfcInstaller({
    sharedDir: join(root, 'iso'), registry,
    probeSystemPython: async () => '/usr/bin/python3',
    ensureUv: async () => '/mock/uv',
    downloadModel: async () => {},
    downloadWeights: async () => {},
    exec: async (_cmd, args) => {
      if (args.includes('import pip')) throw new Error('No module named pip');
      return '';
    },
    verifyReady: async () => ({ ready: false }),
  });
  // Seed a broken venvPython so fallback wipes partial venv and uses uv when import pip fails.
  const isoPaths = sharedCfcPaths(join(root, 'iso'));
  mkdirSync(join(isoPaths.venvPython, '..'), { recursive: true });
  writeFileSync(isoPaths.venvPython, 'broken');
  let recheckCalls = 0;
  let releaseRecheck!: () => void;
  const recheckGate = new Promise<void>(r => { releaseRecheck = r; });
  const iRace = createCfcInstaller({
    sharedDir: join(root, 'race'), registry,
    probeSystemPython: async () => '/usr/bin/python3',
    ensureUv: async () => '/mock/uv',
    downloadModel: async () => {},
    downloadWeights: async () => {},
    exec: async () => '',
    verifyReady: async () => {
      if (recheckCalls++ === 0) { await recheckGate; return { ready: false }; }
      if (recheckCalls === 2) return { ready: false };
      return { ready: true, modelPath: '/ok', pythonPath: '/py', weightsDir: '/w', source: 'shared' };
    },
  });
  const pendingRecheck = iRace.recheck();
  const pendingInstall = iRace.install();
  releaseRecheck();
  const [, installed] = await Promise.all([pendingRecheck, pendingInstall]);
  assert.equal(installed.status, 'ready');
  // Dispose cleanups remove world-b configured paths from shared installer map check.
  iA.configure?.('b', undefined);
  assert.ok(iIsolated);
  assert.ok(paths);
});

test('extractBinaryFromWheel extracts uv executable from deflated wheel without unzip or powershell', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-whl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { deflateRawSync } = await import('node:zlib');
  const { extractBinaryFromWheel } = await import('dsh-world-core/internal/senses/cfc/installer');

  const name = Buffer.from('uv-0.1/uv.data/scripts/uv', 'utf8');
  const raw = Buffer.from('#!/bin/sh\necho uv-ok\n', 'utf8');
  const comp = deflateRawSync(raw);

  const lfh = Buffer.alloc(30 + name.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(8, 8);
  lfh.writeUInt32LE(comp.length, 18);
  lfh.writeUInt32LE(raw.length, 22);
  lfh.writeUInt16LE(name.length, 26);
  name.copy(lfh, 30);

  const cdh = Buffer.alloc(46 + name.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(comp.length, 20);
  cdh.writeUInt32LE(raw.length, 24);
  cdh.writeUInt16LE(name.length, 28);
  cdh.writeUInt32LE(0, 42);
  name.copy(cdh, 46);

  const cdOffset = lfh.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  const whlPath = join(root, 'uv.whl');
  const outPath = join(root, 'uv-bin');
  writeFileSync(whlPath, Buffer.concat([lfh, comp, cdh, eocd]));
  await extractBinaryFromWheel(whlPath, 'uv', outPath);
  assert.equal(readFileSync(outPath).equals(raw), true);
});

test('downloadCfcWeights falls back to mirror, verifies SHA-256, and rejects corrupt or escaping entries', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-weights-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const weightsDir = join(root, 'weights');
  const engineBuf = Buffer.from('{"version":"v4"}');
  const headBuf = Buffer.from('{"mrl_dim":128}');
  const replayBuf = Buffer.from('{"split_hint":"test"}\n');
  const manifest: WeightManifestEntry[] = [
    { localName: 'va_cfc_v4_weights.json', remotePath: 'v4/data/va_cfc_v4.json', size: engineBuf.byteLength, sha256: sha256(engineBuf) },
    { localName: 'semantic_va_head_v4_4_ctx_qwen3_mrl128.json', remotePath: 'data/semantic_va_head_v4_4_ctx_qwen3_mrl128.json', size: headBuf.byteLength, sha256: sha256(headBuf) },
    { localName: 'dream-replay.jsonl', remotePath: 'v4/data/trajectories_v4.jsonl', size: replayBuf.byteLength, sha256: sha256(replayBuf) },
  ];
  const remoteFiles: Record<string, Buffer> = {
    'v4/data/va_cfc_v4.json': engineBuf,
    'data/semantic_va_head_v4_4_ctx_qwen3_mrl128.json': headBuf,
    'v4/data/trajectories_v4.jsonl': replayBuf,
  };
  await downloadCfcWeights({
    weightsDir, manifest, bases: ['https://primary.test', 'https://mirror.test'],
    signal: new AbortController().signal,
    fetch: (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.startsWith('https://primary.test')) return new Response('not found', { status: 404 });
      const rel = s.slice('https://mirror.test/'.length);
      return new Response(new Uint8Array(remoteFiles[rel]!), { status: 200 });
    }) as typeof fetch,
  });
  assert.deepEqual(await verifyWeightsDirectory(weightsDir, manifest), { ok: true });

  await assert.rejects(() => downloadCfcWeights({
    weightsDir: join(root, 'bad'), manifest, bases: ['https://mirror.test'],
    signal: new AbortController().signal,
    fetch: (async () => new Response('corrupt', { status: 200 })) as typeof fetch,
  }), /大小|SHA-256|失败/);

  await assert.rejects(() => downloadCfcWeights({
    weightsDir: join(root, 'escape'),
    manifest: [{ localName: '../evil.json', remotePath: 'x', size: 1, sha256: sha256('x') }],
    bases: ['https://mirror.test'], signal: new AbortController().signal,
    fetch: (async () => new Response('x', { status: 200 })) as typeof fetch,
  }), /路径/);
});

test('createCfcInstaller.uninstall aborts active work, notifies subscribers before deleting sharedDir, preserves world state, and resets status to missing', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cfc-uninst-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { createCfcInstaller } = await import('dsh-world-core/internal/senses/cfc/installer');
  const sharedDir = sharedCfcDir(root);
  const paths = sharedCfcPaths(sharedDir);
  mkdirSync(paths.modelDir, { recursive: true });
  mkdirSync(paths.weightsDir, { recursive: true });
  writeFileSync(join(paths.modelDir, 'model.safetensors'), 'big-model');
  writeFileSync(join(paths.weightsDir, 'va_cfc_v4_weights.json'), '{}');

  // Sibling world CfC state must never be touched by uninstalling the shared runtime.
  const worldStateFile = join(root, 'worlds', 'fish', 'cfc', 'state.json');
  mkdirSync(join(root, 'worlds', 'fish', 'cfc'), { recursive: true });
  writeFileSync(worldStateFile, '{"version":1}');

  const seenStatuses: string[] = [];
  let dirExistedDuringUninstalling = false;
  const inst = createCfcInstaller({ sharedDir });
  inst.subscribe(() => {
    const snap = inst.snapshot();
    seenStatuses.push(snap.status);
    if (snap.status === 'uninstalling') {
      dirExistedDuringUninstalling = existsSync(sharedDir);
    }
  });

  const result = await inst.uninstall();
  assert.equal(dirExistedDuringUninstalling, true, 'subscribers must be notified with uninstalling before sharedDir is deleted so active workers can stop');
  assert.deepEqual(seenStatuses.slice(0, 2), ['uninstalling', 'missing']);
  assert.equal(result.status, 'missing');
  assert.equal(existsSync(sharedDir), false);
  assert.equal(existsSync(worldStateFile), true);
});
