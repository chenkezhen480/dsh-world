/**
 * DSH-World Dual-Axis Continuous-Time Affect CfC v4 Runtime (Zero-Dependency TypeScript).
 *
 * Outputs live continuous emotional coordinates (valence, arousal) in [-1, +1]^2
 * + native unified expression_urge & reflection_urge + mood_label + action decision,
 * with ZERO leaked decay formulas in input.
 */

import type { RawAffectPoint } from './backends.ts';
import { applyAdapterToWeights, validateAdapterDelta } from './dreamAdapter.ts';

export interface VACfCWeightsV3 {
  version: string;
  input_dim: number;
  hidden_dim: number;
  backbone_units: number;
  head_dim?: number;
  urge_in_dim?: number;
  thr_expression?: number;
  thr_reflection?: number;
  thr_followup?: number;
  thr_recall?: number;
  sleep_window_local: [string, string];
  weights: Record<string, number[] | number[][]>;
}

export function isV44Weights(w: VACfCWeightsV3): boolean {
  return typeof w.version === 'string' && w.version.startsWith('va_cfc_v4_4');
}

export function isV43Weights(w: VACfCWeightsV3): boolean {
  if (w.weights['expect_head.0.weight']) return false;
  if (typeof w.version === 'string' && (w.version.startsWith('va_cfc_v4_3') || w.version.startsWith('va_cfc_v4_4'))) return true;
  const uh0 = w.weights['urge_head.0.weight'];
  return Array.isArray(uh0) && Array.isArray(uh0[0]) && uh0[0].length === w.hidden_dim + 5;
}

export interface AffectEventV3 {
  ts: string;
  type:
    | "self_emotional_hook"
    | "calm_chat_closed"
    | "partner_reply"
    | "partner_declared_busy"
    | "self_followup_sent"
    | "time_phase_shift"
    | "schedule_reminder"
    | "group_chat"
    | "memory_fragment_spark"
    | "reflected"
    | "expression_sent"
    | "clue_handed_off"
    | "alarm_started"
    | "alarm_ended";
  pulse_v?: number;
  pulse_a?: number;
  clue_valence?: number | null;
  clue_urgency?: number | null;
  // v4.3: unified instantaneous pull toward talking/sharing/waiting with partner in [0, 1].
  reach_impulse?: number;
  // v4.2: instantaneous reply expectation strength in [0, 1] on the event itself.
  expect_reply?: number;
  // v2 legacy: boolean expectation flag mapped to 0.65 / 0.0 under v4.2+ weights.
  expectsReply?: boolean;
  clue_id?: string | null;
  expires_ts?: string | null;
}

export interface AffectProbeResultV3 {
  valence: number;
  arousal: number;
  mood_label: string;
  expression_urge: number;
  reflection_urge: number;
  reply_expectation?: number;
  followup_urge: number;
  recall_urge: number;
  defer_reflection?: true;
  reflection_ts?: string;
  action: "none" | "followup" | "recall" | "expression" | "reflection";
  blocked_by: string | null;
  clue_id: string | null;
}

function linear(x: number[], weight: number[][], bias: number[]): number[] {
  const out = new Array<number>(weight.length);
  for (let i = 0; i < weight.length; i++) {
    const row = weight[i];
    if (row.length !== x.length) {
      throw new RangeError(`Linear layer expects ${row.length} inputs, got ${x.length}`);
    }
    let s = bias[i];
    for (let j = 0; j < x.length; j++) s += row[j] * x[j];
    out[i] = s;
  }
  return out;
}

function layerNorm(x: number[], weight: number[], bias: number[], eps = 1e-5): number[] {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) variance += (x[i] - mean) * (x[i] - mean);
  variance /= n;
  const inv = 1.0 / Math.sqrt(variance + eps);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = (x[i] - mean) * inv * weight[i] + bias[i];
  return out;
}

function sigmoid(v: number): number {
  return v >= 0 ? 1.0 / (1.0 + Math.exp(-v)) : Math.exp(v) / (1.0 + Math.exp(v));
}

function softplus(v: number): number {
  return v > 0 ? v + Math.log1p(Math.exp(-v)) : Math.log1p(Math.exp(v));
}

function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const y =
    1.0 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return sign * y;
}

function gelu(x: number[]): number[] {
  const c = Math.sqrt(0.5);
  return x.map((v) => 0.5 * v * (1.0 + erfApprox(v * c)));
}

function silu(x: number[]): number[] {
  return x.map((v) => v * sigmoid(v));
}

