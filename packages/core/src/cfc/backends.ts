import type { AffectEventV3, AffectProbeResultV3, CfcState, CfcThresholds, ProbeContext } from './engine.ts';

export interface AffectPulse {
  pulse_v: number;
  pulse_a: number;
  clue_valence?: number;
  clue_urgency?: number;
}

export interface BackendCapabilities {
  receivesInnerVoice: boolean;
  receivesConversation: boolean;
  receivesMemoryExcerpt: boolean;
  receivesNumericState: boolean;
  supportsDream: boolean;
  supportsCancellation: boolean;
}

export interface AffectScorerBackend {
  readonly id: string;
  readonly inlineMode: boolean;
  readonly capabilities: Readonly<BackendCapabilities>;
  scoreTurn?(input: { context: string; innerVoice: string; hasMemory?: boolean }, signal: AbortSignal): Promise<AffectPulse>;
  health(): { ok: boolean; detail?: string };
  close(): void;
}

export interface RawAffectPoint {
  valence: number;
  arousal: number;
  mood_label: string;
  expression_urge: number;
  reflection_urge: number;
  reply_expectation?: number;
  reflection_ts?: string;
}

export interface AffectEngineBackend {
  readonly engineType: string;
  readonly engineWeightsId: string;
  readonly capabilities: Readonly<BackendCapabilities>;
  thresholds(): { recall: number; expression: number };
  setThresholds(next: CfcThresholds): void;
  setSleepWindow?(window: [string, string]): void;
  setDreamBiases?(biases?: readonly [number, number, number, number]): void;
  dumpState(): CfcState;
  loadState(state: CfcState): void;
  partnerArrived(busy?: boolean): void;
  onEvent(event: AffectEventV3): void;
  evaluateRaw(nowTs: string, clueExpiresTs?: string | null, ctx?: ProbeContext): RawAffectPoint;
  probe(nowTs: string, minutesToAlarm?: number | null, clueExpiresTs?: string | null, alarmRunning?: boolean, ctx?: ProbeContext): AffectProbeResultV3;
  probeRaw(nowTs: string, clueExpiresTs?: string | null, ctx?: ProbeContext): readonly [number, number, number, number];
}
