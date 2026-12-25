/**
 * Dynamic-dimension additive local adapter for VA-CfC v4.3 (`cfc-adapter-v3`)
 * and legacy v4.2 (`cfc-adapter-v2`, 149 params).
 * Mirrors `VA-CFC/v4_3/adapter.py` & `VA-CFC/v4_2/adapter.py` with zero external dependencies.
 */
import { parseLocalHourMin, type CfcState, type VACfCWeightsV3 } from './engine.ts';

export const ADAPTER_DIM = 149;

export interface AdapterSliceSpec {
  readonly key: string;
  readonly offset: number;
  readonly size: number;
  readonly bound: number;
}

const SLICE_ORDER: readonly { key: string; bound: number; required: boolean }[] = Object.freeze([
  { key: 'affect_head.3.bias', bound: 0.65, required: true },
  { key: 'urge_head.3.bias', bound: 0.65, required: true },
  { key: 'expect_head.3.bias', bound: 0.65, required: false },
  { key: 'affect_head.3.weight', bound: 0.35, required: true },
  { key: 'expect_head.3.weight', bound: 0.35, required: false },
  { key: 'urge_head.3.weight', bound: 0.35, required: true },
  { key: 'cell.time_a.bias', bound: 0.55, required: true },
  { key: 'cell.time_b.bias', bound: 0.55, required: true },
  { key: 'cell.ff2.bias', bound: 0.45, required: true },
]);

export const ADAPTER_SPEC_V2: readonly AdapterSliceSpec[] = Object.freeze([
  { key: 'affect_head.3.bias', offset: 0, size: 2, bound: 0.65 },
  { key: 'urge_head.3.bias', offset: 2, size: 2, bound: 0.65 },
  { key: 'expect_head.3.bias', offset: 4, size: 1, bound: 0.65 },
  { key: 'affect_head.3.weight', offset: 5, size: 32, bound: 0.35 },
  { key: 'expect_head.3.weight', offset: 37, size: 8, bound: 0.35 },
  { key: 'urge_head.3.weight', offset: 45, size: 32, bound: 0.35 },
  { key: 'cell.time_a.bias', offset: 77, size: 24, bound: 0.55 },
  { key: 'cell.time_b.bias', offset: 101, size: 24, bound: 0.55 },
  { key: 'cell.ff2.bias', offset: 125, size: 24, bound: 0.45 },
]);

export const ADAPTER_BOUNDS_V2: readonly number[] = Object.freeze(
  ADAPTER_SPEC_V2.flatMap(spec => Array.from({ length: spec.size }, () => spec.bound)),
);

function tensorSize(t: number[] | number[][]): number {
  return Array.isArray(t[0]) ? (t as number[][]).reduce((sum, row) => sum + row.length, 0) : t.length;
}

export function buildAdapterSpec(base: VACfCWeightsV3): readonly AdapterSliceSpec[] {
  const specs: AdapterSliceSpec[] = [];
  let offset = 0;
  for (const item of SLICE_ORDER) {
    const tensor = base.weights[item.key];
    if (!tensor) {
      if (item.required) throw new RangeError(`Missing base tensor for adapter slice: ${item.key}`);
      continue;
    }
    const size = tensorSize(tensor);
    specs.push({ key: item.key, offset, size, bound: item.bound });
    offset += size;
  }
  return specs;
}

export function adapterDimFor(base: VACfCWeightsV3): number {
  return buildAdapterSpec(base).reduce((sum, s) => sum + s.size, 0);
}

export function adapterBoundsFor(base: VACfCWeightsV3): readonly number[] {
  return buildAdapterSpec(base).flatMap(spec => Array.from({ length: spec.size }, () => spec.bound));
}

const SQRT_2 = Math.SQRT2;
const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
const sigmoid = (x: number) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)));
const softplus = (x: number) => (x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x)));
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
  return sign * y;
}
const geluVal = (x: number) => 0.5 * x * (1 + erfApprox(x / SQRT_2));
const geluDeriv = (x: number) => 0.5 * (1 + erfApprox(x / SQRT_2)) + x * Math.exp(-0.5 * x * x) * INV_SQRT_2PI;
const siluVal = (x: number) => x * sigmoid(x);