export function parseLocalHourMin(isoTs: string, timeZone?: string): { hour: number; minute: number; epochMs: number } {
  const epochMs = Date.parse(isoTs);
  if (isoTs.endsWith('Z') && Number.isFinite(epochMs)) {
    if (timeZone) {
      try {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        }).formatToParts(new Date(epochMs));
        const hour = Number(parts.find(p => p.type === 'hour')?.value);
        const minute = Number(parts.find(p => p.type === 'minute')?.value);
        if (Number.isFinite(hour) && Number.isFinite(minute)) return { hour: hour % 24, minute, epochMs };
      } catch { /* fall through to local Date */ }
    }
    const d = new Date(epochMs);
    return { hour: d.getHours(), minute: d.getMinutes(), epochMs };
  }
  const m = isoTs.match(/T(\d{2}):(\d{2})/);
  const hour = m ? parseInt(m[1], 10) : new Date(isoTs).getHours();
  const minute = m ? parseInt(m[2], 10) : new Date(isoTs).getMinutes();
  return { hour, minute, epochMs };
}

function inSleepWindow(hour: number, minute: number, sw: [string, string]): boolean {
  const [sh, sm] = sw[0].split(":").map(Number);
  const [eh, em] = sw[1].split(":").map(Number);
  const cur = hour * 60 + minute;
  const st = sh * 60 + sm;
  const en = eh * 60 + em;
  return st > en ? cur >= st || cur <= en : cur >= st && cur <= en;
}

export function mapVaToMoodLabel(v: number, a: number): string {
  if (Math.abs(v) < 0.14 && Math.abs(a) < 0.14) return "calm";
  if (v <= -0.14 && a >= 0.14) return a >= 0.32 ? "anxious_urgent" : "slightly_uneasy";
  if (v >= 0.14 && a >= 0.14) return a >= 0.3 ? "excited_sharing" : "warm_engaged";
  if (v <= -0.14 && a < 0.14) return a <= -0.15 ? "disappointed_fading" : "quiet_pout";
  if (v >= 0.14 && a < 0.14) return "warm_content";
  return a > 0 ? "restless" : "low_energy";
}

function clamp(val: number, lo: number, hi: number): number {
  return val < lo ? lo : val > hi ? hi : val;
}

// pv, pa, isHook, isReplyOrClose, isExprSent, isReflected,
// waitingReply, hasUnexpressedThought, contextValence, contextUrgency, sinTod, cosTod
const inputDim = 12;

export interface CfcState {
  thought?: { ts: string; ref: string | null; pulseV: number; pulseA: number; valence?: number; urgency: number };
  reflectedRefs?: string[];
  h: number[] | null;
  lastEventTs: string | null;
  activeClueId: string | null;
  activeClueExpiresTs: string | null;
  activeClueValence: number;
  activeClueUrgency: number;
  deliveredClueIds: string[];
  alarmInProgress: boolean;
  unansweredHookActive: boolean;
  partnerBusyActive: boolean;
}

export const DEFAULT_CFC_THRESHOLD = 0.45;
export const MIN_CFC_THRESHOLD = 0.05;
export const MAX_CFC_THRESHOLD = 0.95;
export const EXPECT_FOLLOWUP_THRESHOLD = 0.35;
export interface CfcThresholds { followup?: number; recall?: number; expression?: number }
export interface ProbeContext {
  expressed?: string;
  waiting?: boolean;
  considered?: boolean;
  deferred?: boolean;
  canRead?(ref: string): boolean;
}
export const validCfcThreshold = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= MIN_CFC_THRESHOLD && value <= MAX_CFC_THRESHOLD;

export class VACfCEngineV3TS {
  private readonly hiddenDim: number;
  private thrRecall: number;
  private thrExpression: number;
  private thought?: CfcState['thought'];
  private reflectedRefs: string[] = [];
  private sleepWindow: [string, string];
  private readonly timeZone?: string;
  private readonly factoryModel: VACfCWeightsV3;
  private w: Record<string, any>;
  private readonly hasExpectHead: boolean;
  private readonly v43: boolean;
  private readonly jumpFlow: boolean;
  private readonly factoryBiases: readonly [number, number, number, number];

  private h: number[] | null = null;
  private lastEventTs: string | null = null;
  private activeClueId: string | null = null;
  private activeClueExpiresTs: string | null = null;
  private activeClueValence = 0.25;
  private activeClueUrgency = 0.35;
  private deliveredClueIds: Set<string> = new Set();
  private alarmInProgress = false;
  private unansweredHookActive = false;
  private partnerBusyActive = false;
  private partnerRepliedSinceEvent = false;

  constructor(weightsJson: VACfCWeightsV3, sleepWindowOverride?: [string, string], thresholds?: CfcThresholds, timeZone?: string) {
    if (weightsJson.input_dim !== inputDim) {
      throw new RangeError(`VA-CfC v4 expects input_dim=${inputDim}, got ${weightsJson.input_dim}`);
    }
    this.hiddenDim = weightsJson.hidden_dim;
    this.thrExpression = weightsJson.thr_expression ?? weightsJson.thr_followup ?? DEFAULT_CFC_THRESHOLD;
    this.thrRecall = weightsJson.thr_reflection ?? weightsJson.thr_recall ?? DEFAULT_CFC_THRESHOLD;
    if (thresholds) this.setThresholds(thresholds);
    this.sleepWindow = sleepWindowOverride ?? weightsJson.sleep_window_local ?? ["00:00", "07:00"];
    this.timeZone = timeZone;
    this.factoryModel = weightsJson;
    this.w = weightsJson.weights;
    this.hasExpectHead = Boolean(this.w['expect_head.0.weight']);
    this.v43 = isV43Weights(weightsJson);
    this.jumpFlow = isV44Weights(weightsJson);
    const a = this.w['affect_head.3.bias'], u = this.w['urge_head.3.bias'];
    this.factoryBiases = [a[0], a[1], u[0], u[1]];
  }

