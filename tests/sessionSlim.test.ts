import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { constants, zstdCompressSync } from 'node:zlib';
import { handleConsole, type ConsoleActions, type ConsoleSources } from '../src/console/routes.ts';
import { PERSONA_LAYERS, type Persona } from '../src/persona.ts';
import {
  analyzeSessionFile,
  createSessionSlimStore,
  discoverSessionLog,
  forEachJsonlLine,
  isSessionInWorld,
  listWorldSessions,
  readSessionHeader,
  resolveDshHomeDir,
  slimSessionFile,
  slimSessionFileAsync,
} from '../src/sessionSlim.ts';

const ZSTD_OPTS = {
  params: {
    [constants.ZSTD_c_compressionLevel]: 3,
    [constants.ZSTD_c_checksumFlag]: 1,
    [constants.ZSTD_c_contentSizeFlag]: 0,
  },
};

function writeZstdSession(filePath: string, lines: Record<string, unknown>[]): void {
  mkdirSync(join(filePath, '..'), { recursive: true });
  const frames: Buffer[] = [
    zstdCompressSync(Buffer.from(JSON.stringify(lines[0]) + '\n', 'utf8'), ZSTD_OPTS),
  ];
  for (let i = 1; i < lines.length; i += 4) {
    const chunk = lines.slice(i, i + 4).map(o => JSON.stringify(o)).join('\n') + '\n';
    frames.push(zstdCompressSync(Buffer.from(chunk, 'utf8'), ZSTD_OPTS));
  }
  writeFileSync(filePath, Buffer.concat(frames));
}

function buildSyntheticEvents(sessionId: string, cwd: string): Record<string, unknown>[] {
  const bigTools = Array.from({ length: 40 }, (_, i) => ({
    name: `tool_${i}`,
    description: 'x'.repeat(200),
    inputSchema: { type: 'object', properties: { a: { type: 'string' } } },
  }));
  const bigPrompt = [{ type: 'text', text: 'SYSTEM_PROMPT_' + 'p'.repeat(4000) }];
  let seq = 0;
  return [
    { type: 'session', version: 4, id: sessionId, createdAt: 1700000000000, cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'cordis' },
    { type: 'turn/start', seq: seq++, time: 1, data: { turn: 1 } },
    { type: 'step/start', seq: seq++, time: 2, data: { turn: 1, step: 1 } },
    { type: 'system/message', seq: seq++, time: 3, data: { turn: 1, step: 1, message: { role: 'system', content: bigPrompt, source: { kind: 'system-prompt' }, id: 'sys-1' } } },
    { type: 'request/header', seq: seq++, time: 4, data: { header: { config: { model: 'm1' }, tools: bigTools }, reason: 'turn' } },
    { type: 'developer/message', seq: seq++, time: 5, data: { headerSeq: 6 } },
    { type: 'user/message', seq: seq++, time: 6, data: { turn: 1, content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } } },
    { type: 'request/header', seq: seq++, time: 7, data: { header: { config: { model: 'm1' }, tools: bigTools }, reason: 'step' } },
    { type: 'system/message', seq: seq++, time: 8, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, data: { turn: 1, step: 1, message: { role: 'system', content: bigPrompt, source: { kind: 'system-prompt' }, id: 'sys-2' } } },
    { type: 'assistant/message', seq: seq++, time: 9, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] } } },
    { type: 'step/end', seq: seq++, time: 10, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: seq++, time: 11, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'compaction/summary', seq: seq++, time: 12, data: { summary: 'summary ok' } },
    { type: 'turn/start', seq: seq++, time: 13, data: { turn: 2 } },
    { type: 'step/start', seq: seq++, time: 14, data: { turn: 2, step: 1 } },
    { type: 'system/message', seq: seq++, time: 15, data: { turn: 2, step: 1, message: { role: 'system', content: bigPrompt, source: { kind: 'system-prompt' }, id: 'sys-3' } } },
    { type: 'request/header', seq: seq++, time: 16, data: { header: { config: { model: 'm1' }, tools: bigTools }, reason: 'turn' } },
    { type: 'assistant/message', seq: seq++, time: 17, data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'still here' }] } } },
    { type: 'step/end', seq: seq++, time: 18, data: { turn: 2, step: 1 } },
    { type: 'turn/end', seq: seq++, time: 19, data: { turn: 2, reason: { kind: 'completed' } } },
  ];
}

