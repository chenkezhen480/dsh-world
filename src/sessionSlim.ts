import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { open as openAsync } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import * as zlib from 'node:zlib';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const FRAME_BATCH_LINES = 100;
const LOG_NAMES = ['session.v4.jsonl.zstd', 'session.jsonl.zstd'] as const;
const STATE_FILE = 'session-slim.json';
const HEADER_PEEK_BYTES = 8192;

export interface SessionSlimConfig {
  enabled?: boolean;
  thresholdMB?: number;
  maxBackups?: number;
}

export interface SessionHeaderInfo {
  id?: string;
  cwd?: string;
  createdAt?: number;
  agentPreset?: string;
}

export interface DiscoveredSessionLog {
  filePath: string;
  header: SessionHeaderInfo | null;
  sizeBytes: number;
}

export interface WorldSessionSummary {
  sessionId: string;
  filePath: string;
  sizeBytes: number;
  sizeMB: number;
  cwd: string | null;
  createdAt: number | null;
  isHome: boolean;
}

export interface SessionSlimAnalysis {
  filePath: string;
  sessionId: string;
  sizeBytes: number;
  uncompressedBytes: number;
  lines: number;
  frames: number;
  turns: number;
  lastCompSeq: number | null;
  requestHeader: {
    totalCount: number;
    hollowableCount: number;
    reclaimableUncompressedBytes: number;
  };
  systemMessage: {
    totalCount: number;
    hollowableCount: number;
    reclaimableUncompressedBytes: number;
  };
  reclaimableUncompressedBytes: number;
  afterUncompressedBytes: number;
  estimatedAfterCompressedBytes: number;
  estimatedReclaimableCompressedBytes: number;
  canSlim: boolean;
  analyzedAt: string;
}

export interface SessionSlimResult {
  status: 'slimmed' | 'skipped';
  reason?: 'below-threshold' | 'already-slim';
  sessionId?: string;
  filePath?: string;
  beforeBytes: number;
  afterBytes?: number;
  beforeUncompressedBytes?: number;
  afterUncompressedBytes?: number;
  hollowedRequestHeaders?: number;
  hollowedSystemMessages?: number;
  frames?: number;
  lines?: number;
  backupPath?: string;
  at?: string;
  trigger?: 'auto' | 'scheduled' | 'manual';
}

export interface SessionSlimState {
  pendingIds: string[];
  legacyPending: boolean;
  lastRun: SessionSlimResult | null;
  lastError: string | null;
}

export interface SessionSlimStore {
  file: string;
  read(): SessionSlimState;
  addPending(sessionId: string): SessionSlimState;
  removePending(sessionId: string): SessionSlimState;
  clearPending(): SessionSlimState;
  recordRun(result: SessionSlimResult): SessionSlimState;
  recordError(message: string, sessionId?: string): SessionSlimState;
}

export interface WorldScopeCheck {
  roomDir?: string;
  homeSessionId?: string;
}

type ZstdCompressFn = (data: Buffer, options?: { params?: Record<number, number> }) => Buffer;
type ZstdDecompressFn = (data: Buffer) => Buffer;

function requireZstd(): { compress: ZstdCompressFn; decompress: ZstdDecompressFn; opts: { params: Record<number, number> } } {
  const mod = zlib as unknown as {
    zstdCompressSync?: ZstdCompressFn;
    zstdDecompressSync?: ZstdDecompressFn;
    constants: Record<string, number>;
  };
  if (typeof mod.zstdCompressSync !== 'function' || typeof mod.zstdDecompressSync !== 'function') {
    throw new Error('当前 Node 运行时不支持内置 zstd（需要 Node >= 22.16 / 24.x）');
  }
  const c = mod.constants;
  return {
    compress: mod.zstdCompressSync,
    decompress: mod.zstdDecompressSync,
    opts: {
      params: {
        [c.ZSTD_c_compressionLevel]: 3,
        [c.ZSTD_c_checksumFlag]: 1,
        [c.ZSTD_c_contentSizeFlag]: 0,
      },
    },
  };
}

const yieldTick = (): Promise<void> => new Promise(resolveTick => setImmediate(resolveTick));

