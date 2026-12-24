import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sharedCfcDir, sharedCfcPaths, verifyWeightsDirectory } from 'dsh-world-core/internal/senses/cfc/env';
import { downloadCfcWeights, VA_CFC_WEIGHTS_MANIFEST, VA_CFC_WEIGHTS_REVISION, type WeightManifestEntry } from 'dsh-world-core/internal/senses/cfc/modelDownload';
import { resolveCfcWeightFile } from 'dsh-world-core/internal/cfc/sdk';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

test('the SDK and the installer use the same revision without overwriting pre-upgrade weights', () => {
  assert.equal(sharedCfcPaths('shared').weightsDir, join('shared', 'weights', VA_CFC_WEIGHTS_REVISION));
  for (const kind of ['engine', 'replay'] as const) {
    const bytes = readFileSync(resolveCfcWeightFile(kind));
    const entry = VA_CFC_WEIGHTS_MANIFEST.find(file => file.sha256 === sha256(bytes));
    assert.equal(entry?.size, bytes.length, kind);
    if (kind !== 'replay') {
      assert.equal('v' + JSON.parse(bytes.toString('utf8')).revision, VA_CFC_WEIGHTS_REVISION);
    }
  }
});

test('createCfcInstaller deduplicates concurrent weights installs across worlds and handles cancel cleanly', async t => {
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
    downloadWeights: async ({ signal, onProgress }) => {
      steps.push('weights');
      await gate;
      signal.throwIfAborted();
      onProgress({ downloadedBytes: 10, totalBytes: 10, file: 'va_cfc_v4_weights.json' });
    },
    verifyWeights: async () => verifyCalls++ === 0
      ? { ready: false }
      : { ready: true, weightsDir: '/w', source: 'shared' },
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
  assert.equal(steps.filter(s => s === 'weights').length, 1);

  let aborted = false;
  const instC = createCfcInstaller({
    sharedDir: join(root, 'c'), registry,
    downloadWeights: async ({ signal }) => {
      await new Promise((_res, rej) => signal.addEventListener('abort', () => { aborted = true; rej(new Error('操作已取消')); }));
    },
    verifyWeights: async () => ({ ready: false }),
  });
  const pending = instC.install();
  await new Promise(r => setTimeout(r, 20));
  instC.cancel();
  const cancelled = await pending;
  assert.equal(aborted, true);
  assert.equal(cancelled.status, 'failed');
  assert.match(cancelled.error ?? '', /取消/);
});

test('downloadToFile resets stall timeout per chunk and rejects stream/stall errors safely', async t => {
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

  // 4. Install queued behind an in-flight recheck still runs when recheck returns not ready.
  let recheckCalls = 0;
  let releaseRecheck!: () => void;
  const recheckGate = new Promise<void>(r => { releaseRecheck = r; });
  const iRace = createCfcInstaller({
    sharedDir: join(root, 'race'),
    downloadWeights: async () => {},
    verifyWeights: async () => {
      if (recheckCalls++ === 0) { await recheckGate; return { ready: false }; }
      if (recheckCalls === 2) return { ready: false };
      return { ready: true, weightsDir: '/w', source: 'shared' };
    },
  });
  const pendingRecheck = iRace.recheck();
  const pendingInstall = iRace.install();
  releaseRecheck();
  const [, installed] = await Promise.all([pendingRecheck, pendingInstall]);
  assert.equal(installed.status, 'ready');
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
  const replayBuf = Buffer.from('{"split_hint":"test"}\n');
  const manifest: WeightManifestEntry[] = [
    { localName: 'va_cfc_v4_weights.json', remotePath: 'v4/data/va_cfc_v4.json', size: engineBuf.byteLength, sha256: sha256(engineBuf) },
    { localName: 'dream-replay.jsonl', remotePath: 'v4/data/trajectories_v4.jsonl', size: replayBuf.byteLength, sha256: sha256(replayBuf) },
  ];
  const remoteFiles: Record<string, Buffer> = {
    'v4/data/va_cfc_v4.json': engineBuf,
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
  const legacyModelDir = join(sharedDir, 'models', 'Qwen3-Embedding-0.6B');
  mkdirSync(legacyModelDir, { recursive: true });
  mkdirSync(paths.weightsDir, { recursive: true });
  writeFileSync(join(legacyModelDir, 'model.safetensors'), 'big-model');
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