export function zeroAdapter(base?: VACfCWeightsV3): number[] {
  return new Array<number>(base ? adapterDimFor(base) : ADAPTER_DIM).fill(0);
}

export function adapterNorm(delta?: readonly number[] | null): number {
  if (!delta?.length) return 0;
  let sum = 0;
  for (let i = 0; i < delta.length; i++) sum += delta[i]! * delta[i]!;
  return Math.sqrt(sum);
}

export function validateAdapterDelta(delta: unknown, base?: VACfCWeightsV3): delta is readonly number[] {
  const bounds = base ? adapterBoundsFor(base) : ADAPTER_BOUNDS_V2;
  if (!Array.isArray(delta) || delta.length !== bounds.length) return false;
  for (let i = 0; i < bounds.length; i++) {
    const val = delta[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) return false;
    if (Math.abs(val) > bounds[i]! + 1e-9) return false;
  }
  return true;
}

export function legacyBiasesToDelta(biases: readonly [number, number, number, number], base: VACfCWeightsV3): number[] {
  const a = base.weights['affect_head.3.bias'] as number[];
  const u = base.weights['urge_head.3.bias'] as number[];
  const delta = zeroAdapter(base);
  delta[0] = Math.round((biases[0] - a[0]!) * 1e6) / 1e6;
  delta[1] = Math.round((biases[1] - a[1]!) * 1e6) / 1e6;
  delta[2] = Math.round((biases[2] - u[0]!) * 1e6) / 1e6;
  delta[3] = Math.round((biases[3] - u[1]!) * 1e6) / 1e6;
  return delta;
}

export function applyAdapterToWeights(
  base: VACfCWeightsV3,
  delta?: readonly number[] | null,
): VACfCWeightsV3 {
  if (!delta) return base;
  if (!validateAdapterDelta(delta, base)) throw new RangeError('Invalid CfC local adapter delta');
  const spec = buildAdapterSpec(base);
  const w: Record<string, number[] | number[][]> = { ...base.weights };
  for (const { key, offset } of spec) {
    const src = base.weights[key];
    if (!src) throw new RangeError(`Missing base tensor for adapter slice: ${key}`);
    if (Array.isArray(src[0])) {
      const mat = src as number[][];
      let k = offset;
      const out = new Array<number[]>(mat.length);
      for (let i = 0; i < mat.length; i++) {
        const row = mat[i]!;
        const nextRow = new Array<number>(row.length);
        for (let j = 0; j < row.length; j++) nextRow[j] = row[j]! + delta[k++]!;
        out[i] = nextRow;
      }
      w[key] = out;
    } else {
      const vec = src as number[];
      const out = new Array<number>(vec.length);
      for (let i = 0; i < vec.length; i++) out[i] = vec[i]! + delta[offset + i]!;
      w[key] = out;
    }
  }
  return { ...base, weights: w };
}

export interface ProbeFeature {
  feat: number[];
  hPrev: number[];
  dtHours: number;
}

export function buildProbeFeature(ts: string, anchor: CfcState, timeZone?: string, hiddenDim?: number): ProbeFeature {
  const { hour, minute, epochMs } = parseLocalHourMin(ts, timeZone);
  const dtHours = anchor.lastEventTs ? Math.max(0, (epochMs - Date.parse(anchor.lastEventTs)) / 3600000) : 0;
  const thought = anchor.thought;
  const clueValid = Boolean(anchor.activeClueId && !anchor.deliveredClueIds?.includes(anchor.activeClueId)
    && (!anchor.activeClueExpiresTs || epochMs <= Date.parse(anchor.activeClueExpiresTs)));
  const hasThought = Boolean(thought) || clueValid;
  const ctxV = thought ? clamp(thought.valence ?? thought.pulseV, -1, 1) : (clueValid ? clamp(anchor.activeClueValence, -1, 1) : 0);
  const ctxU = thought ? clamp(thought.urgency, 0, 1) : (clueValid ? clamp(anchor.activeClueUrgency, 0, 1) : 0);
  const hourF = hour + minute / 60;
  const feat = [
    0, 0, 0, 0, 0, 0, 0,
    hasThought ? 1 : 0,
    hasThought ? ctxV : 0,
    hasThought ? ctxU : 0,
    Math.sin((2 * Math.PI * hourF) / 24),
    Math.cos((2 * Math.PI * hourF) / 24),
  ];
  const dim = hiddenDim ?? (anchor.h?.length || 24);
  const hPrev = anchor.h && anchor.h.length === dim ? anchor.h.slice() : new Array<number>(dim).fill(0);
  return { feat, hPrev, dtHours };
}