test('sessionSlim: cross-platform discovery and world boundary isolation', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-slim-scope-'));
  try {
    const dshHome = join(root, '.dsh');
    const profileDir = join(dshHome, 'profiles', 'custom');
    mkdirSync(profileDir, { recursive: true });
    assert.equal(resolveDshHomeDir({ profileDir }), dshHome);

    const roomDir = join(dshHome, 'worlds', 'myworld', 'room');
    const otherWorkspace = join(root, 'coding-project');
    const f1 = join(dshHome, 'sessions', '--Users-alice-room--', 'session-aaa111', 'session.v4.jsonl.zstd');
    const f2 = join(dshHome, 'sessions', 'custom-bucket', 'renamed-folder', 'session.v4.jsonl.zstd');
    const fOther = join(dshHome, 'sessions', '--coding-project--', 'session-ccc333', 'session.v4.jsonl.zstd');

    writeZstdSession(f1, buildSyntheticEvents('session-aaa111', roomDir));
    writeZstdSession(f2, buildSyntheticEvents('session-bbb222', roomDir));
    writeZstdSession(fOther, buildSyntheticEvents('session-ccc333', otherWorkspace));

    assert.equal(readSessionHeader(f2)?.id, 'session-bbb222');
    assert.equal(discoverSessionLog(dshHome, 'session-aaa111')?.filePath, f1);
    assert.equal(discoverSessionLog(dshHome, 'bbb222', { roomDir })?.filePath, f2);

    const inWorldList = listWorldSessions(dshHome, { roomDir, homeSessionId: 'session-bbb222' });
    assert.equal(inWorldList.length, 2);
    assert.equal(inWorldList[0]!.sessionId, 'session-bbb222');
    assert.equal(inWorldList[0]!.isHome, true);
    assert.equal(inWorldList.some(s => s.sessionId === 'session-ccc333'), false);

    assert.equal(isSessionInWorld(readSessionHeader(f1), 'session-aaa111', { roomDir, homeSessionId: 'session-bbb222' }), true);
    assert.equal(isSessionInWorld(readSessionHeader(fOther), 'session-ccc333', { roomDir, homeSessionId: 'session-bbb222' }), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sessionSlim: analyzeSessionFile, slimSessionFileAsync, slimSessionFile, and store', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-slim-exec-'));
  try {
    const logFile = join(root, 'session.v4.jsonl.zstd');
    const syncLog = join(root, 'session-sync.v4.jsonl.zstd');
    const backupDir = join(root, 'backups');
    const events = buildSyntheticEvents('session-test-1', root);
    writeZstdSession(logFile, events);
    writeZstdSession(syncLog, events);

    const before = await analyzeSessionFile(logFile, { sessionId: 'session-test-1' });
    assert.equal(before.canSlim, true);
    assert.equal(before.requestHeader.totalCount, 3);
    assert.equal(before.requestHeader.hollowableCount, 1);
    assert.equal(before.systemMessage.totalCount, 3);
    assert.equal(before.systemMessage.hollowableCount, 1);
    assert.ok(before.reclaimableUncompressedBytes > 10000);

    const res = await slimSessionFileAsync(logFile, {
      sessionId: 'session-test-1',
      backupDir,
      maxBackups: 1,
      force: true,
    });
    assert.equal(res.status, 'slimmed');
    assert.equal(res.hollowedRequestHeaders, 1);
    assert.equal(res.hollowedSystemMessages, 1);
    assert.ok(res.backupPath && existsSync(res.backupPath));
    assert.equal(readdirSync(backupDir).length, 1);

    const rows: { seq?: number; data?: Record<string, unknown> }[] = [];
    forEachJsonlLine(logFile, raw => rows.push(JSON.parse(raw.toString('utf8')) as { seq?: number; data?: Record<string, unknown> }));
    assert.equal(rows.length, 20);
    assert.equal(((rows.find(r => r.seq === 5)!.data as { content: { text: string }[] }).content[0]!).text, 'hello');
    assert.equal(((rows.find(r => r.seq === 8)!.data as { message: { content: { text: string }[] } }).message.content[0]!).text, 'hi there');
    assert.equal(((rows.find(r => r.seq === 16)!.data as { message: { content: { text: string }[] } }).message.content[0]!).text, 'still here');
    assert.ok(((rows.find(r => r.seq === 14)!.data as { message: { content: { text: string }[] } }).message.content[0]!).text.startsWith('SYSTEM_PROMPT_'));
    assert.ok('tools' in (rows.find(r => r.seq === 6)!.data as { header: Record<string, unknown> }).header);
    assert.ok('tools' in (rows.find(r => r.seq === 15)!.data as { header: Record<string, unknown> }).header);
    assert.equal('tools' in (rows.find(r => r.seq === 3)!.data as { header: Record<string, unknown> }).header, false);
    assert.deepEqual((rows.find(r => r.seq === 2)!.data as { message: { content: unknown[] } }).message.content, []);

    const after = await analyzeSessionFile(logFile, { sessionId: 'session-test-1' });
    assert.equal(after.canSlim, false);
    assert.equal(after.reclaimableUncompressedBytes, 0);
    assert.equal(after.uncompressedBytes, before.afterUncompressedBytes);

    // Sync path matches async path
    const syncRes = slimSessionFile(syncLog, { sessionId: 'session-test-2', force: true });
    assert.equal(syncRes.status, 'slimmed');
    assert.equal(syncRes.hollowedRequestHeaders, 1);
    assert.equal(syncRes.hollowedSystemMessages, 1);

    // Store persistence
    const store = createSessionSlimStore(root);
    assert.deepEqual(store.read().pendingIds, []);
    store.addPending('session-a');
    store.addPending('session-b');
    assert.deepEqual(store.read().pendingIds, ['session-a', 'session-b']);
    store.recordRun({ ...res, sessionId: 'session-a' });
    assert.deepEqual(store.read().pendingIds, ['session-b']);
    assert.equal(store.read().lastRun?.sessionId, 'session-a');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sessionSlim: console routes validate inputs and enforce world boundary', async () => {
  const sources: ConsoleSources = {
    snapshot: async () => ({ worldId: 'w1' }),
    activity: () => [],
    diary: () => undefined,
    diaryDates: () => ({ dates: [], nextCursor: null }),
  };
  const persona = Object.fromEntries(PERSONA_LAYERS.map(layer => [layer, ''])) as Persona;
  const actions: ConsoleActions = {
    start: async () => {},
    stop: async () => {},
    applyHome: () => undefined,
    restoreCompactionPreset: async () => {},
    prompts: () => ({ persona, selfMaxChars: 5000, wikiCatalogMaxChars: 3000, worldPrompt: { text: 'T', custom: false } }),
    setSelfMaxChars: n => n,
    setWikiCatalogMaxChars: n => n,
    savePersona: () => {},
    saveWorldPrompt: () => {},
    setTurnPrompt: t => t,
    setDailyBudget: () => {},
    setMemoryTurns: () => {},
    setMemoryBlock: () => {},
    setColdHours: () => {},
    setArchiveScope: () => false,
    setWorkspacePermission: () => {},
    setCompactAfterReview: () => {},
    setSchedule: () => {},
    setModules: async () => undefined,
    showComputer: async () => undefined,
    installRoom: async () => undefined,
    setCottageWeather: () => undefined,
    restartWechatAdapter: async () => true,
    setWechatSettings: () => {},
    setInboxSettings: () => {},
    analyzeSlim: async (id) => id === 'outside' ? '只能查看或瘦身当前世界工作区内的会话' : { found: true, sessionId: id ?? 'home', sizeBytes: 1024 },
    slimHome: async (opts) => opts?.sessionId === 'outside' ? '只能查看或瘦身当前世界工作区内的会话' : { mode: 'slimmed', sessionId: opts?.sessionId ?? 'home' },
  };

  const r1 = await handleConsole('/worlds/w1', sources, actions, { method: 'GET', url: '/worlds/w1/console/slim-analyze?sessionId=s1', write: false });
  assert.equal(r1.status, 200);
  assert.equal((r1.body as { sessionId: string }).sessionId, 's1');

  const rForbidden = await handleConsole('/worlds/w1', sources, actions, { method: 'GET', url: '/worlds/w1/console/slim-analyze?sessionId=outside', write: false });
  assert.equal(rForbidden.status, 403);

  const rBad = await handleConsole('/worlds/w1', sources, actions, { method: 'POST', url: '/worlds/w1/console/slim-home', write: true, body: { cancel: 'yes' } });
  assert.equal(rBad.status, 400);

  const rPostForbidden = await handleConsole('/worlds/w1', sources, actions, { method: 'POST', url: '/worlds/w1/console/slim-home', write: true, body: { sessionId: 'outside' } });
  assert.equal(rPostForbidden.status, 403);

  const rOk = await handleConsole('/worlds/w1', sources, actions, { method: 'POST', url: '/worlds/w1/console/slim-home', write: true, body: { sessionId: 's1' } });
  assert.equal(rOk.status, 200);
  assert.equal((rOk.body as { mode: string }).mode, 'slimmed');
});