  isV44(): boolean {
    return this.jumpFlow;
  }

  isV43(): boolean {
    return this.v43;
  }

  isV42(): boolean {
    return this.hasExpectHead;
  }

  setSleepWindow(window: [string, string]): void {
    this.sleepWindow = [window[0], window[1]];
  }

  thresholds() {
    return { recall: this.thrRecall, expression: this.thrExpression };
  }

  setThresholds(next: CfcThresholds): void {
    for (const key of ['followup', 'recall', 'expression'] as const) {
      if (next[key] !== undefined && !validCfcThreshold(next[key])) throw new RangeError(`Invalid CfC ${key} threshold: ${next[key]}`);
    }
    this.thrExpression = next.expression ?? next.followup ?? this.thrExpression;
    this.thrRecall = next.recall ?? this.thrRecall;
  }

  // Only these output biases can change under legacy v4.1 bias mode; hidden coordinates stay unchanged.
  setDreamBiases(biases = this.factoryBiases): void {
    if (biases.length !== 4 || !biases.every((value, i) => Number.isFinite(value) && Math.abs(value-this.factoryBiases[i]) <= 0.075)) {
      throw new RangeError('Invalid CfC dream readout biases');
    }
    this.w = { ...this.factoryModel.weights, 'affect_head.3.bias': [biases[0], biases[1]], 'urge_head.3.bias': [biases[2], biases[3]] };
  }

  /** Hot-swap the additive local adapter without mutating hidden state `h`. Pass null/undefined to restore factory weights. */
  setDreamAdapter(delta?: readonly number[] | null): void {
    if (!delta) {
      this.w = this.factoryModel.weights;
      return;
    }
    if ((!this.hasExpectHead && !this.v43) || !validateAdapterDelta(delta, this.factoryModel)) {
      throw new RangeError('Invalid CfC local adapter');
    }
    this.w = applyAdapterToWeights(this.factoryModel, delta).weights;
  }

  dumpState(): CfcState {
    return {
      ...(this.thought && { thought: { ...this.thought } }),
      ...(this.reflectedRefs.length && { reflectedRefs: [...this.reflectedRefs] }),
      h: this.h?.slice() ?? null, lastEventTs: this.lastEventTs,
      activeClueId: this.activeClueId, activeClueExpiresTs: this.activeClueExpiresTs,
      activeClueValence: this.activeClueValence, activeClueUrgency: this.activeClueUrgency,
      deliveredClueIds: [...this.deliveredClueIds], alarmInProgress: this.alarmInProgress,
      unansweredHookActive: this.unansweredHookActive, partnerBusyActive: this.partnerBusyActive,
    };
  }

  loadState(state: CfcState): void {
    const validTime = (value: string | null) =>
      value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
    const crossDimLegacyH = this.v43 && state.h !== null && Array.isArray(state.h)
      && (state.h.length === 24 || state.h.length === 32 || state.h.length === 48) && state.h.length !== this.hiddenDim && state.h.every(Number.isFinite);
    if ((state.h !== null && !crossDimLegacyH && (!Array.isArray(state.h) || state.h.length !== this.hiddenDim || !state.h.every(Number.isFinite))) ||
        (state.h === null) !== (state.lastEventTs === null) ||
        !validTime(state.lastEventTs) || !validTime(state.activeClueExpiresTs) ||
        (state.activeClueId !== null && typeof state.activeClueId !== "string") ||
        !Number.isFinite(state.activeClueValence) || Math.abs(state.activeClueValence) > 1 ||
        !Number.isFinite(state.activeClueUrgency) || state.activeClueUrgency < 0 || state.activeClueUrgency > 1 ||
        !Array.isArray(state.deliveredClueIds) || !state.deliveredClueIds.every(id => typeof id === "string") ||
        ![state.alarmInProgress, state.unansweredHookActive, state.partnerBusyActive].every(b => typeof b === "boolean")) {
      throw new TypeError("Invalid CfC checkpoint");
    }
    const thought = crossDimLegacyH ? undefined : state.thought;
    if ((thought !== undefined && (!thought || !thought.ts || !validTime(thought.ts) ||
        state.lastEventTs === null || Date.parse(thought.ts) > Date.parse(state.lastEventTs) ||
        !(thought.ref === null || typeof thought.ref === 'string' && !!thought.ref.trim()) ||
        ![thought.pulseV, thought.pulseA, thought.urgency].every(n => Number.isFinite(n) && Math.abs(n) <= 1) || thought.urgency < 0 ||
        (thought.valence !== undefined && (!Number.isFinite(thought.valence) || Math.abs(thought.valence) > 1)))) ||
        (state.reflectedRefs !== undefined && (!Array.isArray(state.reflectedRefs) || !state.reflectedRefs.every(id => typeof id === 'string')))) {
      throw new TypeError('Invalid CfC reflection checkpoint');
    }
    this.thought = thought && { ...thought, valence: thought.valence ?? thought.pulseV };
    this.reflectedRefs = [...(state.reflectedRefs ?? [])];
    this.h = crossDimLegacyH ? null : (state.h?.slice() ?? null);
    this.lastEventTs = crossDimLegacyH ? null : state.lastEventTs;
    this.activeClueId = state.activeClueId;
    this.activeClueExpiresTs = state.activeClueExpiresTs;
    this.activeClueValence = state.activeClueValence;
    this.activeClueUrgency = state.activeClueUrgency;
    this.deliveredClueIds = new Set(state.deliveredClueIds);
    this.alarmInProgress = state.alarmInProgress;
    this.unansweredHookActive = state.unansweredHookActive;
    this.partnerBusyActive = state.partnerBusyActive;
    this.partnerRepliedSinceEvent = false;
  }