interface LayerNormCache { out: number[]; xhat: number[]; inv: number }

function linearFwd(x: readonly number[], W: readonly (readonly number[])[], b: readonly number[]): number[] {
  const out = new Array<number>(W.length);
  for (let i = 0; i < W.length; i++) {
    const row = W[i]!;
    let s = b[i]!;
    for (let j = 0; j < x.length; j++) s += row[j]! * x[j]!;
    out[i] = s;
  }
  return out;
}

function linearBwdInput(dOut: readonly number[], W: readonly (readonly number[])[]): number[] {
  const inDim = W[0]!.length;
  const dx = new Array<number>(inDim).fill(0);
  for (let i = 0; i < W.length; i++) {
    const g = dOut[i]!;
    const row = W[i]!;
    for (let j = 0; j < inDim; j++) dx[j] += row[j]! * g;
  }
  return dx;
}

function layerNormFwd(x: readonly number[], gamma: readonly number[], beta: readonly number[], eps = 1e-5): LayerNormCache {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i]!;
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) { const d = x[i]! - mean; variance += d * d; }
  variance /= n;
  const inv = 1 / Math.sqrt(variance + eps);
  const xhat = new Array<number>(n);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    xhat[i] = (x[i]! - mean) * inv;
    out[i] = xhat[i]! * gamma[i]! + beta[i]!;
  }
  return { out, xhat, inv };
}

function layerNormBwd(dOut: readonly number[], cache: LayerNormCache, gamma: readonly number[]): number[] {
  const n = dOut.length;
  const { xhat, inv } = cache;
  let sumDy = 0;
  let sumDyXhat = 0;
  for (let i = 0; i < n; i++) {
    const dy = dOut[i]! * gamma[i]!;
    sumDy += dy;
    sumDyXhat += dy * xhat[i]!;
  }
  const dx = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const dy = dOut[i]! * gamma[i]!;
    dx[i] = (inv / n) * (n * dy - sumDy - xhat[i]! * sumDyXhat);
  }
  return dx;
}

export interface CachedAdapterForward {
  v: number;
  a: number;
  expect: number;
  uExpr: number;
  uRefl: number;
  hNext: number[];
  cache: {
    hasExpect: boolean;
    hPrev: readonly number[];
    dt: number;
    f1: number[];
    f2: number[];
    ta: number[];
    decay: number[];
    tInterp: number[];
    ahLn: LayerNormCache;
    ahGelu: number[];
    ehLn?: LayerNormCache;
    ehGelu?: number[];
    uhLn: LayerNormCache;
    uhGelu: number[];
  };
}