test('sessionSlim: client SessionSlim & SessionSlimTab render total size, reclaimable size, and action button', async () => {
  const source = readFileSync('client/index.js', 'utf8');
  let loaded: { factory: (require: (name: string) => unknown) => { __test: (w: string) => Record<string, unknown> } } | undefined;
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
  };
  runInNewContext(source, {
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    window: { __ModuleLoader__: { load: (entry: typeof loaded) => { loaded = entry; } } },
  });
  const plugin = loaded!.factory(() => react);
  const tested = plugin.__test('fish') as {
    SessionSlim: (p: unknown) => unknown;
    SessionSlimTab: (p: unknown) => unknown;
  };
  type El = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };
  const text = (node: unknown): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (Array.isArray(node)) return node.map(text).join('');
    if (typeof node !== 'object') return String(node);
    const el = node as El;
    if (typeof el.type === 'function') return text((el.type as (p: unknown) => unknown)({ ...el.props, children: el.children }));
    return text(el.children);
  };
  const card = text(react.createElement(tested.SessionSlim, {
    info: { enabled: true, thresholdMB: 80, pending: false, sessionId: 'session-1', sizeMB: 31.4, live: false, lastRun: null, lastError: null },
    zone: 'Asia/Shanghai',
    onOpenSlimTab: () => {},
  }));
  assert.match(card, /31\.4 MB/);
  assert.match(card, /立即瘦身/);
  assert.match(card, /查看可瘦身体积/);
  assert.doesNotThrow(() => text(react.createElement(tested.SessionSlimTab, { snap: { timeZone: 'Asia/Shanghai' } })));
});