  private clueStatus(
    curMs: number,
    clueExpiresOverride?: string | null
  ): { valid: boolean; expired: boolean; alreadyDelivered: boolean } {
    if (!this.activeClueId || !this.activeClueId.trim()) {
      return { valid: false, expired: false, alreadyDelivered: false };
    }
    if (this.deliveredClueIds.has(this.activeClueId)) {
      return { valid: false, expired: false, alreadyDelivered: true };
    }
    const expStr =
      clueExpiresOverride && clueExpiresOverride.trim() ? clueExpiresOverride : this.activeClueExpiresTs;
    if (expStr && curMs > Date.parse(expStr)) {
      return { valid: false, expired: true, alreadyDelivered: false };
    }
    return { valid: true, expired: false, alreadyDelivered: false };
  }

  private thoughtContext(
    curMs: number,
    clueExpiresOverride?: string | null,
    expressed?: string,
    canRead?: (ref: string) => boolean
  ) {
    const { valid: hasClue, expired: clueExpired, alreadyDelivered } = this.clueStatus(curMs, clueExpiresOverride);
    const th = this.thought;
    const validThought = Boolean(th && expressed !== th.ts && (th.ref === null || !canRead || canRead(th.ref)));
    if (validThought && th) {
      return {
        hasThought: true,
        hasReflectionThought: true,
        hasClue,
        ctxV: clamp(th.valence ?? th.pulseV, -1.0, 1.0),
        ctxU: clamp(th.urgency, 0.0, 1.0),
        clueExpired,
        alreadyDelivered,
      };
    }
    if (hasClue) {
      return {
        hasThought: true,
        hasReflectionThought: false,
        hasClue: true,
        ctxV: clamp(this.activeClueValence, -1.0, 1.0),
        ctxU: clamp(this.activeClueUrgency, 0.0, 1.0),
        clueExpired,
        alreadyDelivered,
      };
    }
    return {
      hasThought: false,
      hasReflectionThought: false,
      hasClue: false,
      ctxV: 0.0,
      ctxU: 0.0,
      clueExpired,
      alreadyDelivered,
    };
  }

  private rawFeat(
    hour: number,
    minute: number,
    pv: number,
    pa: number,
    isHook: number,
    isReply: number,
    isExpr: number,
    isRefl: number,
    waitingReply: number,
    hasThought: number,
    ctxV: number,
    ctxU: number
  ): number[] {
    const hourF = hour + minute / 60.0;
    const cv = hasThought > 0.5 ? clamp(ctxV, -1.0, 1.0) : 0.0;
    const cu = hasThought > 0.5 ? clamp(ctxU, 0.0, 1.0) : 0.0;
    return [
      clamp(pv, -1.0, 1.0),
      clamp(pa, -1.0, 1.0),
      isHook,
      isReply,
      isExpr,
      isRefl,
      waitingReply,
      hasThought,
      cv,
      cu,
      Math.sin((2.0 * Math.PI * hourF) / 24.0),
      Math.cos((2.0 * Math.PI * hourF) / 24.0),
    ];
  }

