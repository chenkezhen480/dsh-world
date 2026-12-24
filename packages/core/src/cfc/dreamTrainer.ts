import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { VACfCEngineV3TS, type AffectEventV3, type AffectProbeResultV3, type CfcState, type VACfCWeightsV3 } from './engine.ts';
import { loadEngineWeights, resolveCfcWeightFile } from './sdk.ts';

export type DreamBiases = readonly [number, number, number, number];
export type DreamTarget = Partial<Record<'valence' | 'arousal' | 'expression' | 'reflection' | 'followup' | 'recall', number>>;
export interface DreamExample { origin: { ts: string; anchor: CfcState }; target: DreamTarget }
export interface DreamVersion { id: string; biases: DreamBiases; engineWeightsId?: string }
export interface DreamTrainRequest { examples: DreamExample[]; active?: DreamBiases; weightsDir?: string; expectedEngineId?: string }
export function factoryWeights(weightsDir?: string): VACfCWeightsV3 {
  return loadEngineWeights(weightsDir).engine;
}
export function factoryEngineId(weightsDir?: string): string {
  return loadEngineWeights(weightsDir).engineWeightsId;
}
const dims = ['valence', 'arousal', 'expression', 'reflection'] as const;
const out = (point: AffectProbeResultV3): DreamBiases => [point.valence, point.arousal, point.expression_urge, point.reflection_urge];
const targetFor = (target: DreamTarget, axis: (typeof dims)[number]): number | undefined =>
  axis === 'expression' ? (target.expression ?? target.followup ?? target.recall)
    : axis === 'reflection' ? target.reflection
    : target[axis];
const aKey = 'affect_head.3.bias';
const uKey = 'urge_head.3.bias';
function baseBiases(weightsDir?: string): DreamBiases {
  const w = factoryWeights(weightsDir).weights;
  const a = w[aKey] as number[], u = w[uKey] as number[];
  return [a[0], a[1], u[0], u[1]];
}
export function dreamVersion(biases: DreamBiases, engineWeightsId?: string): DreamVersion {
  return {
    id: `cfc-readout-v1:${createHash('sha256').update(JSON.stringify(biases)).digest('hex')}`,
    biases,
    ...(engineWeightsId ? { engineWeightsId } : {}),
  };
}
export function validDreamVersion(version: DreamVersion, weightsDir?: string, expectedEngineId?: string): boolean {
  const b = version.biases;
  const loaded = loadEngineWeights(weightsDir);
  const currentId = expectedEngineId ?? loaded.engineWeightsId;
  if (version.engineWeightsId && version.engineWeightsId !== currentId) return false;
  return Array.isArray(b) && b.length === 4 && b.every((x, i) => Number.isFinite(x) && Math.abs(x - baseBiases(weightsDir)[i]) <= 0.075)
    && dreamVersion(b).id === version.id;
}
const withBias = (b: DreamBiases, weightsDir?: string): VACfCWeightsV3 => {
  const f = factoryWeights(weightsDir);
  return { ...f, weights: { ...f.weights, [aKey]: [b[0], b[1]], [uKey]: [b[2], b[3]] } };
};

