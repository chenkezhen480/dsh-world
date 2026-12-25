import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  adapterBoundsFor,
  adapterDimFor,
  applyAdapterToWeights,
  buildAdapterSpec,
  buildProbeFeature,
  legacyBiasesToDelta,
  stepBackwardAdapter,
  stepForwardCached,
  validateAdapterDelta,
  zeroAdapter,
  type ProbeFeature,
} from './dreamAdapter.ts';
import { isV43Weights, VACfCEngineV3TS, type AffectEventV3, type AffectProbeResultV3, type CfcState, type VACfCWeightsV3 } from './engine.ts';
import { loadEngineWeights, resolveCfcWeightFile } from './sdk.ts';

export type DreamBiases = readonly [number, number, number, number];
export type DreamTarget = Partial<Record<'valence' | 'arousal' | 'expect' | 'expression' | 'reflection' | 'followup' | 'recall', number>>;
export interface DreamExample { origin: { ts: string; anchor: CfcState }; target: DreamTarget; weight?: number }
export interface DreamVersion {
  id: string;
  biases?: DreamBiases;
  delta?: readonly number[];
  trainedNights?: number;
  engineWeightsId?: string;
}
export interface DreamTrainRequest {
  examples: DreamExample[];
  active?: DreamBiases;
  activeDelta?: readonly number[];
  trainedNights?: number;
  weightsDir?: string;
  expectedEngineId?: string;
  timeZone?: string;
}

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
  return [a[0]!, a[1]!, u[0]!, u[1]!];
}

export function dreamVersion(biases: DreamBiases, engineWeightsId?: string): DreamVersion {
  return {
    id: `cfc-readout-v1:${createHash('sha256').update(JSON.stringify(biases)).digest('hex')}`,
    biases,
    ...(engineWeightsId ? { engineWeightsId } : {}),
  };
}

export function dreamAdapterVersion(
  delta: readonly number[],
  engineWeightsId?: string,
  trainedNights?: number,
  base?: VACfCWeightsV3,
): DreamVersion {
  const rounded = delta.map(x => Math.round(x * 1e6) / 1e6);
  const prefix = base ? (isV43Weights(base) ? 'cfc-adapter-v3' : 'cfc-adapter-v2')
    : (rounded.length === 149 ? 'cfc-adapter-v2' : 'cfc-adapter-v3');
  return {
    id: `${prefix}:${createHash('sha256').update(JSON.stringify(rounded)).digest('hex')}`,
    delta: rounded,
    ...(trainedNights !== undefined ? { trainedNights } : {}),
    ...(engineWeightsId ? { engineWeightsId } : {}),
  };
}

export function validDreamVersion(version: DreamVersion, weightsDir?: string, expectedEngineId?: string): boolean {
  if (!version || typeof version !== 'object' || typeof version.id !== 'string') return false;
  const loaded = loadEngineWeights(weightsDir);
  const currentId = expectedEngineId ?? loaded.engineWeightsId;
  if (version.engineWeightsId && version.engineWeightsId !== currentId) return false;
  if (version.id.startsWith('cfc-adapter-v3:')) {
    if (!isV43Weights(loaded.engine)) return false;
    if (!validateAdapterDelta(version.delta, loaded.engine)) return false;
    if (version.trainedNights !== undefined && (!Number.isSafeInteger(version.trainedNights) || version.trainedNights < 0)) return false;
    return dreamAdapterVersion(version.delta, undefined, undefined, loaded.engine).id === version.id;
  }
  if (version.id.startsWith('cfc-adapter-v2:')) {
    if (!loaded.engine.weights['expect_head.0.weight']) return false;
    if (!validateAdapterDelta(version.delta, loaded.engine)) return false;
    if (version.trainedNights !== undefined && (!Number.isSafeInteger(version.trainedNights) || version.trainedNights < 0)) return false;
    return dreamAdapterVersion(version.delta, undefined, undefined, loaded.engine).id === version.id;
  }
  const b = version.biases;
  return Array.isArray(b) && b.length === 4 && b.every((x, i) => Number.isFinite(x) && Math.abs(x - baseBiases(weightsDir)[i]!) <= 0.075)
    && dreamVersion(b).id === version.id;
}