export function stepForwardCached(
  w: Record<string, number[] | number[][]>,
  feat: readonly number[],
  hPrev: readonly number[],
  dtHours: number,
): CachedAdapterForward {
  const dt = Math.max(0, dtHours);
  const hDim = hPrev.length;
  const zLin = linearFwd([...feat, ...hPrev], w['cell.backbone.0.weight'] as number[][], w['cell.backbone.0.bias'] as number[]);
  const z = layerNormFwd(zLin, w['cell.backbone.1.weight'] as number[], w['cell.backbone.1.bias'] as number[]).out.map(siluVal);

  const f1 = linearFwd(z, w['cell.ff1.weight'] as number[][], w['cell.ff1.bias'] as number[]).map(Math.tanh);
  const f2 = linearFwd(z, w['cell.ff2.weight'] as number[][], w['cell.ff2.bias'] as number[]).map(Math.tanh);
  const ta = linearFwd(z, w['cell.time_a.weight'] as number[][], w['cell.time_a.bias'] as number[]);
  const tb = linearFwd(z, w['cell.time_b.weight'] as number[][], w['cell.time_b.bias'] as number[]);

  const hNext = new Array<number>(hDim);
  const decay = new Array<number>(hDim);
  const tInterp = new Array<number>(hDim);
  for (let i = 0; i < hDim; i++) {
    const r = softplus(ta[i]!);
    tInterp[i] = sigmoid(r * dt + tb[i]!);
    decay[i] = Math.exp(-r * dt);
    hNext[i] = decay[i]! * hPrev[i]! + (1 - decay[i]!) * (f1[i]! * (1 - tInterp[i]!) + f2[i]! * tInterp[i]!);
  }

  const ahLn = layerNormFwd(
    linearFwd(hNext, w['affect_head.0.weight'] as number[][], w['affect_head.0.bias'] as number[]),
    w['affect_head.1.weight'] as number[], w['affect_head.1.bias'] as number[],
  );
  const ahGelu = ahLn.out.map(geluVal);
  const vaRaw = linearFwd(ahGelu, w['affect_head.3.weight'] as number[][], w['affect_head.3.bias'] as number[]);
  const v = Math.tanh(vaRaw[0]!);
  const a = Math.tanh(vaRaw[1]!);

  const hasExpect = Boolean(w['expect_head.0.weight']);
  let ehLn: LayerNormCache | undefined;
  let ehGelu: number[] | undefined;
  let expect = 0;
  let uIn: number[];
  if (hasExpect) {
    ehLn = layerNormFwd(
      linearFwd(hNext, w['expect_head.0.weight'] as number[][], w['expect_head.0.bias'] as number[]),
      w['expect_head.1.weight'] as number[], w['expect_head.1.bias'] as number[],
    );
    ehGelu = ehLn.out.map(geluVal);
    expect = sigmoid(linearFwd(ehGelu, w['expect_head.3.weight'] as number[][], w['expect_head.3.bias'] as number[])[0]!);
    uIn = [...hNext, v, a, expect, feat[7]!, feat[8]!, feat[9]!];
  } else {
    uIn = [...hNext, v, a, feat[7]!, feat[8]!, feat[9]!];
  }

  const uhLn = layerNormFwd(
    linearFwd(uIn, w['urge_head.0.weight'] as number[][], w['urge_head.0.bias'] as number[]),
    w['urge_head.1.weight'] as number[], w['urge_head.1.bias'] as number[],
  );
  const uhGelu = uhLn.out.map(geluVal);
  const uRaw = linearFwd(uhGelu, w['urge_head.3.weight'] as number[][], w['urge_head.3.bias'] as number[]);
  const uExpr = sigmoid(uRaw[0]!);
  const uRefl = sigmoid(uRaw[1]!);

  return {
    v, a, expect, uExpr, uRefl, hNext,
    cache: { hasExpect, hPrev, dt, f1, f2, ta, decay, tInterp, ahLn, ahGelu, ehLn, ehGelu, uhLn, uhGelu },
  };
}

export interface AdapterGradOut {
  dv: number;
  da: number;
  /** BCE logit gradient for reply_expectation (`pred - target`), ignored when !hasExpect. */
  dExpect: number;
  /** BCE logit gradient for expression_urge (`pred - target`). */
  duExpr: number;
  /** BCE logit gradient for reflection_urge (`pred - target`). */
  duRefl: number;
}

