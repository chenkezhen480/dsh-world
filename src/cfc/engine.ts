/**
 * DSH-World Dual-Axis Continuous-Time Affect CfC v3 Runtime (Zero-Dependency TypeScript).
 *
 * Outputs live continuous emotional coordinates (valence, arousal) in [-1, +1]^2
 * + mood_label + action decision, with ZERO leaked decay formulas in input.
 */

export interface VACfCWeightsV3 {
  version: string;
  input_dim: number;
  hidden_dim: number;
  backbone_units: number;
  thr_followup: number;
  thr_recall: number;
  sleep_window_local: [string, string];
  near_alarm_yield_min: number;
  weights: Record<string, number[] | number[][]>;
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
    | "memory_fragment_spark"
    | "clue_handed_off"
    | "alarm_started"
    | "alarm_ended";
  pulse_v?: number;
  pulse_a?: number;
  clue_valence?: number | null;
  clue_urgency?: number | null;
  // v2: the recipient of a delivered proactive message may still owe a reply.
  expectsReply?: boolean;
  clue_id?: string | null;
  expires_ts?: string | null;
}

export interface AffectProbeResultV3 {
  valence: number;
  arousal: number;
  mood_label: string;
  followup_urge: number;
  recall_urge: number;
  action: "none" | "followup" | "recall";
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

function parseLocalHourMin(isoTs: string): { hour: number; minute: number; epochMs: number } {
  const m = isoTs.match(/T(\d{2}):(\d{2})/);
  const hour = m ? parseInt(m[1], 10) : new Date(isoTs).getHours();
  const minute = m ? parseInt(m[2], 10) : new Date(isoTs).getMinutes();
  return { hour, minute, epochMs: Date.parse(isoTs) };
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

// pv, pa, hook, reply, followup, hasClue, clueValence, clueUrgency, sinTod, cosTod
const inputDim = 10;

export interface CfcState {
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
export interface CfcThresholds { followup?: number; recall?: number }
export const validCfcThreshold = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= MIN_CFC_THRESHOLD && value <= MAX_CFC_THRESHOLD;

export class VACfCEngineV3TS {
  private readonly hiddenDim: number;
  private thrFollowup: number;
  private thrRecall: number;
  private readonly sleepWindow: [string, string];
  private readonly nearAlarmYieldMin: number;
  private w: Record<string, any>;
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

  constructor(weightsJson: VACfCWeightsV3, sleepWindowOverride?: [string, string], thresholds?: CfcThresholds) {
    if (weightsJson.input_dim !== inputDim) {
      throw new RangeError(`VA-CfC v3.2 expects input_dim=${inputDim}, got ${weightsJson.input_dim}`);
    }
    this.hiddenDim = weightsJson.hidden_dim;
    this.thrFollowup = weightsJson.thr_followup ?? DEFAULT_CFC_THRESHOLD;
    this.thrRecall = weightsJson.thr_recall ?? DEFAULT_CFC_THRESHOLD;
    if (thresholds) this.setThresholds(thresholds);
    this.sleepWindow = sleepWindowOverride ?? weightsJson.sleep_window_local ?? ["00:00", "07:00"];
    this.nearAlarmYieldMin = weightsJson.near_alarm_yield_min ?? 20.0;
    this.w = weightsJson.weights;
    const a = this.w['affect_head.3.bias'], u = this.w['urge_head.3.bias'];
    this.factoryBiases = [a[0], a[1], u[0], u[1]];
  }

  thresholds(): { followup: number; recall: number } {
    return { followup: this.thrFollowup, recall: this.thrRecall };
  }

  setThresholds(next: CfcThresholds): void {
    if (next.followup !== undefined) {
      if (!validCfcThreshold(next.followup)) throw new RangeError(`Invalid CfC followup threshold: ${next.followup}`);
      this.thrFollowup = next.followup;
    }
    if (next.recall !== undefined) {
      if (!validCfcThreshold(next.recall)) throw new RangeError(`Invalid CfC recall threshold: ${next.recall}`);
      this.thrRecall = next.recall;
    }
  }

  // Only these output biases can change; hidden coordinates and their meaning stay unchanged.
  setDreamBiases(biases = this.factoryBiases): void {
    if (biases.length !== 4 || !biases.every((value, i) => Number.isFinite(value) && Math.abs(value-this.factoryBiases[i]) <= 0.075)) {
      throw new RangeError('Invalid CfC dream readout biases');
    }
    this.w = { ...this.w, 'affect_head.3.bias': [biases[0], biases[1]], 'urge_head.3.bias': [biases[2], biases[3]] };
  }

  dumpState(): CfcState {
    return {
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
    if ((state.h !== null && (!Array.isArray(state.h) || state.h.length !== this.hiddenDim || !state.h.every(Number.isFinite))) ||
        (state.h === null) !== (state.lastEventTs === null) ||
        !validTime(state.lastEventTs) || !validTime(state.activeClueExpiresTs) ||
        (state.activeClueId !== null && typeof state.activeClueId !== "string") ||
        !Number.isFinite(state.activeClueValence) || Math.abs(state.activeClueValence) > 1 ||
        !Number.isFinite(state.activeClueUrgency) || state.activeClueUrgency < 0 || state.activeClueUrgency > 1 ||
        !Array.isArray(state.deliveredClueIds) || !state.deliveredClueIds.every(id => typeof id === "string") ||
        ![state.alarmInProgress, state.unansweredHookActive, state.partnerBusyActive].every(b => typeof b === "boolean")) {
      throw new TypeError("Invalid CfC checkpoint");
    }
    this.h = state.h?.slice() ?? null;
    this.lastEventTs = state.lastEventTs;
    this.activeClueId = state.activeClueId;
    this.activeClueExpiresTs = state.activeClueExpiresTs;
    this.activeClueValence = state.activeClueValence;
    this.activeClueUrgency = state.activeClueUrgency;
    this.deliveredClueIds = new Set(state.deliveredClueIds);
    this.alarmInProgress = state.alarmInProgress;
    this.unansweredHookActive = state.unansweredHookActive;
    this.partnerBusyActive = state.partnerBusyActive;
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

  private rawFeat(
    hour: number,
    minute: number,
    pv: number,
    pa: number,
    isHook: number,
    isReply: number,
    isFu: number,
    hasClue: number
  ): number[] {
    const hourF = hour + minute / 60.0;
    return [
      Math.max(-1.0, Math.min(1.0, pv)),
      Math.max(-1.0, Math.min(1.0, pa)),
      isHook,
      isReply,
      isFu,
      hasClue,
      hasClue ? this.activeClueValence : 0,
      hasClue ? this.activeClueUrgency : 0,
      Math.sin((2.0 * Math.PI * hourF) / 24.0),
      Math.cos((2.0 * Math.PI * hourF) / 24.0),
    ];
  }

  private stepNet(
    feat: number[],
    hx: number[] | null,
    dtHours: number
  ): { v: number; a: number; uf: number; ur: number; hNext: number[] } {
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

    let uh = linear(hNext.concat([v, a, feat[5], feat[6], feat[7]]), w["urge_head.0.weight"], w["urge_head.0.bias"]);
    uh = layerNorm(uh, w["urge_head.1.weight"], w["urge_head.1.bias"]);
    uh = gelu(uh);
    const uRaw = linear(uh, w["urge_head.3.weight"], w["urge_head.3.bias"]);
    return { v, a, uf: sigmoid(uRaw[0]), ur: sigmoid(uRaw[1]), hNext };
  }

  // Stop the old wait immediately, without a second recurrent step for this input.
  public partnerArrived(busy = false): void {
    this.unansweredHookActive = false;
    this.partnerBusyActive = busy;
  }

  public onEvent(event: AffectEventV3): void {
    const { hour, minute, epochMs: curMs } = parseLocalHourMin(event.ts);
    const rawDt = this.lastEventTs ? Math.max(0.0, (curMs - Date.parse(this.lastEventTs)) / 3600000.0) : 0.25;
    const dtHours = Math.max(0.25, rawDt);
    let pv = event.pulse_v ?? 0.0;
    let pa = event.pulse_a ?? 0.0;
    let isHook = 0.0;
    let isReply = 0.0;
    let isFu = 0.0;

    if (event.type === "self_emotional_hook") {
      isHook = 1.0;
      this.unansweredHookActive = true;
      this.partnerBusyActive = false;
      pv = event.pulse_v ?? -0.22;
      pa = event.pulse_a ?? 0.55;
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "partner_reply") {
      isReply = 1.0;
      this.unansweredHookActive = false;
      this.partnerBusyActive = false;
      pv = event.pulse_v ?? 0.45;
      pa = event.pulse_a ?? -0.35;
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "calm_chat_closed") {
      isReply = 1.0;
      this.unansweredHookActive = false;
      this.partnerBusyActive = false;
      pv = event.pulse_v ?? 0.08;
      pa = event.pulse_a ?? -0.05;
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "self_followup_sent") {
      if (event.expectsReply !== undefined) this.unansweredHookActive = event.expectsReply;
      isFu = 1.0;
      pv = event.pulse_v ?? -0.1;
      pa = event.pulse_a ?? -0.18;
    } else if (event.type === "partner_declared_busy") {
      isReply = 1.0;
      this.unansweredHookActive = false;
      this.partnerBusyActive = true;
      pv = event.pulse_v ?? -0.05;
      pa = event.pulse_a ?? -0.5;
    } else if (
      event.type === "time_phase_shift" ||
      event.type === "schedule_reminder" ||
      event.type === "memory_fragment_spark"
    ) {
      pv =
        event.pulse_v ??
        (event.type === "time_phase_shift" ? 0.08 : event.type === "schedule_reminder" ? 0.12 : 0.28);
      pa =
        event.pulse_a ??
        (event.type === "time_phase_shift" ? 0.12 : event.type === "schedule_reminder" ? 0.22 : 0.36);
      if (event.clue_id !== undefined) this.activeClueId = event.clue_id || null;
      if (event.expires_ts !== undefined) this.activeClueExpiresTs = event.expires_ts || null;
    } else if (event.type === "clue_handed_off") {
      const cid = (event.clue_id || this.activeClueId || "").trim();
      if (cid) this.deliveredClueIds.add(cid);
      if (event.expectsReply !== undefined) this.unansweredHookActive = event.expectsReply;
      pv = event.pulse_v ?? 0.05;
      pa = event.pulse_a ?? -0.2;
    } else if (event.type === "alarm_started") {
      this.alarmInProgress = true;
    } else if (event.type === "alarm_ended") {
      this.alarmInProgress = false;
    }

    if (event.clue_valence != null) this.activeClueValence = Math.max(-1, Math.min(1, event.clue_valence));
    if (event.clue_urgency != null) this.activeClueUrgency = Math.max(0, Math.min(1, event.clue_urgency));
    const { valid } = this.clueStatus(curMs);
    const feat = this.rawFeat(hour, minute, pv, pa, isHook, isReply, isFu, valid ? 1.0 : 0.0);
    const { hNext } = this.stepNet(feat, this.h, dtHours);
    this.h = hNext;
    this.lastEventTs = event.ts;
  }

  public probe(
    nowTs: string,
    minutesToAlarm?: number | null,
    clueExpiresTs?: string | null,
    alarmRunning = false
  ): AffectProbeResultV3 {
    const { hour, minute, epochMs: curMs } = parseLocalHourMin(nowTs);
    const dtHours = this.lastEventTs ? Math.max(0.0, (curMs - Date.parse(this.lastEventTs)) / 3600000.0) : 0.0;
    const { valid: hasClue, expired: clueExpired, alreadyDelivered } = this.clueStatus(curMs, clueExpiresTs);
    const feat = this.rawFeat(hour, minute, 0.0, 0.0, 0.0, 0.0, 0.0, hasClue ? 1.0 : 0.0);
    const { v, a, uf, ur } = this.stepNet(feat, this.h, dtHours);
    const r4 = (x: number) => Math.round(x * 10000) / 10000;

    const base = {
      valence: r4(v),
      arousal: r4(a),
      mood_label: mapVaToMoodLabel(v, a),
      followup_urge: r4(uf),
      recall_urge: r4(ur),
    };

    if (inSleepWindow(hour, minute, this.sleepWindow)) {
      return { ...base, action: "none", blocked_by: "sleep_window", clue_id: null };
    }
    if (this.alarmInProgress || alarmRunning) {
      return { ...base, action: "none", blocked_by: "alarm_in_progress", clue_id: null };
    }
    if (minutesToAlarm !== null && minutesToAlarm !== undefined && minutesToAlarm <= this.nearAlarmYieldMin) {
      return { ...base, action: "none", blocked_by: "near_alarm", clue_id: null };
    }
    if (!this.partnerBusyActive && this.unansweredHookActive && uf >= this.thrFollowup) {
      return { ...base, action: "followup", blocked_by: null, clue_id: null };
    }
    if (ur >= this.thrRecall) {
      if (hasClue && this.activeClueId) {
        return { ...base, action: "recall", blocked_by: null, clue_id: this.activeClueId };
      }
      const blocked = alreadyDelivered ? "clue_already_delivered" : clueExpired ? "clue_expired" : "no_valid_clue";
      return { ...base, action: "none", blocked_by: blocked, clue_id: null };
    }
    const blocked = this.partnerBusyActive
      ? "partner_busy"
      : alreadyDelivered
      ? "clue_already_delivered"
      : clueExpired
      ? "clue_expired"
      : null;
    return { ...base, action: "none", blocked_by: blocked, clue_id: null };
  }
}


export interface SemanticVAHeadWeights {
  version: string;
  backbone: string;
  mrl_dim: number;
  instruction: string;
  clue_tone_prototypes?: { lighthearted: number[]; caring_urgent: number[] };
  weights: {
    "net.0.weight": number[][];
    "net.0.bias": number[];
    "net.1.weight": number[];
    "net.1.bias": number[];
    "net.4.weight": number[][];
    "net.4.bias": number[];
  };
}

export class PureTSSemanticVAHead {
  private readonly cfg: SemanticVAHeadWeights;
  constructor(weights: SemanticVAHeadWeights) {
    this.cfg = weights;
  }

  formatForEmbedding(prevText: string | null | undefined, currText: string): string {
    const p = prevText && prevText.trim().length > 0 ? prevText.trim() : "(none)";
    return `${this.cfg.instruction}Prev: ${p}\nCurr: ${currText.trim()}`;
  }

  predictVA(embedding: number[]): { pulse_v: number; pulse_a: number } {
    const d = this.cfg.mrl_dim || 128;
    if (embedding.length < d) {
      throw new Error(`Expected embedding dim >= ${d}, got ${embedding.length}`);
    }
    const vec = embedding.slice(0, d);
    let normSq = 0;
    for (let i = 0; i < d; i++) normSq += vec[i] * vec[i];
    const norm = Math.sqrt(normSq);
    if (norm > 1e-12) {
      for (let i = 0; i < d; i++) vec[i] /= norm;
    }
    const w = this.cfg.weights;
    let h = linear(vec, w["net.0.weight"], w["net.0.bias"]);
    h = layerNorm(h, w["net.1.weight"], w["net.1.bias"]);
    h = gelu(h);
    const out = linear(h, w["net.4.weight"], w["net.4.bias"]);
    return { pulse_v: Math.tanh(out[0]), pulse_a: Math.tanh(out[1]) };
  }

  predictClueTone(embedding: number[]): { clue_valence: number; clue_urgency: number } {
    const d = this.cfg.mrl_dim || 128;
    const vec = embedding.slice(0, d);
    let normSq = 0;
    for (let i = 0; i < d; i++) normSq += vec[i] * vec[i];
    const norm = Math.sqrt(normSq);
    if (norm > 1e-12) for (let i = 0; i < d; i++) vec[i] /= norm;
    const protos = this.cfg.clue_tone_prototypes;
    if (protos && protos.lighthearted && protos.caring_urgent) {
      let dotL = 0, dotC = 0;
      for (let i = 0; i < d; i++) {
        dotL += vec[i] * protos.lighthearted[i];
        dotC += vec[i] * protos.caring_urgent[i];
      }
      const diff = dotL - dotC;
      const clue_valence = Math.max(-0.8, Math.min(0.8, Math.tanh(diff * 5.0)));
      const clue_urgency = Math.max(0.12, Math.min(0.95, 0.5 - 0.45 * Math.tanh(diff * 6.0)));
      return { clue_valence, clue_urgency };
    }
    const { pulse_v, pulse_a } = this.predictVA(vec);
    const clue_urgency = Math.max(0.12, Math.min(0.95, pulse_v < 0 ? 0.55 + 0.4 * Math.abs(pulse_v) : 0.2 + 0.15 * Math.max(0, pulse_a)));
    return { clue_valence: pulse_v, clue_urgency };
  }
}