  private stepNet(
    feat: number[],
    hx: number[] | null,
    dtHours: number
  ): { v: number; a: number; uExpr: number; uRefl: number; replyExpect?: number; hNext: number[] } {
    const hPrev = hx ?? new Array<number>(this.hiddenDim).fill(0.0);
    const dt = Math.max(0.0, dtHours);
    const w = this.w;

    let z = linear(feat.concat(hPrev), w["cell.backbone.0.weight"], w["cell.backbone.0.bias"]);
    z = layerNorm(z, w["cell.backbone.1.weight"], w["cell.backbone.1.bias"]);
    z = silu(z);

    const f1 = linear(z, w["cell.ff1.weight"], w["cell.ff1.bias"]).map(Math.tanh);
    const f2 = linear(z, w["cell.ff2.weight"], w["cell.ff2.bias"]).map(Math.tanh);
    const ta = linear(z, w["cell.time_a.weight"], w["cell.time_a.bias"]);
    const tb = linear(z, w["cell.time_b.weight"], w["cell.time_b.bias"]);

    const hNext = new Array<number>(this.hiddenDim);
    for (let i = 0; i < this.hiddenDim; i++) {
      const rate = softplus(ta[i]);
      const tInterp = sigmoid(rate * dt + tb[i]);
      const decay = Math.exp(-rate * dt);
      hNext[i] = decay * hPrev[i] + (1.0 - decay) * (f1[i] * (1.0 - tInterp) + f2[i] * tInterp);
    }

    let ah = linear(hNext, w["affect_head.0.weight"], w["affect_head.0.bias"]);
    ah = layerNorm(ah, w["affect_head.1.weight"], w["affect_head.1.bias"]);
    ah = gelu(ah);
    const vaRaw = linear(ah, w["affect_head.3.weight"], w["affect_head.3.bias"]);
    const v = Math.tanh(vaRaw[0]);
    const a = Math.tanh(vaRaw[1]);

    let replyExpect: number | undefined;
    let urgeInput: number[];
    if (this.v43) {
      urgeInput = hNext.concat([v, a, feat[7], feat[8], feat[9]]);
    } else if (this.hasExpectHead) {
      let eh = linear(hNext, w["expect_head.0.weight"], w["expect_head.0.bias"]);
      eh = layerNorm(eh, w["expect_head.1.weight"], w["expect_head.1.bias"]);
      eh = gelu(eh);
      const expRaw = linear(eh, w["expect_head.3.weight"], w["expect_head.3.bias"]);
      replyExpect = sigmoid(expRaw[0]);
      urgeInput = hNext.concat([v, a, replyExpect, feat[7], feat[8], feat[9]]);
    } else {
      urgeInput = hNext.concat([v, a, feat[6], feat[7], feat[8], feat[9]]);
    }

    let uh = linear(urgeInput, w["urge_head.0.weight"], w["urge_head.0.bias"]);
    uh = layerNorm(uh, w["urge_head.1.weight"], w["urge_head.1.bias"]);
    uh = gelu(uh);
    const uRaw = linear(uh, w["urge_head.3.weight"], w["urge_head.3.bias"]);
    return {
      v, a, uExpr: sigmoid(uRaw[0]), uRefl: sigmoid(uRaw[1]),
      ...(replyExpect !== undefined && { replyExpect }),
      hNext,
    };
  }

  // Stop the old wait immediately, without a second recurrent step for this input.
  public partnerArrived(busy = false): void {
    this.thought = undefined;
    if (this.v43 || this.hasExpectHead) {
      this.unansweredHookActive = false;
      this.partnerBusyActive = false;
      this.partnerRepliedSinceEvent = true;
      return;
    }
    this.unansweredHookActive = false;
    this.partnerBusyActive = busy;
  }

  private resolveExpectPulse(event: AffectEventV3): number {
    if (typeof event.reach_impulse === 'number' && Number.isFinite(event.reach_impulse)) {
      return clamp(event.reach_impulse, 0.0, 1.0);
    }
    if (typeof event.expect_reply === 'number' && Number.isFinite(event.expect_reply)) {
      return clamp(event.expect_reply, 0.0, 1.0);
    }
    if (typeof event.expectsReply === 'boolean') {
      return event.expectsReply ? 0.65 : 0.0;
    }
    return event.type === 'self_emotional_hook' ? 0.65 : 0.0;
  }

