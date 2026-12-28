import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

export type TrailKind = 'chat' | 'group' | 'alarm' | 'followup' | 'expression' | 'recall' | 'reflection';
export interface TrailPoint { t: string; v: number; a: number; k?: TrailKind }
export type TrailSample = { ts: string; valence: number; arousal: number };

const KINDS = new Set<string>(['chat', 'group', 'alarm', 'followup', 'expression', 'recall', 'reflection']);
export const isTrailKind = (value: string): value is TrailKind => KINDS.has(value);
const DAY_MS = 24 * 60 * 60_000;
const SEED_BYTES = 1024 * 1024;
const byTime = (x: TrailPoint, y: TrailPoint) => Date.parse(x.t) - Date.parse(y.t);

/** Her mood path for the console only. Memory only, so a restart refills from the voice archive. */
export function createCfcTrail({ windowMs = DAY_MS }: { windowMs?: number } = {}) {
  let points: TrailPoint[] = [];
  const prune = (nowMs: number) => { points = points.filter(p => Date.parse(p.t) >= nowMs - windowMs); };
  return {
    // Only committed events are plotted; ticks still prune so an unopened console bounds memory.
    tick(sample: TrailSample) {
      prune(Date.parse(sample.ts));
    },
    event(sample: TrailSample, k: TrailKind) {
      points.push({ t: sample.ts, v: sample.valence, a: sample.arousal, k });
      prune(Date.parse(sample.ts));
    },
    seed(seeded: readonly TrailPoint[]) {
      points = [...seeded, ...points].sort(byTime);
    },
    list(nowMs: number) {
      prune(nowMs);
      return points.slice().sort(byTime).map(p => ({ ...p }));
    },
  };
}

function tail(file: string): string | undefined {
  let fd: number;
  try { fd = openSync(file, 'r'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - SEED_BYTES);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    // A cut first line is never valid JSON worth trusting.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { closeSync(fd); }
}

/** Refill the trail from committed archive rows. Only time, V, A and kind leave this function. */
export function readTrailSeed(worldDir: string, nowMs: number, windowMs = DAY_MS): TrailPoint[] {
  const text = tail(join(worldDir, 'cfc', 'inner-voice.jsonl'));
  if (!text) return [];
  const out: TrailPoint[] = [];
  for (const line of text.split('\n')) {
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row !== 'object') continue;
    const { stage, kind, ts, valence, arousal } = row as Record<string, unknown>;
    if (stage !== 'committed' || typeof kind !== 'string' || !KINDS.has(kind) || typeof ts !== 'string') continue;
    if (typeof valence !== 'number' || typeof arousal !== 'number' || !Number.isFinite(valence) || !Number.isFinite(arousal)) continue;
    const at = Date.parse(ts);
    if (!(at >= nowMs - windowMs && at <= nowMs)) continue;
    out.push({ t: ts, v: valence, a: arousal, k: kind as TrailKind });
  }
  return out.sort(byTime);
}

/** Look up the committed innerVoice for one trail event inside the active window. */
export function readTrailVoice(worldDir: string, targetTs: string, targetKind: TrailKind, nowMs: number, windowMs = DAY_MS): string | undefined {
  const at = Date.parse(targetTs);
  if (!Number.isFinite(at) || !KINDS.has(targetKind) || !(at >= nowMs - windowMs && at <= nowMs)) return undefined;
  const text = tail(join(worldDir, 'cfc', 'inner-voice.jsonl'));
  if (!text) return undefined;
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let row: unknown;
    try { row = JSON.parse(lines[i]!); } catch { continue; }
    if (!row || typeof row !== 'object') continue;
    const { stage, kind, ts, innerVoice } = row as Record<string, unknown>;
    if (stage !== 'committed' || kind !== targetKind || ts !== targetTs) continue;
    if (typeof innerVoice === 'string' && innerVoice.trim()) return innerVoice.trim();
  }
  return undefined;
}
