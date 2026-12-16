import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { VACfCEngineV3TS, type AffectEventV3, type AffectProbeResultV3, type CfcState, type VACfCWeightsV3 } from './engine.ts';

export type DreamBiases = readonly [number, number, number, number];
export type DreamTarget = Partial<Record<'valence' | 'arousal' | 'followup' | 'recall', number>>;
export interface DreamExample { origin: { ts: string; anchor: CfcState }; target: DreamTarget }
export interface DreamVersion { id: string; biases: DreamBiases }
export interface DreamTrainRequest { examples: DreamExample[]; active?: DreamBiases }
const factoryPath = new URL('../../assets/cfc/va_cfc_v3_2_weights.json', import.meta.url);
let factory: VACfCWeightsV3 | undefined;
export function factoryWeights(): VACfCWeightsV3 {
  return factory ??= JSON.parse(readFileSync(factoryPath, 'utf8')) as VACfCWeightsV3;
}
const dims = ['valence', 'arousal', 'followup', 'recall'] as const;
const out = (point: AffectProbeResultV3): DreamBiases => [point.valence, point.arousal, point.followup_urge, point.recall_urge];
const aKey = 'affect_head.3.bias';
const uKey = 'urge_head.3.bias';
function baseBiases(): DreamBiases {
  const w = factoryWeights().weights;
  const a = w[aKey] as number[], u = w[uKey] as number[];
  return [a[0], a[1], u[0], u[1]];
}
export function dreamVersion(biases: DreamBiases): DreamVersion {
  return { id: `cfc-readout-v1:${createHash('sha256').update(JSON.stringify(biases)).digest('hex')}`, biases };
}
export function validDreamVersion(version: DreamVersion): boolean {
  const b = version.biases;
  return Array.isArray(b) && b.length === 4 && b.every((x, i) => Number.isFinite(x) && Math.abs(x - baseBiases()[i]) <= 0.075)
    && dreamVersion(b).id === version.id;
}
const withBias = (b: DreamBiases): VACfCWeightsV3 => {
  const f = factoryWeights();
  return { ...f, weights: { ...f.weights, [aKey]: [b[0], b[1]], [uKey]: [b[2], b[3]] } };
};

type Probe = {type:'probe'; ts:string; minutes_to_alarm?:number; alarm_running?:boolean; clue_expires_ts?:string};
interface Row { split_hint: string; sleep_window_local: [string,string]; events: (AffectEventV3 | Probe)[]; targets: Record<string, number[]>; }
function replay(rows: Row[], engineWeights: VACfCWeightsV3) {
  return rows.flatMap(row => {
    const engine = new VACfCEngineV3TS(engineWeights, row.sleep_window_local);
    const samples: {point:AffectProbeResultV3; target:DreamTarget}[] = [];
    for (const e of row.events) {
      if (e.type !== 'probe') { engine.onEvent(e); continue; }
      const target: DreamTarget = {};
      const expected = row.targets[e.ts];
      if (expected) dims.forEach((key,i) => { if (Number.isFinite(expected[i])) target[key] = expected[i]; });
      samples.push({point:engine.probe(e.ts,e.minutes_to_alarm,e.clue_expires_ts,e.alarm_running),target});
    }
    return samples;
  });
}
function loss(rows: readonly {point:AffectProbeResultV3; target:DreamTarget}[]): number {
  let error = 0, count = 0;
  for (const { point, target } of rows) {
    const predictions = out(point);
    dims.forEach((axis,i) => {
      const expected = target[axis];
      if (expected !== undefined) { error += (predictions[i] - expected)**2; count++; }
    });
  }
  return count ? error / count : Infinity;
}
function replayReal(rows: DreamExample[], weights: VACfCWeightsV3) {
  return rows.map(({origin,target}) => {
    const engine = new VACfCEngineV3TS(weights);
    engine.loadState(origin.anchor);
    return { point:engine.probe(origin.ts), target };
  });
}
function canaries(weights: VACfCWeightsV3): boolean {
  const engine = new VACfCEngineV3TS(weights);
  const origin = '2026-12-14T15:15:00+08:00';
  engine.onEvent({ts:'2026-12-14T15:00:00+08:00',type:'self_emotional_hook'});
  if (engine.probe(origin).action !== 'followup' || engine.probe(origin,10).blocked_by !== 'near_alarm' ||
      engine.probe(origin,undefined,undefined,true).blocked_by !== 'alarm_in_progress' ||
      engine.probe('2026-12-15T03:00:00+08:00').blocked_by !== 'sleep_window') return false;
  engine.onEvent({ts:origin,type:'self_followup_sent',expectsReply:false});
  if (engine.probe('2026-12-14T15:30:00+08:00').action === 'followup') return false;
  engine.onEvent({ts:'2026-12-14T15:45:00+08:00',type:'memory_fragment_spark',clue_id:'guard',clue_urgency:0.8,clue_valence:-0.5});
  engine.onEvent({ts:'2026-12-14T16:00:00+08:00',type:'clue_handed_off',clue_id:'guard',expectsReply:false});
  return engine.probe('2026-12-14T16:05:00+08:00').action !== 'recall';
}
export function fitDream({ examples, active }: DreamTrainRequest): DreamVersion | null {
  if (!examples.length) return null;
  const rows = readFileSync(new URL('../../assets/cfc/dream-replay.jsonl', import.meta.url),'utf8').trim().split('\n').map(line => JSON.parse(line) as Row);
  const heldout = rows.filter(r=>r.split_hint === 'test');
  // Spread the replay anchors across the entire train split; never use held-out rows for fitting.
  const train = rows.filter(r=>r.split_hint === 'train');
  const anchors = train.filter((_,i)=>i % Math.max(1,Math.floor(train.length/24)) === 0);
  if (!train.length || !heldout.length) return null;
  const immutable = baseBiases(), start = active ?? immutable;
  const score = (biases: DreamBiases) => {
    const w = withBias(biases);
    const reg = biases.reduce((sum,x,i)=>sum + (x - immutable[i])**2,0) / 4;
    return .75*loss(replay(anchors,w)) + .25*loss(replayReal(examples,w)) + .02*reg;
  };
  let b: DreamBiases = [...start];
  // Small central differences on four final biases. Freeze the entire CfC cell and semantic head.
  const epsilon = .001;
  for (let step=0; step<25; step++) {
    const dx = b.map((_,i) => {
      const high: [number,number,number,number] = [...b], low: typeof high = [...b];
      high[i] += epsilon; low[i] -= epsilon;
      return (score(high) - score(low))/(2*epsilon);
    });
    b = b.map((x,i)=>x - .0005 * dx[i]) as unknown as DreamBiases;
  }
  const result = dreamVersion(b), candidate = withBias(b);
  if (!validDreamVersion(result) || !canaries(candidate) || score(b) >= score(start)) return null;
  const before = replay(heldout,withBias(start)), after = replay(heldout,candidate);
  if (after.length !== before.length || !after.length || loss(after) > loss(before)+.001) return null;
  if (after.some(({point},i)=>{
    const prev=before[i].point;
    return point.action !== prev.action || point.blocked_by !== prev.blocked_by || point.clue_id !== prev.clue_id ||
      out(point).some((x,j)=>!Number.isFinite(x) || Math.abs(x-out(prev)[j]) > .025);
  })) return null;
  if (loss(replayReal(examples,candidate)) >= loss(replayReal(examples,withBias(start)))) return null;
  return result;
}