  public onEvent(event: AffectEventV3): void {
    this.partnerRepliedSinceEvent = false;
    const { hour, minute, epochMs: curMs } = parseLocalHourMin(event.ts, this.timeZone);
    const rawDt = this.lastEventTs ? Math.max(0.0, (curMs - Date.parse(this.lastEventTs)) / 3600000.0) : 0.25;
    const preFlow = this.jumpFlow && this.lastEventTs !== null && rawDt > 0
      ? this.thoughtContext(curMs)
      : undefined;
    const dtHours = this.v43 ? Math.max(1.0 / 60.0, rawDt) : Math.max(0.25, rawDt);
    let pv = event.pulse_v ?? 0.0;
    let pa = event.pulse_a ?? 0.0;
    let isHook = (this.v43 || this.hasExpectHead) ? this.resolveExpectPulse(event) : 0.0;
    let isReply = 0.0;
    let isExpr = 0.0;
    let isRefl = 0.0;
    let isSoloOrGroup = 0.0;

    if (event.type === 'reflected') {
      isRefl = 1.0;
      if (this.v43 || this.hasExpectHead) isHook = 0.0;
      const urgency = event.clue_urgency ?? 0;
      const cval = event.clue_valence;
      if (![event.pulse_v, event.pulse_a].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1) ||
          !Number.isFinite(urgency) || urgency < 0 || urgency > 1 ||
          (cval != null && (!Number.isFinite(cval) || Math.abs(cval) > 1)) ||
          (event.clue_id != null && !event.clue_id.trim())) {
        throw new RangeError('Invalid reflection pulse');
      }
      const ref = event.clue_id?.trim() || null;
      this.thought = {
        ts: event.ts,
        ref,
        pulseV: clamp(pv, -1, 1),
        pulseA: clamp(pa, -1, 1),
        valence: clamp(cval ?? pv, -1, 1),
        urgency: clamp(urgency, 0, 1),
      };
      if (ref) this.reflectedRefs = [...this.reflectedRefs, ref].slice(-64);
      this.activeClueId = null;
      this.activeClueExpiresTs = null;
      this.activeClueValence = 0.25;
      this.activeClueUrgency = 0.35;
    } else if (event.type === 'expression_sent') {
      isExpr = 1.0;
      this.thought = undefined;
      if (event.clue_id?.trim()) this.deliveredClueIds.add(event.clue_id.trim());
      if (this.v43) {
        this.unansweredHookActive = false;
      } else if (!this.hasExpectHead) {
        this.unansweredHookActive = !!event.expectsReply;
        isHook = event.expectsReply ? 1.0 : 0.0;
      }
    } else if (event.type === "self_emotional_hook") {
      if (this.v43) {
        isReply = 1.0;
        this.unansweredHookActive = true;
      } else if (!this.hasExpectHead) {
        isHook = 1.0;
        this.unansweredHookActive = true;
        this.partnerBusyActive = false;
      }
      this.thought = undefined;
      pv = event.pulse_v ?? -0.22;
      pa = event.pulse_a ?? 0.55;
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "partner_reply") {
      isReply = 1.0;
      this.thought = undefined;
      this.unansweredHookActive = this.v43 ? isHook >= 0.6 : false;
      this.partnerBusyActive = false;
      pv = event.pulse_v ?? 0.45;
      pa = event.pulse_a ?? -0.35;
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "calm_chat_closed") {
      isReply = 1.0;
      if (this.v43) isHook = 0.0;
      this.thought = undefined;
      this.unansweredHookActive = false;
      this.partnerBusyActive = false;
      pv = event.pulse_v ?? 0.08;
      pa = event.pulse_a ?? -0.05;
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "self_followup_sent") {
      isExpr = 1.0;
      this.thought = undefined;
      if (this.v43) this.unansweredHookActive = false;
      else if (!this.hasExpectHead && event.expectsReply !== undefined) this.unansweredHookActive = event.expectsReply;
      pv = event.pulse_v ?? -0.1;
      pa = event.pulse_a ?? -0.18;
    } else if (event.type === "partner_declared_busy") {
      isReply = 1.0;
      if (this.v43) isHook = 0.0;
      this.thought = undefined;
      this.unansweredHookActive = false;
      if (!this.v43 && !this.hasExpectHead) this.partnerBusyActive = true;
      pv = event.pulse_v ?? -0.05;
      pa = event.pulse_a ?? ((this.v43 || this.hasExpectHead) ? -0.25 : -0.5);
    } else if (event.type === "group_chat") {
      isSoloOrGroup = 1.0;
      isHook = 0.0; // Never bleed group-chat prompts into private partner outreach
    } else if (
      event.type === "time_phase_shift" ||
      event.type === "schedule_reminder" ||
      event.type === "memory_fragment_spark"
    ) {
      isSoloOrGroup = 1.0;
      // Routine alarms preserve an active reflection thought, while a new solo high-reach event supersedes stale thoughts.
      if (event.type !== "schedule_reminder" || (this.v43 && isHook >= 0.6)) this.thought = undefined;
      pv =
        event.pulse_v ??
        (event.type === "time_phase_shift" ? 0.08 : event.type === "schedule_reminder" ? 0.12 : 0.28);
      pa =
        event.pulse_a ??
        (event.type === "time_phase_shift" ? 0.12 : event.type === "schedule_reminder" ? 0.22 : 0.36);
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "clue_handed_off") {
      isExpr = 1.0;
      this.thought = undefined;
      const cid = (event.clue_id || this.activeClueId || "").trim();
      if (cid) this.deliveredClueIds.add(cid);
      if (!this.v43 && !this.hasExpectHead && event.expectsReply !== undefined) this.unansweredHookActive = event.expectsReply;
      pv = event.pulse_v ?? 0.05;
      pa = event.pulse_a ?? -0.2;
    } else if (event.type === "alarm_started") {
      this.alarmInProgress = true;
    } else if (event.type === "alarm_ended") {
      this.alarmInProgress = false;
    }