type Probe = { type: 'probe'; ts: string; minutes_to_alarm?: number; alarm_running?: boolean; clue_expires_ts?: string; expressed?: string; waiting?: boolean };
interface Row { split_hint: string; sleep_window_local: [string, string]; events: (AffectEventV3 | Probe)[]; targets: Record<string, (number | null)[]>; }
function replay(rows: Row[], engineWeights: VACfCWeightsV3) {
  return rows.flatMap(row => {
    const engine = new VACfCEngineV3TS(engineWeights, row.sleep_window_local);
    const samples: { point: AffectProbeResultV3; raw: DreamBiases; target: DreamTarget }[] = [];
    for (const e of row.events) {
      if (e.type !== 'probe') { engine.onEvent(e); continue; }
      const target: DreamTarget = {};
      const expected = row.targets[e.ts];
      if (expected) {
        dims.forEach((key, i) => {
          const val = expected[i];
          if (typeof val === 'number' && Number.isFinite(val)) target[key] = val;
        });
      }
      const ctx = e.expressed !== undefined || e.waiting !== undefined ? { expressed: e.expressed, waiting: e.waiting } : undefined;
      samples.push({
        point: engine.probe(e.ts, e.minutes_to_alarm, e.clue_expires_ts, e.alarm_running, ctx),
        raw: engine.probeRaw(e.ts, e.clue_expires_ts, ctx),
        target,
      });
    }
    return samples;
  });
}
function loss(rows: readonly { raw: DreamBiases; target: DreamTarget }[]): number {
  let error = 0, count = 0;
  for (const { raw, target } of rows) {
    dims.forEach((axis, i) => {
      const expected = targetFor(target, axis);
      if (expected !== undefined) { error += (raw[i] - expected) ** 2; count++; }
    });
  }
  return count ? error / count : Infinity;
}
function replayReal(rows: DreamExample[], weights: VACfCWeightsV3) {
  return rows.map(({ origin, target }) => {
    const engine = new VACfCEngineV3TS(weights);
    engine.loadState(origin.anchor);
    return { raw: engine.probeRaw(origin.ts), target };
  });
}
function canaries(weights: VACfCWeightsV3): boolean {
  const engine = new VACfCEngineV3TS(weights);
  const origin = '2026-12-14T15:15:00+08:00';
  engine.onEvent({ ts: '2026-12-14T15:00:00+08:00', type: 'self_emotional_hook', expect_reply: 1.0 });
  if (engine.probe(origin).action !== 'followup' || engine.probe(origin, 10).action !== 'followup' ||
      engine.probe(origin, undefined, undefined, true).blocked_by !== 'alarm_in_progress' ||
      engine.probe('2026-12-15T03:00:00+08:00').blocked_by !== 'sleep_window') return false;
  engine.onEvent({ ts: origin, type: 'self_followup_sent', expectsReply: false });
  if (engine.probe('2026-12-14T15:30:00+08:00').action === 'followup') return false;
  engine.onEvent({ ts: '2026-12-14T15:45:00+08:00', type: 'memory_fragment_spark', clue_id: 'guard', clue_urgency: 0.8, clue_valence: -0.5 });
  engine.onEvent({ ts: '2026-12-14T16:00:00+08:00', type: 'clue_handed_off', clue_id: 'guard', expectsReply: false });
  if (engine.probe('2026-12-14T16:05:00+08:00').action === 'recall') return false;

  if (weights.weights['expect_head.0.weight']) {
    const free = new VACfCEngineV3TS(weights);
    free.onEvent({ ts: '2026-12-15T12:00:00+08:00', type: 'partner_declared_busy', pulse_v: -0.04, pulse_a: -0.25 });
    if (free.probe('2026-12-15T12:30:00+08:00').blocked_by !== null) return false;
    if (free.probe('2026-12-15T15:15:00+08:00').action !== 'reflection') return false;
  }

  const refl = new VACfCEngineV3TS(weights);
  refl.onEvent({ ts: '2026-12-15T12:00:00+08:00', type: 'partner_reply' });
  const quiet = refl.probe('2026-12-15T15:00:00+08:00');
  if (quiet.action !== 'reflection' || quiet.clue_id !== null) return false;
  refl.onEvent({ ts: '2026-12-15T15:00:00+08:00', type: 'reflected', pulse_v: -0.75, pulse_a: 0.45, clue_id: 'guard-refl', clue_urgency: 0.72 });
  const expr = refl.probe('2026-12-15T15:15:00+08:00');
  if (expr.action !== 'expression' || expr.reflection_urge >= 0.45) return false;
  refl.onEvent({ ts: '2026-12-15T15:15:00+08:00', type: 'expression_sent', clue_id: 'guard-refl', expectsReply: false });
  return refl.probe('2026-12-15T15:30:00+08:00').action === 'none';
}
export function fitDream({ examples, active, weightsDir, expectedEngineId }: DreamTrainRequest): DreamVersion | null {
  if (!examples.length) return null;
  const currentEngineId = factoryEngineId(weightsDir);
  if (expectedEngineId && currentEngineId !== expectedEngineId) return null;
  const rows = readFileSync(resolveCfcWeightFile('replay', weightsDir),'utf8').trim().split('\n').map(line => JSON.parse(line) as Row);
  const heldout = rows.filter(r=>r.split_hint === 'test');
  // Spread the replay anchors across the entire train split; never use held-out rows for fitting.
  const train = rows.filter(r=>r.split_hint === 'train');
  const anchors = train.filter((_,i)=>i % Math.max(1,Math.floor(train.length/24)) === 0);
  if (!train.length || !heldout.length) return null;
  const immutable = baseBiases(weightsDir), start = active ?? immutable;
  const score = (biases: DreamBiases) => {
    const w = withBias(biases, weightsDir);
    const reg = biases.reduce((sum,x,i)=>sum + (x - immutable[i])**2,0) / 4;
    return .75*loss(replay(anchors,w)) + .25*loss(replayReal(examples,w)) + .02*reg;
  };
  const activeAxes = dims.map(axis => examples.some(ex => targetFor(ex.target, axis) !== undefined));
  if (!activeAxes.some(Boolean)) return null;
  let b: DreamBiases = [...start];
  // Small central differences on targeted final biases only. Freeze the CfC cell, expect_head, and untargeted axes.
  const epsilon = .001;
  for (let step=0; step<25; step++) {
    const dx = b.map((_,i) => {
      if (!activeAxes[i]) return 0;
      const high: [number,number,number,number] = [...b], low: typeof high = [...b];
      high[i] += epsilon; low[i] -= epsilon;
      return (score(high) - score(low))/(2*epsilon);
    });
    b = b.map((x,i)=>x - .0005 * dx[i]) as unknown as DreamBiases;
  }
  const result = dreamVersion(b, currentEngineId), candidate = withBias(b, weightsDir);
  if (!validDreamVersion(result, weightsDir, currentEngineId) || !canaries(candidate) || score(b) >= score(start)) return null;
  const before = replay(heldout,withBias(start, weightsDir)), after = replay(heldout,candidate);
  if (after.length !== before.length || !after.length || loss(after) > loss(before)+.001) return null;
  if (after.some(({point},i)=>{
    const prev=before[i].point;
    return point.action !== prev.action || point.blocked_by !== prev.blocked_by || point.clue_id !== prev.clue_id ||
      out(point).some((x,j)=>!Number.isFinite(x) || Math.abs(x-out(prev)[j]) > .025);
  })) return null;
  if (loss(replayReal(examples,candidate)) >= loss(replayReal(examples,withBias(start, weightsDir)))) return null;
  return result;
}