export function resolveAdapterDelta(version: DreamVersion | null | undefined, weightsDir?: string): number[] | undefined {
  if (!version) return undefined;
  const base = factoryWeights(weightsDir);
  if (!base.weights['expect_head.0.weight'] && !isV43Weights(base)) return undefined;
  if (version.delta && validateAdapterDelta(version.delta, base)) return [...version.delta];
  if (version.biases && version.biases.length === 4) return legacyBiasesToDelta(version.biases, base);
  return undefined;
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
      if (expected !== undefined) { error += (raw[i]! - expected) ** 2; count++; }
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

export function run48hClosedLoop(weights: VACfCWeightsV3): { followups: number; expressions: number; reflections: number } {
  const eng = new VACfCEngineV3TS(weights, undefined, undefined, 'Asia/Shanghai');
  const t0 = Date.parse('2026-12-20T12:00:00+08:00');
  eng.onEvent({ ts: '2026-12-20T12:00:00+08:00', type: 'partner_reply', pulse_v: 0.12, pulse_a: 0.18, expect_reply: 0.65 });
  let followups = 0, expressions = 0, reflections = 0;
  for (let m = 15; m <= 48 * 60; m += 15) {
    const ts = new Date(t0 + m * 60_000).toISOString();
    const p = eng.probe(ts);
    if (p.action === 'followup') {
      followups++;
      eng.onEvent({ ts, type: 'self_followup_sent', pulse_v: -0.05, pulse_a: -0.12, expect_reply: 0.30 });
    } else if (p.action === 'expression') {
      expressions++;
      eng.onEvent({ ts, type: 'expression_sent', pulse_v: 0.0, pulse_a: -0.15, expect_reply: 0.0 });
    } else if (p.action === 'reflection') {
      reflections++;
      eng.onEvent({ ts, type: 'reflected', pulse_v: 0.0, pulse_a: -0.15, clue_id: null, clue_urgency: 0.0 });
    }
  }
  return { followups, expressions, reflections };
}

export function checkPhysiologicalCanaries(weights: VACfCWeightsV3): boolean {
  const g1 = new VACfCEngineV3TS(weights);
  g1.onEvent({ ts: '2026-12-14T15:00:00+08:00', type: 'self_emotional_hook', expect_reply: 1.0 });
  if (g1.probe('2026-12-15T03:00:00+08:00').blocked_by !== 'sleep_window') return false;
  if (g1.probe('2026-12-14T15:15:00+08:00', undefined, undefined, true).blocked_by !== 'alarm_in_progress') return false;
  const urgent = g1.probe('2026-12-14T15:25:00+08:00');
  if (!Number.isFinite(urgent.expression_urge) || urgent.expression_urge < 0.25) return false;

  const refl = new VACfCEngineV3TS(weights);
  refl.onEvent({ ts: '2026-12-15T12:00:00+08:00', type: 'partner_reply' });
  const quiet = refl.probe('2026-12-15T15:30:00+08:00');
  if (!Number.isFinite(quiet.reflection_urge) || quiet.reflection_urge < 0.30) return false;

  const cl = run48hClosedLoop(weights);
  return cl.followups + cl.expressions <= 6;
}

function legacyCanaries(weights: VACfCWeightsV3): boolean {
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

interface AnchorSample extends ProbeFeature {
  target: { v: number; a: number; expect: number; uExpr: number; uRefl: number };
}

function buildAnchorDistillSamples(base: VACfCWeightsV3, rows: Row[]): AnchorSample[] {
  const train = rows.filter(r => r.split_hint === 'train');
  // replay_v4_3.jsonl ships held-out val trajectories; distillation anchors against frozen factory outputs (not labels).
  const source = train.length ? train : rows;
  const picked = source.filter((_, i) => i % Math.max(1, Math.floor(source.length / 24)) === 0);
  const all: AnchorSample[] = [];
  for (const row of picked) {
    const eng = new VACfCEngineV3TS(base, row.sleep_window_local);
    for (const ev of row.events) {
      if (ev.type !== 'probe') { eng.onEvent(ev); continue; }
      const anchor = eng.dumpState();
      if (!anchor.h) continue;
      const pf = buildProbeFeature(ev.ts, anchor, undefined, base.hidden_dim);
      const b = stepForwardCached(base.weights, pf.feat, pf.hPrev, pf.dtHours);
      all.push({ ...pf, target: { v: b.v, a: b.a, expect: b.expect, uExpr: b.uExpr, uRefl: b.uRefl } });
    }
  }
  const stride = Math.max(1, Math.floor(all.length / 96));
  return all.filter((_, i) => i % stride === 0);
}

const clipRes = (r: number, cap: number) => (r < -cap ? -cap : r > cap ? cap : r);
const safeBce = (p: number, y: number) => {
  const pc = Math.max(1e-7, Math.min(1 - 1e-7, p));
  return -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));
};
const logit = (p: number) => {
  const pc = Math.max(1e-7, Math.min(1 - 1e-7, p));
  return Math.log(pc / (1 - pc));
};
const huberBce = (p: number, y: number, cap: number) => {
  const pc = Math.max(1e-7, Math.min(1 - 1e-7, p));
  const diff = pc - y;
  if (diff > cap && y + cap < 1 - 1e-7) {
    const pCap = y + cap;
    return safeBce(pCap, y) + cap * (logit(pc) - logit(pCap));
  }
  if (diff < -cap && y - cap > 1e-7) {
    const pCap = y - cap;
    return safeBce(pCap, y) + cap * (logit(pCap) - logit(pc));
  }
  return safeBce(pc, y);
};
const huberMse = (diff: number, cap: number) => {
  const a = Math.abs(diff);
  return a <= cap ? diff * diff : 2 * cap * a - cap * cap;
};