function canonicalDir(p: string | undefined): string {
  if (!p) return '';
  const resolved = resolve(String(p)).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function normalizeSessionId(sessionId: string | undefined): { raw: string; prefixed: string } {
  if (!sessionId || typeof sessionId !== 'string') return { raw: '', prefixed: '' };
  const raw = sessionId.replace(/^session-/, '');
  return { raw, prefixed: `session-${raw}` };
}

/**
 * Single-source world boundary check for session logs:
 * a session belongs to the world iff it is the world's `homeSessionId` or its header `cwd` matches `roomDir`.
 */
export function isSessionInWorld(
  header: SessionHeaderInfo | null | undefined,
  sessionId: string,
  scope: WorldScopeCheck,
): boolean {
  const homeNorm = normalizeSessionId(scope.homeSessionId);
  const idNorm = normalizeSessionId(header?.id || sessionId);
  if (homeNorm.raw && idNorm.raw === homeNorm.raw) return true;
  const targetCwd = canonicalDir(scope.roomDir);
  if (!targetCwd) return true;
  return canonicalDir(header?.cwd) === targetCwd;
}

/**
 * Resolves the DSH home directory across Windows, macOS, and Linux without hardcoded paths.
 * Priority: explicitHome -> profileDir parent-of-parent -> DSH_HOME env -> os.homedir()/.dsh -> USERPROFILE/HOME/.dsh.
 */
export function resolveDshHomeDir({ explicitHome, profileDir }: { explicitHome?: string; profileDir?: string } = {}): string {
  const candidates: string[] = [];
  const push = (val: string | undefined) => {
    if (!val || typeof val !== 'string') return;
    const clean = resolve(val.trim());
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };
  push(explicitHome);
  if (profileDir) {
    const cleanProfile = resolve(profileDir);
    const parent = dirname(cleanProfile);
    if (basename(parent).toLowerCase() === 'profiles') push(dirname(parent));
  }
  push(process.env.DSH_HOME);
  const home = homedir();
  if (home) push(join(home, '.dsh'));
  const envHome = process.env.USERPROFILE || process.env.HOME;
  if (envHome) push(join(envHome, '.dsh'));

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0] || join(homedir(), '.dsh');
}