export function stepBackwardAdapter(
  w: Record<string, number[] | number[][]>,
  fwd: CachedAdapterForward,
  dOut: AdapterGradOut,
  grad: Float64Array,
  spec: readonly AdapterSliceSpec[] = ADAPTER_SPEC_V2,
): void {
  const { v, a, expect, cache } = fwd;
  const { hasExpect, hPrev, dt, f1, f2, ta, decay, tInterp, ahLn, ahGelu, ehLn, ehGelu, uhLn, uhGelu } = cache;
  const hDim = hPrev.length;
  const off = new Map<string, number>();
  for (const s of spec) off.set(s.key, s.offset);

  // 1. urge_head
  const duRaw = [dOut.duExpr, dOut.duRefl];
  const ubOff = off.get('urge_head.3.bias')!;
  grad[ubOff] += duRaw[0]!;
  grad[ubOff + 1] += duRaw[1]!;
  const uwOff = off.get('urge_head.3.weight')!;
  const uhDim = uhGelu.length;
  for (let o = 0; o < 2; o++) {
    for (let j = 0; j < uhDim; j++) grad[uwOff + o * uhDim + j] += duRaw[o]! * uhGelu[j]!;
  }
  const duhGelu = linearBwdInput(duRaw, w['urge_head.3.weight'] as number[][]);
  const duhLn = duhGelu.map((g, i) => g * geluDeriv(uhLn.out[i]!));
  const duhLin = layerNormBwd(duhLn, uhLn, w['urge_head.1.weight'] as number[]);
  const duIn = linearBwdInput(duhLin, w['urge_head.0.weight'] as number[][]);

  const dhNext = duIn.slice(0, hDim);
  const dvTot = dOut.dv + duIn[hDim]!;
  const daTot = dOut.da + duIn[hDim + 1]!;

  // 2. optional legacy v4.2 expect_head
  if (hasExpect && ehLn && ehGelu) {
    const dExpFromUrge = duIn[hDim + 2]!;
    const dExpRaw = [dOut.dExpect + dExpFromUrge * expect * (1 - expect)];
    grad[off.get('expect_head.3.bias')!] += dExpRaw[0]!;
    const ewOff = off.get('expect_head.3.weight')!;
    for (let j = 0; j < ehGelu.length; j++) grad[ewOff + j] += dExpRaw[0]! * ehGelu[j]!;
    const dehGelu = linearBwdInput(dExpRaw, w['expect_head.3.weight'] as number[][]);
    const dehLn = dehGelu.map((g, i) => g * geluDeriv(ehLn.out[i]!));
    const dehLin = layerNormBwd(dehLn, ehLn, w['expect_head.1.weight'] as number[]);
    const dhFromExp = linearBwdInput(dehLin, w['expect_head.0.weight'] as number[][]);
    for (let i = 0; i < hDim; i++) dhNext[i] += dhFromExp[i]!;
  }

  // 3. affect_head
  const dvaRaw = [dvTot * (1 - v * v), daTot * (1 - a * a)];
  const abOff = off.get('affect_head.3.bias')!;
  grad[abOff] += dvaRaw[0]!;
  grad[abOff + 1] += dvaRaw[1]!;
  const awOff = off.get('affect_head.3.weight')!;
  const ahDim = ahGelu.length;
  for (let o = 0; o < 2; o++) {
    for (let j = 0; j < ahDim; j++) grad[awOff + o * ahDim + j] += dvaRaw[o]! * ahGelu[j]!;
  }
  const dahGelu = linearBwdInput(dvaRaw, w['affect_head.3.weight'] as number[][]);
  const dahLn = dahGelu.map((g, i) => g * geluDeriv(ahLn.out[i]!));
  const dahLin = layerNormBwd(dahLn, ahLn, w['affect_head.1.weight'] as number[]);
  const dhFromAff = linearBwdInput(dahLin, w['affect_head.0.weight'] as number[][]);
  for (let i = 0; i < hDim; i++) dhNext[i] += dhFromAff[i]!;

  // 4. CfC continuous-time cell biases: time_a, time_b, ff2
  const taOff = off.get('cell.time_a.bias')!;
  const tbOff = off.get('cell.time_b.bias')!;
  const ff2Off = off.get('cell.ff2.bias')!;
  for (let i = 0; i < hDim; i++) {
    const g = dhNext[i]!;
    const mix = f1[i]! * (1 - tInterp[i]!) + f2[i]! * tInterp[i]!;
    grad[ff2Off + i] += g * (1 - decay[i]!) * tInterp[i]! * (1 - f2[i]! * f2[i]!);
    const dSigArg = g * (1 - decay[i]!) * (f2[i]! - f1[i]!) * tInterp[i]! * (1 - tInterp[i]!);
    grad[tbOff + i] += dSigArg;
    const dRate = g * (hPrev[i]! - mix) * (-dt * decay[i]!) + dSigArg * dt;
    grad[taOff + i] += dRate * sigmoid(ta[i]!);
  }
}