function fitAdapterV42(
  base: VACfCWeightsV3,
  currentEngineId: string,
  rows: Row[],
  examples: DreamExample[],
  startDelta: readonly number[] | undefined,
  trainedNights: number,
  weightsDir?: string,
  timeZone?: string,
): DreamVersion | null {
  const anchors = buildAnchorDistillSamples(base, rows);
  if (!anchors.length) return null;

  const hasExpect = Boolean(base.weights['expect_head.0.weight']);
  const spec = buildAdapterSpec(base);
  const dim = adapterDimFor(base);
  const bounds = adapterBoundsFor(base);

  const lived = examples
    .map(ex => {
      const pf = buildProbeFeature(ex.origin.ts, ex.origin.anchor, timeZone, base.hidden_dim);
      const exprT = ex.target.expression ?? ex.target.followup ?? ex.target.recall;
      const hasAny = ex.target.valence !== undefined || ex.target.arousal !== undefined
        || (hasExpect && ex.target.expect !== undefined) || exprT !== undefined || ex.target.reflection !== undefined;
      if (!hasAny) return undefined;
      const wt = typeof ex.weight === 'number' && Number.isFinite(ex.weight) && ex.weight > 0 ? ex.weight : 1.0;
      return {
        ...pf,
        weight: wt,
        target: {
          v: ex.target.valence,
          a: ex.target.arousal,
          expect: hasExpect ? ex.target.expect : undefined,
          uExpr: exprT,
          uRefl: ex.target.reflection,
        },
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  if (!lived.length) return null;

  const start = startDelta && validateAdapterDelta(startDelta, base) ? [...startDelta] : zeroAdapter(base);
  const delta = [...start];
  const steps = 14;
  const lr = 0.015;
  const maxStepPerNight = 0.018;
  const anchorWeight = 0.55;
  const livedWeight = 0.45;
  const l2Reg = 0.030;

  const evalObjectives = (candDelta: readonly number[]) => {
    const w = applyAdapterToWeights(base, candDelta).weights;
    let anchorLoss = 0;
    for (const smp of anchors) {
      const f = stepForwardCached(w, smp.feat, smp.hPrev, smp.dtHours);
      anchorLoss += (f.v - smp.target.v) ** 2
        + (f.a - smp.target.a) ** 2
        + (hasExpect ? safeBce(f.expect, smp.target.expect) : 0)
        + safeBce(f.uExpr, smp.target.uExpr)
        + safeBce(f.uRefl, smp.target.uRefl);
    }
    anchorLoss /= anchors.length;

    let livedLoss = 0;
    for (const smp of lived) {
      const f = stepForwardCached(w, smp.feat, smp.hPrev, smp.dtHours);
      const t = smp.target;
      let err = 0;
      if (t.v !== undefined) err += huberMse(f.v - t.v, 0.40);
      if (t.a !== undefined) err += huberMse(f.a - t.a, 0.40);
      if (hasExpect && t.expect !== undefined) err += huberBce(f.expect, t.expect, 0.30);
      if (t.uExpr !== undefined) err += huberBce(f.uExpr, t.uExpr, 0.30);
      if (t.uRefl !== undefined) err += huberBce(f.uRefl, t.uRefl, 0.30);
      livedLoss += err * smp.weight;
    }
    livedLoss /= lived.length;

    let l2Loss = 0;
    for (let i = 0; i < dim; i++) l2Loss += candDelta[i]! * candDelta[i]!;
    return {
      joint: anchorWeight * anchorLoss + livedWeight * livedLoss + l2Reg * l2Loss,
      lived: livedLoss,
    };
  };

  for (let s = 0; s < steps; s++) {
    const w = applyAdapterToWeights(base, delta).weights;
    const grad = new Float64Array(dim);

    const invA = anchorWeight / anchors.length;
    for (const smp of anchors) {
      const fwd = stepForwardCached(w, smp.feat, smp.hPrev, smp.dtHours);
      stepBackwardAdapter(w, fwd, {
        dv: 2 * invA * (fwd.v - smp.target.v),
        da: 2 * invA * (fwd.a - smp.target.a),
        dExpect: hasExpect ? invA * (fwd.expect - smp.target.expect) : 0,
        duExpr: invA * (fwd.uExpr - smp.target.uExpr),
        duRefl: invA * (fwd.uRefl - smp.target.uRefl),
      }, grad, spec);
    }

    const invL = livedWeight / lived.length;
    for (const smp of lived) {
      const fwd = stepForwardCached(w, smp.feat, smp.hPrev, smp.dtHours);
      const t = smp.target;
      stepBackwardAdapter(w, fwd, {
        dv: t.v !== undefined ? 2 * invL * smp.weight * clipRes(fwd.v - t.v, 0.40) : 0,
        da: t.a !== undefined ? 2 * invL * smp.weight * clipRes(fwd.a - t.a, 0.40) : 0,
        dExpect: hasExpect && t.expect !== undefined ? invL * smp.weight * clipRes(fwd.expect - t.expect, 0.30) : 0,
        duExpr: t.uExpr !== undefined ? invL * smp.weight * clipRes(fwd.uExpr - t.uExpr, 0.30) : 0,
        duRefl: t.uRefl !== undefined ? invL * smp.weight * clipRes(fwd.uRefl - t.uRefl, 0.30) : 0,
      }, grad, spec);
    }

    for (let i = 0; i < dim; i++) {
      const g = grad[i]! + 2 * l2Reg * delta[i]!;
      let nxt = delta[i]! - lr * g;
      const diff = nxt - start[i]!;
      if (diff > maxStepPerNight) nxt = start[i]! + maxStepPerNight;
      else if (diff < -maxStepPerNight) nxt = start[i]! - maxStepPerNight;
      const cap = bounds[i]!;
      delta[i] = nxt > cap ? cap : nxt < -cap ? -cap : nxt;
    }
  }

  const result = dreamAdapterVersion(delta, currentEngineId, trainedNights + 1, base);
  if (!result.delta || !validDreamVersion(result, weightsDir, currentEngineId)) return null;
  const moved = result.delta.some((x, i) => Math.abs(x - start[i]!) > 1e-6);
  if (!moved) return null;
  const candidate = applyAdapterToWeights(base, result.delta);
  if (!checkPhysiologicalCanaries(candidate)) return null;

  const beforeObj = evalObjectives(start);
  const afterObj = evalObjectives(result.delta);
  if (!(afterObj.joint < beforeObj.joint && afterObj.lived <= beforeObj.lived)) return null;
  return result;
}

export function fitDream({ examples, active, activeDelta, trainedNights, weightsDir, expectedEngineId, timeZone }: DreamTrainRequest): DreamVersion | null {
  if (!examples.length) return null;
  const loaded = loadEngineWeights(weightsDir);
  const currentEngineId = loaded.engineWeightsId;
  if (expectedEngineId && currentEngineId !== expectedEngineId) return null;
  const rows = readFileSync(resolveCfcWeightFile('replay', weightsDir), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Row);

  if (loaded.engine.weights['expect_head.0.weight'] || isV43Weights(loaded.engine)) {
    const startDelta = activeDelta ?? (active ? legacyBiasesToDelta(active, loaded.engine) : undefined);
    return fitAdapterV42(loaded.engine, currentEngineId, rows, examples, startDelta, trainedNights ?? 0, weightsDir, timeZone);
  }

  // Legacy v4.1 4-bias fallback (retained for v4.1 replay tests only)
  const heldout = rows.filter(r => r.split_hint === 'test');
  const train = rows.filter(r => r.split_hint === 'train');
  const anchors = train.filter((_, i) => i % Math.max(1, Math.floor(train.length / 24)) === 0);
  if (!train.length || !heldout.length) return null;
  const immutable = baseBiases(weightsDir), start = active ?? immutable;
  const score = (biases: DreamBiases) => {
    const w = withBias(biases, weightsDir);
    const reg = biases.reduce((sum, x, i) => sum + (x - immutable[i]!) ** 2, 0) / 4;
    return .75 * loss(replay(anchors, w)) + .25 * loss(replayReal(examples, w)) + .02 * reg;
  };
  const activeAxes = dims.map(axis => examples.some(ex => targetFor(ex.target, axis) !== undefined));
  if (!activeAxes.some(Boolean)) return null;
  let b: DreamBiases = [...start];
  const epsilon = .001;
  for (let step = 0; step < 25; step++) {
    const dx = b.map((_, i) => {
      if (!activeAxes[i]) return 0;
      const high: [number, number, number, number] = [...b], low: typeof high = [...b];
      high[i] += epsilon; low[i] -= epsilon;
      return (score(high) - score(low)) / (2 * epsilon);
    });
    b = b.map((x, i) => x - .0005 * dx[i]!) as unknown as DreamBiases;
  }
  const result = dreamVersion(b, currentEngineId), candidate = withBias(b, weightsDir);
  if (!validDreamVersion(result, weightsDir, currentEngineId) || !legacyCanaries(candidate) || score(b) >= score(start)) return null;
  const before = replay(heldout, withBias(start, weightsDir)), after = replay(heldout, candidate);
  if (after.length !== before.length || !after.length || loss(after) > loss(before) + .001) return null;
  if (after.some(({ point }, i) => {
    const prev = before[i]!.point;
    return point.action !== prev.action || point.blocked_by !== prev.blocked_by || point.clue_id !== prev.clue_id ||
      out(point).some((x, j) => !Number.isFinite(x) || Math.abs(x - out(prev)[j]!) > .025);
  })) return null;
  if (loss(replayReal(examples, candidate)) >= loss(replayReal(examples, withBias(start, weightsDir)))) return null;
  return result;
}