    if (event.type !== 'reflected') {
      if (event.clue_valence != null) this.activeClueValence = clamp(event.clue_valence, -1, 1);
      if (event.clue_urgency != null) this.activeClueUrgency = clamp(event.clue_urgency, 0, 1);
    }
    const { hasThought, ctxV, ctxU } = this.thoughtContext(curMs);
    const slot6 = this.v43 ? isSoloOrGroup
      : (!this.hasExpectHead && this.unansweredHookActive && !this.partnerBusyActive ? 1.0 : 0.0);
    const feat = this.rawFeat(hour, minute, pv, pa, isHook, isReply, isExpr, isRefl, slot6, hasThought ? 1.0 : 0.0, ctxV, ctxU);
    if (this.jumpFlow) {
      let hCur = this.h;
      if (preFlow) {
        const flowFeat = this.rawFeat(
          hour, minute, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
          preFlow.hasThought ? 1.0 : 0.0, preFlow.ctxV, preFlow.ctxU
        );
        hCur = this.stepNet(flowFeat, hCur, rawDt).hNext;
      }
      if (event.type !== 'alarm_started' && event.type !== 'alarm_ended') {
        hCur = this.stepNet(feat, hCur, 1.0).hNext;
      }
      this.h = hCur;
      if (hCur !== null) this.lastEventTs = event.ts;
      return;
    }
    const { hNext } = this.stepNet(feat, this.h, dtHours);
    this.h = hNext;
    this.lastEventTs = event.ts;
  }

  public evaluateRaw(
    nowTs: string,
    clueExpiresTs?: string | null,
    ctx?: ProbeContext
  ): RawAffectPoint {
    if (this.h === null) {
      return {
        valence: 0,
        arousal: 0,
        mood_label: "calm",
        expression_urge: 0,
        reflection_urge: 0,
        ...(this.hasExpectHead && { reply_expectation: 0 }),
      };
    }
    const { hour, minute, epochMs: curMs } = parseLocalHourMin(nowTs, this.timeZone);
    const dtHours = this.lastEventTs ? Math.max(0.0, (curMs - Date.parse(this.lastEventTs)) / 3600000.0) : 0.0;
    const { hasThought, ctxV, ctxU } = this.thoughtContext(curMs, clueExpiresTs, ctx?.expressed, ctx?.canRead);
    const waitingReply = !this.v43 && !this.hasExpectHead && this.unansweredHookActive && !this.partnerBusyActive && ctx?.waiting !== false;
    const feat = this.rawFeat(
      hour, minute, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
      waitingReply ? 1.0 : 0.0, hasThought ? 1.0 : 0.0, ctxV, ctxU
    );
    const { v, a, uExpr, uRefl, replyExpect } = this.stepNet(feat, this.h, dtHours);
    const r4 = (x: number) => Math.round(x * 10000) / 10000;
    return {
      valence: r4(v),
      arousal: r4(a),
      mood_label: mapVaToMoodLabel(v, a),
      expression_urge: r4(uExpr),
      reflection_urge: r4(uRefl),
      ...(replyExpect !== undefined && { reply_expectation: r4(replyExpect) }),
      ...(this.thought && { reflection_ts: this.thought.ts }),
    };
  }

  public selectAction(
    raw: RawAffectPoint,
    nowTs: string,
    clueExpiresTs?: string | null,
    alarmRunning = false,
    ctx?: ProbeContext
  ): AffectProbeResultV3 {
    const { hour, minute, epochMs: curMs } = parseLocalHourMin(nowTs, this.timeZone);
    const { expression_urge: uExpr, reflection_urge: uRefl } = raw;
    const base = {
      valence: raw.valence,
      arousal: raw.arousal,
      mood_label: raw.mood_label,
      expression_urge: uExpr,
      reflection_urge: uRefl,
      ...(raw.reply_expectation !== undefined && { reply_expectation: raw.reply_expectation }),
      followup_urge: uExpr,
      recall_urge: uRefl,
      ...(raw.reflection_ts && { reflection_ts: raw.reflection_ts }),
    };

    if (inSleepWindow(hour, minute, this.sleepWindow)) {
      return { ...base, action: "none", blocked_by: "sleep_window", clue_id: null };
    }
    const { hasThought, hasReflectionThought, hasClue } = this.thoughtContext(
      curMs, clueExpiresTs, ctx?.expressed, ctx?.canRead
    );
    const reflectionDue = ctx?.deferred || uRefl >= this.thrRecall;

    if (this.v43 || this.hasExpectHead) {
      const { reflection_ts: rawReflectionTs, ...baseNoReflTs } = base;
      if (this.alarmInProgress || alarmRunning) {
        return {
          ...baseNoReflTs, action: "none", blocked_by: "alarm_in_progress", clue_id: null,
          ...(reflectionDue && { defer_reflection: true as const }),
        };
      }
      const reflectionRef = hasReflectionThought && this.thought ? this.thought.ref : null;
      const thoughtBlocked = Boolean(this.thought && !hasReflectionThought);
      if (!this.partnerRepliedSinceEvent && uExpr >= this.thrExpression && !ctx?.deferred && !(ctx?.considered && reflectionDue)) {
        if (hasReflectionThought) {
          return { ...baseNoReflTs, ...(rawReflectionTs && { reflection_ts: rawReflectionTs }), action: "expression", blocked_by: null, clue_id: reflectionRef };
        }
        if (hasClue) {
          return { ...baseNoReflTs, action: "recall", blocked_by: null, clue_id: this.activeClueId };
        }
        if (!this.v43 && (raw.reply_expectation ?? 0) >= EXPECT_FOLLOWUP_THRESHOLD) {
          return { ...baseNoReflTs, action: "followup", blocked_by: null, clue_id: null };
        }
        if (!this.v43 || !thoughtBlocked || this.unansweredHookActive) {
          return { ...baseNoReflTs, action: "expression", blocked_by: null, clue_id: null };
        }
      }
      if (reflectionDue) {
        return { ...baseNoReflTs, action: "reflection", blocked_by: null, clue_id: hasClue ? this.activeClueId : null };
      }
      return { ...baseNoReflTs, action: "none", blocked_by: null, clue_id: null };
    }

    const waitingReply = this.unansweredHookActive && !this.partnerBusyActive && ctx?.waiting !== false;
    if (this.alarmInProgress || alarmRunning) {
      return {
        ...base, action: "none", blocked_by: "alarm_in_progress", clue_id: null,
        ...(reflectionDue && !this.partnerBusyActive && { defer_reflection: true as const }),
      };
    }
    if (this.partnerBusyActive) {
      return { ...base, action: "none", blocked_by: "partner_busy", clue_id: null };
    }

    const eligibleExpr = waitingReply || hasThought;
    const reflectionRef = hasReflectionThought && this.thought ? this.thought.ref : null;
    if (eligibleExpr && uExpr >= this.thrExpression && !ctx?.deferred && !(ctx?.considered && reflectionDue)) {
      if (hasReflectionThought && (!waitingReply || reflectionRef !== null)) {
        return { ...base, action: "expression", blocked_by: null, clue_id: reflectionRef };
      }
      if (waitingReply) {
        return { ...base, action: "followup", blocked_by: null, clue_id: null };
      }
      if (hasReflectionThought) {
        return { ...base, action: "expression", blocked_by: null, clue_id: reflectionRef };
      }
      if (hasClue) {
        return { ...base, action: "recall", blocked_by: null, clue_id: this.activeClueId };
      }
    }
    if (reflectionDue) {
      return { ...base, action: "reflection", blocked_by: null, clue_id: hasClue ? this.activeClueId : null };
    }
    return { ...base, action: "none", blocked_by: null, clue_id: null };
  }

  public probe(
    nowTs: string,
    _minutesToAlarm?: number | null, // Retain positional API for replay.
    clueExpiresTs?: string | null,
    alarmRunning = false,
    ctx?: ProbeContext
  ): AffectProbeResultV3 {
    if (this.h === null) {
      const { hour, minute } = parseLocalHourMin(nowTs, this.timeZone);
      const blocked = inSleepWindow(hour, minute, this.sleepWindow)
        ? "sleep_window"
        : (this.alarmInProgress || alarmRunning)
        ? "alarm_in_progress"
        : (!this.v43 && !this.hasExpectHead && this.partnerBusyActive)
        ? "partner_busy"
        : null;
      return {
        valence: 0,
        arousal: 0,
        mood_label: "calm",
        expression_urge: 0,
        reflection_urge: 0,
        ...(this.hasExpectHead && { reply_expectation: 0 }),
        followup_urge: 0,
        recall_urge: 0,
        action: "none",
        blocked_by: blocked,
        clue_id: null,
      };
    }
    const raw = this.evaluateRaw(nowTs, clueExpiresTs, ctx);
    return this.selectAction(raw, nowTs, clueExpiresTs, alarmRunning, ctx);
  }

  public probeRaw(
    nowTs: string,
    clueExpiresTs?: string | null,
    ctx?: ProbeContext
  ): readonly [number, number, number, number] {
    if (this.h === null) return [0, 0, 0, 0];
    const { hour, minute, epochMs: curMs } = parseLocalHourMin(nowTs, this.timeZone);
    const dtHours = this.lastEventTs ? Math.max(0.0, (curMs - Date.parse(this.lastEventTs)) / 3600000.0) : 0.0;
    const { hasThought, ctxV, ctxU } = this.thoughtContext(curMs, clueExpiresTs, ctx?.expressed, ctx?.canRead);
    const waitingReply = !this.v43 && !this.hasExpectHead && this.unansweredHookActive && !this.partnerBusyActive && ctx?.waiting !== false;
    const feat = this.rawFeat(
      hour, minute, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
      waitingReply ? 1.0 : 0.0, hasThought ? 1.0 : 0.0, ctxV, ctxU
    );
    const { v, a, uExpr, uRefl } = this.stepNet(feat, this.h, dtHours);
    return [v, a, uExpr, uRefl];
  }
}