/** Reads only the first zstd frame (<= 8 KB) of a session log to extract session metadata quickly. */
export function readSessionHeader(filePath: string): SessionHeaderInfo | null {
  let fd: number | undefined;
  try {
    const { decompress } = requireZstd();
    fd = openSync(filePath, 'r');
    const peek = Buffer.allocUnsafe(HEADER_PEEK_BYTES);
    const n = readSync(fd, peek, 0, HEADER_PEEK_BYTES, 0);
    if (n < 5) return null;
    const buf = peek.subarray(0, n);
    if (!buf.subarray(0, 4).equals(ZSTD_MAGIC)) return null;

    let searchFrom = 4;
    let decompressed: Buffer | null = null;
    while (true) {
      const idx = buf.indexOf(ZSTD_MAGIC, searchFrom);
      const slice = idx !== -1 ? buf.subarray(0, idx) : buf;
      try {
        decompressed = decompress(slice);
        break;
      } catch {
        if (idx === -1) break;
        searchFrom = idx + 4;
      }
    }
    if (!decompressed) return null;
    const nl = decompressed.indexOf(0x0a);
    const firstLine = (nl !== -1 ? decompressed.subarray(0, nl) : decompressed).toString('utf8').trim();
    if (!firstLine) return null;
    const parsed = JSON.parse(firstLine) as Record<string, unknown>;
    if (parsed?.type !== 'session') return null;
    return {
      id: typeof parsed.id === 'string' ? parsed.id : undefined,
      cwd: typeof parsed.cwd === 'string' ? parsed.cwd : undefined,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : undefined,
      agentPreset: typeof parsed.agentPreset === 'string' ? parsed.agentPreset : undefined,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function walkSessionFiles(dir: string, depth: number, out: string[]): void {
  if (depth > 3) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      walkSessionFiles(join(dir, entry.name), depth + 1, out);
    } else if (entry.isFile() && (LOG_NAMES as readonly string[]).includes(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
}

/**
 * Automatically locates a session log file anywhere under `<dshHome>/sessions/`.
 * Matches by folder name first, then falls back to inspecting Frame 1 header `id`.
 */
export function discoverSessionLog(
  dshHome: string,
  sessionId: string,
  options: { roomDir?: string } = {},
): DiscoveredSessionLog | null {
  if (!dshHome || !sessionId) return null;
  const sessionsRoot = join(dshHome, 'sessions');
  if (!existsSync(sessionsRoot)) return null;
  const { raw, prefixed } = normalizeSessionId(sessionId);
  const files: string[] = [];
  walkSessionFiles(sessionsRoot, 0, files);

  const folderMatches: string[] = [];
  for (const f of files) {
    const parentName = basename(dirname(f));
    if (parentName === prefixed || parentName === raw) folderMatches.push(f);
  }
  const ordered = [...folderMatches, ...files.filter(f => !folderMatches.includes(f))];
  const wantCwd = options.roomDir ? canonicalDir(options.roomDir) : '';

  let bestFallback: DiscoveredSessionLog | null = null;
  for (const filePath of ordered) {
    const isFolderMatch = folderMatches.includes(filePath);
    const header = readSessionHeader(filePath);
    let sizeBytes = 0;
    try { sizeBytes = statSync(filePath).size; } catch { continue; }

    const idMatches = header?.id === prefixed || header?.id === raw;
    if (isFolderMatch && (!header?.id || idMatches)) {
      return { filePath, header, sizeBytes };
    }
    if (idMatches) {
      if (!wantCwd || canonicalDir(header?.cwd) === wantCwd) {
        return { filePath, header, sizeBytes };
      }
      bestFallback ??= { filePath, header, sizeBytes };
    }
  }
  return bestFallback;
}

/** Lists all sessions belonging to `roomDir` (or all sessions if `roomDir` is omitted), sorted with home first then largest size. */
export function listWorldSessions(dshHome: string, scope: WorldScopeCheck = {}): WorldSessionSummary[] {
  const sessionsRoot = join(dshHome, 'sessions');
  if (!existsSync(sessionsRoot)) return [];
  const files: string[] = [];
  walkSessionFiles(sessionsRoot, 0, files);
  const homeNorm = normalizeSessionId(scope.homeSessionId);
  const results: WorldSessionSummary[] = [];

  for (const filePath of files) {
    let sizeBytes = 0;
    try { sizeBytes = statSync(filePath).size; } catch { continue; }
    const header = readSessionHeader(filePath);
    const folderId = basename(dirname(filePath));
    const sessionId = header?.id || (folderId.startsWith('session-') ? folderId : `session-${folderId}`);
    if (scope.roomDir && !isSessionInWorld(header, sessionId, scope)) continue;
    const norm = normalizeSessionId(sessionId);
    const isHome = Boolean(homeNorm.raw && (norm.raw === homeNorm.raw || folderId === homeNorm.prefixed));
    results.push({
      sessionId,
      filePath,
      sizeBytes,
      sizeMB: +(sizeBytes / 1048576).toFixed(2),
      cwd: header?.cwd ?? null,
      createdAt: header?.createdAt ?? null,
      isHome,
    });
  }

  results.sort((a, b) => {
    if (a.isHome !== b.isHome) return a.isHome ? -1 : 1;
    return b.sizeBytes - a.sizeBytes;
  });
  return results;
}

function readHomeSessionId(worldDir: string): string | undefined {
  const lifeFile = join(worldDir, 'life.json');
  if (!existsSync(lifeFile)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(lifeFile, 'utf8')) as { homeSessionId?: unknown };
    return typeof parsed?.homeSessionId === 'string' ? parsed.homeSessionId : undefined;
  } catch {
    return undefined;
  }
}

/** Discovers the active world directory and its `homeSessionId` for standalone CLI usage. */
export function discoverDefaultWorld(dshHome: string): { worldDir: string; homeSessionId?: string } | null {
  if (process.env.DSH_WORLD_DIR && existsSync(process.env.DSH_WORLD_DIR)) {
    const wDir = resolve(process.env.DSH_WORLD_DIR);
    return { worldDir: wDir, homeSessionId: readHomeSessionId(wDir) };
  }
  const worldsRoot = join(dshHome, 'worlds');
  if (!existsSync(worldsRoot)) return null;
  const selectedFile = join(worldsRoot, '.selected-world');
  if (existsSync(selectedFile)) {
    try {
      const sel = readFileSync(selectedFile, 'utf8').trim();
      if (sel && existsSync(join(worldsRoot, sel))) {
        const wDir = join(worldsRoot, sel);
        return { worldDir: wDir, homeSessionId: readHomeSessionId(wDir) };
      }
    } catch { /* ignore */ }
  }
  if (existsSync(join(worldsRoot, 'default'))) {
    const wDir = join(worldsRoot, 'default');
    return { worldDir: wDir, homeSessionId: readHomeSessionId(wDir) };
  }
  const dirs = readdirSync(worldsRoot, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.'));
  if (dirs.length === 1) {
    const wDir = join(worldsRoot, dirs[0].name);
    return { worldDir: wDir, homeSessionId: readHomeSessionId(wDir) };
  }
  return null;
}

/**
 * Streams a multi-frame zstd file sequentially (sync, for boot-time pre-load).
 */
export function forEachZstdFrame(
  filePath: string,
  onFrame: (frameBuf: Buffer, frameDesc: number, compressedBytes: number) => void,
): number {
  const { decompress } = requireZstd();
  const fd = openSync(filePath, 'r');
  const chunkBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  let buf = Buffer.alloc(0);
  let eof = false;
  let frameIndex = 0;

  const readMore = (): boolean => {
    if (eof) return false;
    const n = readSync(fd, chunkBuf, 0, READ_CHUNK_BYTES, null);
    if (n <= 0) { eof = true; return false; }
    buf = buf.length === 0 ? Buffer.from(chunkBuf.subarray(0, n)) : Buffer.concat([buf, chunkBuf.subarray(0, n)]);
    if (buf.length > MAX_FRAME_BYTES) {
      throw new Error(`zstd 单帧超过 ${MAX_FRAME_BYTES} 字节上限（第 ${frameIndex} 帧）`);
    }
    return true;
  };

  try {
    while (buf.length > 0 || !eof) {
      while (buf.length < 5 && !eof) {
        if (!readMore()) break;
      }
      if (buf.length === 0) break;
      if (buf.length < 5 || !buf.subarray(0, 4).equals(ZSTD_MAGIC)) {
        throw new Error(`第 ${frameIndex} 帧不是合法的 zstd 帧头`);
      }

      let searchFrom = 4;
      let decoded = false;
      while (!decoded) {
        const idx = buf.indexOf(ZSTD_MAGIC, searchFrom);
        if (idx !== -1) {
          try {
            const out = decompress(buf.subarray(0, idx));
            onFrame(out, buf[4]!, idx);
            buf = buf.subarray(idx);
            frameIndex++;
            decoded = true;
            break;
          } catch {
            searchFrom = idx + 4;
          }
        } else {
          const prevLen = buf.length;
          if (!eof && readMore()) {
            searchFrom = Math.max(4, prevLen - 3);
            continue;
          }
          const out = decompress(buf);
          onFrame(out, buf[4]!, buf.length);
          buf = Buffer.alloc(0);
          frameIndex++;
          decoded = true;
        }
      }
    }
  } finally {
    closeSync(fd);
  }
  return frameIndex;
}

/**
 * Streams a multi-frame zstd file sequentially (async, yielding every 16 frames so the host event loop stays responsive).
 */
export async function forEachZstdFrameAsync(
  filePath: string,
  onFrame: (frameBuf: Buffer, frameDesc: number, compressedBytes: number) => void,
): Promise<number> {
  const { decompress } = requireZstd();
  const fh = await openAsync(filePath, 'r');
  const chunkBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  let buf = Buffer.alloc(0);
  let eof = false;
  let frameIndex = 0;

  const readMore = async (): Promise<boolean> => {
    if (eof) return false;
    const { bytesRead } = await fh.read(chunkBuf, 0, READ_CHUNK_BYTES, null);
    if (bytesRead <= 0) { eof = true; return false; }
    buf = buf.length === 0 ? Buffer.from(chunkBuf.subarray(0, bytesRead)) : Buffer.concat([buf, chunkBuf.subarray(0, bytesRead)]);
    if (buf.length > MAX_FRAME_BYTES) {
      throw new Error(`zstd 单帧超过 ${MAX_FRAME_BYTES} 字节上限（第 ${frameIndex} 帧）`);
    }
    return true;
  };

  try {
    while (buf.length > 0 || !eof) {
      while (buf.length < 5 && !eof) {
        if (!(await readMore())) break;
      }
      if (buf.length === 0) break;
      if (buf.length < 5 || !buf.subarray(0, 4).equals(ZSTD_MAGIC)) {
        throw new Error(`第 ${frameIndex} 帧不是合法的 zstd 帧头`);
      }

      let searchFrom = 4;
      let decoded = false;
      while (!decoded) {
        const idx = buf.indexOf(ZSTD_MAGIC, searchFrom);
        if (idx !== -1) {
          try {
            const out = decompress(buf.subarray(0, idx));
            onFrame(out, buf[4]!, idx);
            buf = buf.subarray(idx);
            frameIndex++;
            decoded = true;
            if (frameIndex % 16 === 0) await yieldTick();
            break;
          } catch {
            searchFrom = idx + 4;
          }
        } else {
          const prevLen = buf.length;
          if (!eof && (await readMore())) {
            searchFrom = Math.max(4, prevLen - 3);
            continue;
          }
          const out = decompress(buf);
          onFrame(out, buf[4]!, buf.length);
          buf = Buffer.alloc(0);
          frameIndex++;
          decoded = true;
          if (frameIndex % 16 === 0) await yieldTick();
        }
      }
    }
  } finally {
    await fh.close();
  }
  return frameIndex;
}

function splitLinesFromFrame(pending: Buffer<ArrayBufferLike>, frameBuf: Buffer<ArrayBufferLike>, onLine: (raw: Buffer) => void): Buffer<ArrayBufferLike> {
  const data = pending.length ? Buffer.concat([pending, frameBuf]) : frameBuf;
  let start = 0;
  while (true) {
    const nl = data.indexOf(0x0a, start);
    if (nl === -1) break;
    let end = nl;
    if (end > start && data[end - 1] === 0x0d) end--;
    if (end > start) onLine(data.subarray(start, end));
    start = nl + 1;
  }
  return start < data.length ? Buffer.from(data.subarray(start)) : Buffer.alloc(0);
}

function flushPendingLine(pending: Buffer<ArrayBufferLike>, onLine: (raw: Buffer) => void): void {
  if (!pending.length) return;
  let end = pending.length;
  if (pending[end - 1] === 0x0d) end--;
  if (end > 0) onLine(pending.subarray(0, end));
}

/** Streams every non-empty JSONL line across all zstd frames (sync). */
export function forEachJsonlLine(filePath: string, onLine: (raw: Buffer) => void): number {
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  const frames = forEachZstdFrame(filePath, (frameBuf) => {
    pending = splitLinesFromFrame(pending, frameBuf, onLine);
  });
  flushPendingLine(pending, onLine);
  return frames;
}

/** Streams every non-empty JSONL line across all zstd frames (async). */
export async function forEachJsonlLineAsync(filePath: string, onLine: (raw: Buffer) => void): Promise<number> {
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  const frames = await forEachZstdFrameAsync(filePath, (frameBuf) => {
    pending = splitLinesFromFrame(pending, frameBuf, onLine);
  });
  flushPendingLine(pending, onLine);
  return frames;
}

function mergeRanges(ranges: [number, number][]): [number, number][] {
  if (!ranges.length) return [];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [[ranges[0]![0], ranges[0]![1]]];
  for (let i = 1; i < ranges.length; i++) {
    const [ss, es] = ranges[i]!;
    const top = merged[merged.length - 1]!;
    if (ss > top[1] + 1) merged.push([ss, es]);
    else if (es > top[1]) top[1] = es;
  }
  return merged;
}

function inMergedRanges(seq: number, merged: [number, number][]): boolean {
  let lo = 0;
  let hi = merged.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = merged[mid]!;
    if (seq < a) hi = mid - 1;
    else if (seq > b) lo = mid + 1;
    else return true;
  }
  return false;
}

function formatStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

interface RawSessionEvent {
  type?: string;
  id?: string;
  seq?: number;
  surfaceOp?: { op?: string; startSeq?: number; endSeq?: number } | string;
  data?: {
    headerSeq?: number;
    header?: { config?: unknown; adapterDefaults?: unknown; tools?: unknown };
    reason?: unknown;
    startsSeries?: unknown;
    message?: { content?: unknown[] };
  };
}

function hollowRequestHeaderObject(o: RawSessionEvent): Buffer {
  const d = o.data!;
  const h = d.header!;
  const nh: Record<string, unknown> = { config: h.config };
  if (h.adapterDefaults !== undefined) nh.adapterDefaults = h.adapterDefaults;
  const nd: Record<string, unknown> = { header: nh };
  if (d.reason !== undefined) nd.reason = d.reason;
  if (d.startsSeries !== undefined) nd.startsSeries = d.startsSeries;
  o.data = nd;
  return Buffer.from(JSON.stringify(o), 'utf8');
}

function pruneBackups(backupDir: string, safeId: string, maxBackups: number): void {
  const prefix = `${safeId}-`;
  const suffix = '.v4.jsonl.zstd';
  const files = readdirSync(backupDir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.startsWith(prefix) && e.name.endsWith(suffix))
    .map(e => e.name)
    .sort();
  while (files.length > maxBackups) {
    const oldest = files.shift()!;
    try { unlinkSync(join(backupDir, oldest)); } catch { /* ignore */ }
  }
}

interface Pass1Summary {
  sessionId: string | undefined;
  totalLines: number;
  prevSeq: number;
  uncompressedBytes: number;
  turns: number;
  lastCompSeq: number | null;
  keepRh: Set<number>;
  rhTotalCount: number;
  hollowableRhCount: number;
  hollowableRhBytes: number;
  sysTotalCount: number;
  replacedSys: Set<number>;
  hollowableSysBytes: number;
  postCompNonEmptySys: number;
}

function createPass1Collector(): { onLine: (raw: Buffer) => void; finalize: () => Pass1Summary } {
  let totalLines = 0;
  let uncompressedBytes = 0;
  let prevSeq: number | null = null;
  let turns = 0;
  const devRefs = new Set<number>();
  let lastRh: number | null = null;
  let rhTotalCount = 0;
  const rhWithTools: { seq: number; savedBytes: number }[] = [];
  let lastCompSeq: number | null = null;
  let sysTotalCount = 0;
  const sysNonEmpty: { seq: number; savedBytes: number }[] = [];
  const replaceRanges: [number, number][] = [];
  let sessionId: string | undefined;

  const onLine = (raw: Buffer) => {
    totalLines++;
    uncompressedBytes += raw.length + 1;
    let o: RawSessionEvent;
    try {
      o = JSON.parse(raw.toString('utf8')) as RawSessionEvent;
    } catch (err) {
      throw new Error(`第 ${totalLines} 行 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (totalLines === 1) {
      if (o?.type !== 'session') throw new Error(`第 1 行不是 session 头（实为 ${String(o?.type)}）`);
      if (typeof o.id === 'string') sessionId = o.id;
      return;
    }
    const s = o?.seq;
    if (typeof s !== 'number' || !Number.isInteger(s)) {
      throw new Error(`第 ${totalLines} 行缺少整数 seq`);
    }
    if (prevSeq === null) {
      if (s !== 0) throw new Error(`首条事件 seq 为 ${s}，期望 0`);
    } else if (s !== prevSeq + 1) {
      throw new Error(`第 ${totalLines} 行 seq 不连续：${prevSeq} -> ${s}`);
    }
    prevSeq = s;

    if (o.type === 'turn/start') {
      turns++;
    } else if (o.type === 'request/header') {
      rhTotalCount++;
      lastRh = s;
      if (o.data?.header && 'tools' in o.data.header && o.data.header.config !== undefined) {
        const origLen = raw.length;
        const hollowedLen = hollowRequestHeaderObject(o).length;
        rhWithTools.push({ seq: s, savedBytes: Math.max(0, origLen - hollowedLen) });
      }
    } else if (o.type === 'developer/message') {
      const hs = o.data?.headerSeq;
      if (typeof hs === 'number') devRefs.add(hs);
    } else if (o.type === 'compaction/summary') {
      lastCompSeq = s;
    } else if (o.type === 'system/message') {
      sysTotalCount++;
      const msg = o.data?.message;
      if (Array.isArray(msg?.content) && msg.content.length > 0) {
        const origLen = raw.length;
        msg.content = [];
        const hollowedLen = Buffer.from(JSON.stringify(o), 'utf8').length;
        sysNonEmpty.push({ seq: s, savedBytes: Math.max(0, origLen - hollowedLen) });
      }
      const sop = o.surfaceOp;
      if (sop && typeof sop === 'object' && sop.op === 'replace' && Number.isInteger(sop.startSeq) && Number.isInteger(sop.endSeq)) {
        replaceRanges.push([sop.startSeq!, sop.endSeq!]);
      }
    }
  };

  const finalize = (): Pass1Summary => {
    const keepRh = new Set(devRefs);
    if (lastRh !== null) keepRh.add(lastRh);

    let hollowableRhCount = 0;
    let hollowableRhBytes = 0;
    for (const item of rhWithTools) {
      if (!keepRh.has(item.seq)) {
        hollowableRhCount++;
        hollowableRhBytes += item.savedBytes;
      }
    }

    const mergedRanges = mergeRanges(replaceRanges);
    const replacedSys = new Set<number>();
    let hollowableSysBytes = 0;
    let postCompNonEmptySys = 0;
    for (const item of sysNonEmpty) {
      if (lastCompSeq !== null && item.seq >= lastCompSeq) {
        postCompNonEmptySys++;
      } else if (lastCompSeq !== null && item.seq < lastCompSeq && inMergedRanges(item.seq, mergedRanges)) {
        replacedSys.add(item.seq);
        hollowableSysBytes += item.savedBytes;
      }
    }

    return {
      sessionId,
      totalLines,
      prevSeq: prevSeq ?? -1,
      uncompressedBytes,
      turns,
      lastCompSeq,
      keepRh,
      rhTotalCount,
      hollowableRhCount,
      hollowableRhBytes,
      sysTotalCount,
      replacedSys,
      hollowableSysBytes,
      postCompNonEmptySys,
    };
  };

  return { onLine, finalize };
}

/**
 * Read-only analysis of a session log file: returns exact total size and exact/estimated reclaimable size.
 * Runs asynchronously and yields every 16 zstd frames so the host stays responsive.
 */
export async function analyzeSessionFile(filePath: string, options: { sessionId?: string } = {}): Promise<SessionSlimAnalysis> {
  const sizeBytes = statSync(filePath).size;
  const collector = createPass1Collector();
  const frames = await forEachJsonlLineAsync(filePath, collector.onLine);
  const p = collector.finalize();
  const reclaimableUncompressedBytes = p.hollowableRhBytes + p.hollowableSysBytes;
  const afterUncompressedBytes = Math.max(0, p.uncompressedBytes - reclaimableUncompressedBytes);
  const ratio = p.uncompressedBytes > 0 ? sizeBytes / p.uncompressedBytes : 1;
  const estimatedAfterCompressedBytes = Math.min(sizeBytes, Math.round(afterUncompressedBytes * ratio));
  const estimatedReclaimableCompressedBytes = Math.max(0, sizeBytes - estimatedAfterCompressedBytes);

  return {
    filePath,
    sessionId: options.sessionId || p.sessionId || basename(dirname(filePath)),
    sizeBytes,
    uncompressedBytes: p.uncompressedBytes,
    lines: p.totalLines,
    frames,
    turns: p.turns,
    lastCompSeq: p.lastCompSeq,
    requestHeader: {
      totalCount: p.rhTotalCount,
      hollowableCount: p.hollowableRhCount,
      reclaimableUncompressedBytes: p.hollowableRhBytes,
    },
    systemMessage: {
      totalCount: p.sysTotalCount,
      hollowableCount: p.replacedSys.size,
      reclaimableUncompressedBytes: p.hollowableSysBytes,
    },
    reclaimableUncompressedBytes,
    afterUncompressedBytes,
    estimatedAfterCompressedBytes,
    estimatedReclaimableCompressedBytes,
    canSlim: p.hollowableRhCount > 0 || p.replacedSys.size > 0,
    analyzedAt: new Date().toISOString(),
  };
}

export interface SlimFileOptions {
  sessionId?: string;
  backupDir?: string;
  maxBackups?: number;
  thresholdMB?: number;
  force?: boolean;
  outputOnlyPath?: string;
}

function finalizeSlimOutput(
  tmpPath: string,
  filePath: string,
  p: Pass1Summary,
  expectedFrames: number,
  expectedAfterUncompressed: number,
  options: SlimFileOptions,
): SessionSlimResult {
  const { sessionId = p.sessionId || 'session', backupDir, maxBackups = 2, outputOnlyPath } = options;
  let verifiedLines = 0;
  let verifiedPrevSeq = -1;
  let verifiedPostCompSys = 0;
  let verifiedKeepRhTools = 0;
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  const verifyLine = (raw: Buffer) => {
    verifiedLines++;
    const o = JSON.parse(raw.toString('utf8')) as RawSessionEvent;
    if (verifiedLines === 1) {
      if (o?.type !== 'session') throw new Error('校验失败：第 1 行不是 session 头');
      return;
    }
    const s = o?.seq;
    if (s !== verifiedPrevSeq + 1) {
      throw new Error(`校验失败：第 ${verifiedLines} 行 seq 断号 (${verifiedPrevSeq} -> ${s})`);
    }
    verifiedPrevSeq = s;
    if (o.type === 'request/header' && p.keepRh.has(s)) {
      if (!o.data?.header || !('tools' in o.data.header)) {
        throw new Error(`校验失败：保留请求头 ${s} 缺少 tools`);
      }
      verifiedKeepRhTools++;
    }
    if (p.lastCompSeq !== null && s >= p.lastCompSeq && o.type === 'system/message') {
      if (Array.isArray(o.data?.message?.content) && o.data.message.content.length > 0) {
        verifiedPostCompSys++;
      }
    }
  };

  const verifiedFrames = forEachZstdFrame(tmpPath, (frameBuf, frameDesc) => {
    if (frameDesc !== 0x04) throw new Error(`校验失败：帧描述符 ${frameDesc} != 0x04`);
    pending = splitLinesFromFrame(pending, frameBuf, verifyLine);
  });
  flushPendingLine(pending, verifyLine);

  if (verifiedFrames !== expectedFrames) throw new Error(`校验失败：帧数 ${verifiedFrames} != ${expectedFrames}`);
  if (verifiedLines !== p.totalLines) throw new Error(`校验失败：行数 ${verifiedLines} != ${p.totalLines}`);
  if (verifiedPrevSeq !== p.prevSeq) throw new Error(`校验失败：末条 seq ${verifiedPrevSeq} != ${p.prevSeq}`);
  if (verifiedPostCompSys !== p.postCompNonEmptySys) {
    throw new Error(`校验失败：最近压缩后 system/message 数量变化 (${verifiedPostCompSys} != ${p.postCompNonEmptySys})`);
  }
  if (verifiedKeepRhTools !== p.keepRh.size) {
    throw new Error(`校验失败：保留请求头数量不匹配 (${verifiedKeepRhTools} != ${p.keepRh.size})`);
  }

  const beforeBytes = statSync(filePath).size;
  const afterBytes = statSync(tmpPath).size;
  let backupPath: string | undefined;

  if (!outputOnlyPath) {
    if (backupDir) {
      mkdirSync(backupDir, { recursive: true });
      const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      backupPath = join(backupDir, `${safeId}-${formatStamp()}.v4.jsonl.zstd`);
      copyFileSync(filePath, backupPath);
      if (statSync(backupPath).size !== beforeBytes) {
        throw new Error('备份文件大小与原文件不一致，已中止替换');
      }
      pruneBackups(backupDir, safeId, maxBackups);
    }
    renameSync(tmpPath, filePath);
  }

  return {
    status: 'slimmed',
    sessionId,
    filePath,
    beforeBytes,
    afterBytes,
    beforeUncompressedBytes: p.uncompressedBytes,
    afterUncompressedBytes: expectedAfterUncompressed,
    frames: verifiedFrames,
    lines: p.totalLines,
    backupPath,
    at: new Date().toISOString(),
  };
}

function createPass2Writer(tmpPath: string, p: Pass1Summary) {
  const { compress, opts } = requireZstd();
  const outFd = openSync(tmpPath, 'w');
  const lf = Buffer.from([0x0a]);
  let batch: Buffer[] = [];
  let lineIdx = 0;
  let hollowedRequestHeaders = 0;
  let hollowedSystemMessages = 0;
  let afterUncompressedBytes = 0;
  let expectedFrames = 0;

  const flushBatch = () => {
    if (!batch.length) return;
    writeSync(outFd, compress(Buffer.concat(batch), opts));
    batch = [];
    expectedFrames++;
  };

  const onLine = (raw: Buffer) => {
    lineIdx++;
    let outLine = raw;
    if (lineIdx > 1) {
      const o = JSON.parse(raw.toString('utf8')) as RawSessionEvent;
      const s = o.seq!;
      if (o.type === 'request/header' && !p.keepRh.has(s) && o.data?.header?.config !== undefined && 'tools' in o.data.header) {
        outLine = hollowRequestHeaderObject(o);
        hollowedRequestHeaders++;
      } else if (o.type === 'system/message' && p.replacedSys.has(s)) {
        if (Array.isArray(o.data?.message?.content) && o.data.message.content.length > 0) {
          o.data.message.content = [];
          outLine = Buffer.from(JSON.stringify(o), 'utf8');
          hollowedSystemMessages++;
        }
      }
    }
    afterUncompressedBytes += outLine.length + 1;
    if (lineIdx === 1) {
      writeSync(outFd, compress(Buffer.concat([outLine, lf]), opts));
      expectedFrames++;
      return;
    }
    batch.push(outLine, lf);
    if (batch.length === FRAME_BATCH_LINES * 2) flushBatch();
  };

  const finish = () => {
    flushBatch();
    closeSync(outFd);
    return { hollowedRequestHeaders, hollowedSystemMessages, afterUncompressedBytes, expectedFrames };
  };

  const abort = () => {
    try { closeSync(outFd); } catch { /* ignore */ }
    try { unlinkSync(tmpPath); } catch { /* ignore */ }
  };

  return { onLine, finish, abort };
}

/**
 * Synchronous 3-pass session slimmer (for boot-time pre-load before DSH opens the session).
 */
export function slimSessionFile(filePath: string, options: SlimFileOptions = {}): SessionSlimResult {
  const { thresholdMB = 80, force = false, outputOnlyPath } = options;
  const beforeBytes = statSync(filePath).size;
  if (!force && beforeBytes < thresholdMB * 1048576) {
    return { status: 'skipped', reason: 'below-threshold', beforeBytes };
  }
  const collector = createPass1Collector();
  forEachJsonlLine(filePath, collector.onLine);
  const p = collector.finalize();
  if (p.hollowableRhCount === 0 && p.replacedSys.size === 0) {
    return { status: 'skipped', reason: 'already-slim', beforeBytes };
  }

  const tmpPath = outputOnlyPath ?? `${filePath}.dsh-world-slim.tmp`;
  const writer = createPass2Writer(tmpPath, p);
  let p2;
  try {
    forEachJsonlLine(filePath, writer.onLine);
    p2 = writer.finish();
  } catch (err) {
    writer.abort();
    throw err;
  }

  try {
    const res = finalizeSlimOutput(tmpPath, filePath, p, p2.expectedFrames, p2.afterUncompressedBytes, options);
    return {
      ...res,
      hollowedRequestHeaders: p2.hollowedRequestHeaders,
      hollowedSystemMessages: p2.hollowedSystemMessages,
    };
  } catch (err) {
    if (!outputOnlyPath) {
      try { unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    throw err;
  }
}

/**
 * Asynchronous 3-pass session slimmer (for UI / HTTP route calls, keeping the host event loop responsive).
 */
export async function slimSessionFileAsync(filePath: string, options: SlimFileOptions = {}): Promise<SessionSlimResult> {
  const { thresholdMB = 80, force = false, outputOnlyPath } = options;
  const beforeBytes = statSync(filePath).size;
  if (!force && beforeBytes < thresholdMB * 1048576) {
    return { status: 'skipped', reason: 'below-threshold', beforeBytes };
  }
  const collector = createPass1Collector();
  await forEachJsonlLineAsync(filePath, collector.onLine);
  const p = collector.finalize();
  if (p.hollowableRhCount === 0 && p.replacedSys.size === 0) {
    return { status: 'skipped', reason: 'already-slim', beforeBytes };
  }

  const tmpPath = outputOnlyPath ?? `${filePath}.dsh-world-slim.tmp`;
  const writer = createPass2Writer(tmpPath, p);
  let p2;
  try {
    await forEachJsonlLineAsync(filePath, writer.onLine);
    p2 = writer.finish();
  } catch (err) {
    writer.abort();
    throw err;
  }

  try {
    const res = finalizeSlimOutput(tmpPath, filePath, p, p2.expectedFrames, p2.afterUncompressedBytes, options);
    return {
      ...res,
      hollowedRequestHeaders: p2.hollowedRequestHeaders,
      hollowedSystemMessages: p2.hollowedSystemMessages,
    };
  } catch (err) {
    if (!outputOnlyPath) {
      try { unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    throw err;
  }
}

/** Persists multi-session slimming schedule & history in `<worldDir>/session-slim.json`. */
export function createSessionSlimStore(worldDir: string): SessionSlimStore {
  const file = join(worldDir, STATE_FILE);
  const empty = (): SessionSlimState => ({ pendingIds: [], legacyPending: false, lastRun: null, lastError: null });
  const read = (): SessionSlimState => {
    if (!existsSync(file)) return empty();
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      let pendingIds = Array.isArray(parsed?.pendingIds)
        ? parsed.pendingIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : [];
      if (!pendingIds.length && parsed?.pending === true && typeof parsed?.pendingSessionId === 'string') {
        pendingIds = [parsed.pendingSessionId];
      }
      return {
        pendingIds,
        legacyPending: Boolean(parsed?.pending) && !pendingIds.length,
        lastRun: (parsed?.lastRun as SessionSlimResult | null) ?? null,
        lastError: typeof parsed?.lastError === 'string' ? parsed.lastError : null,
      };
    } catch {
      return empty();
    }
  };
  const write = (state: { pendingIds: string[]; lastRun: SessionSlimResult | null; lastError: string | null }) => {
    mkdirSync(worldDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(tmp, file);
  };
  return {
    file,
    read,
    addPending(sessionId: string) {
      const cur = read();
      const set = new Set(cur.pendingIds);
      if (sessionId) set.add(sessionId);
      const next = { pendingIds: [...set], lastRun: cur.lastRun, lastError: cur.lastError };
      write(next);
      return { ...next, legacyPending: false };
    },
    removePending(sessionId: string) {
      const cur = read();
      const next = {
        pendingIds: sessionId ? cur.pendingIds.filter(id => id !== sessionId) : [],
        lastRun: cur.lastRun,
        lastError: cur.lastError,
      };
      write(next);
      return { ...next, legacyPending: false };
    },
    clearPending() {
      const cur = read();
      const next = { pendingIds: [], lastRun: cur.lastRun, lastError: cur.lastError };
      write(next);
      return { ...next, legacyPending: false };
    },
    recordRun(result: SessionSlimResult) {
      const cur = read();
      const next = {
        pendingIds: result?.sessionId ? cur.pendingIds.filter(id => id !== result.sessionId) : [],
        lastRun: result,
        lastError: null,
      };
      write(next);
      return { ...next, legacyPending: false };
    },
    recordError(message: string, sessionId?: string) {
      const cur = read();
      const next = {
        pendingIds: sessionId ? cur.pendingIds.filter(id => id !== sessionId) : [],
        lastRun: cur.lastRun,
        lastError: message,
      };
      write(next);
      return { ...next, legacyPending: false };
    },
  };
}
