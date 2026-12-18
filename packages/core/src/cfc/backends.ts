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

export interface AffectIdentity {
  engineType: string;
  engineWeightsId: string;
  stateSchemaVersion: number;
  scorerId: string;
  calibrationId: string;
  policyVersion: string;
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
  reflection_ts?: string;
}

export interface AffectPolicyConfig {
  enabled?: boolean;
  reflectionMinCooldownMinutes?: number;
  reflectionRecoveryMinutes?: number;
  unansweredDecay?: number;
  maxUnanswered?: number;
}

export interface AffectPolicyState {
  lastReflectionAt?: string;
  lastConfirmedExpressionAt?: string;
  unansweredProactiveCount: number;
  lastPartnerArrivalAt?: string;
}

export const DEFAULT_AFFECT_POLICY: Required<AffectPolicyConfig> = Object.freeze({
  enabled: false,
  reflectionMinCooldownMinutes: 30,
  reflectionRecoveryMinutes: 45,
  unansweredDecay: 0.72,
  maxUnanswered: 3,
});

export function emptyPolicyState(): AffectPolicyState {
  return { unansweredProactiveCount: 0 };
}

export interface PolicyEvaluation {
  expression_urge: number;
  reflection_urge: number;
  reflectionBlockedReason?: 'reflection_cooldown';
  expressionBlockedReason?: 'max_unanswered';
}

/**
 * Pure policy transform placed strictly between raw model evaluation and action arbitration.
 * Never mutates raw model weights, hidden state `h`, or Dream training targets.
 */
export function applyAffectPolicy(
  raw: Pick<RawAffectPoint, 'expression_urge' | 'reflection_urge'>,
  policyState: Readonly<AffectPolicyState> | undefined,
  config: Readonly<AffectPolicyConfig> | undefined,
  nowMs: number,
): PolicyEvaluation {
  if (!config?.enabled) {
    return { expression_urge: raw.expression_urge, reflection_urge: raw.reflection_urge };
  }
  const minCooldownMin = Math.max(0, config.reflectionMinCooldownMinutes ?? DEFAULT_AFFECT_POLICY.reflectionMinCooldownMinutes);
  const recoveryMin = Math.max(0, config.reflectionRecoveryMinutes ?? DEFAULT_AFFECT_POLICY.reflectionRecoveryMinutes);
  const decay = Math.min(1, Math.max(0.05, config.unansweredDecay ?? DEFAULT_AFFECT_POLICY.unansweredDecay));
  const maxUnanswered = Math.max(1, Math.floor(config.maxUnanswered ?? DEFAULT_AFFECT_POLICY.maxUnanswered));

  let uRefl = raw.reflection_urge;
  let reflectionBlockedReason: 'reflection_cooldown' | undefined;
  if (policyState?.lastReflectionAt) {
    const reflMs = Date.parse(policyState.lastReflectionAt);
    if (Number.isFinite(reflMs)) {
      const elapsedMin = Math.max(0, (nowMs - reflMs) / 60_000);
      if (elapsedMin < minCooldownMin) {
        uRefl = 0;
        reflectionBlockedReason = 'reflection_cooldown';
      } else if (recoveryMin > 0) {
        const afterMin = elapsedMin - minCooldownMin;
        uRefl = uRefl * (1 - Math.exp(-afterMin / recoveryMin));
      }
    }
  }

  let uExpr = raw.expression_urge;
  let expressionBlockedReason: 'max_unanswered' | undefined;
  const unanswered = Math.max(0, Math.floor(policyState?.unansweredProactiveCount ?? 0));
  if (unanswered >= maxUnanswered) {
    uExpr = 0;
    expressionBlockedReason = 'max_unanswered';
  } else if (unanswered > 0) {
    uExpr = uExpr * Math.pow(decay, unanswered);
  }

  const r4 = (x: number) => Math.round(x * 10000) / 10000;
  return {
    expression_urge: r4(uExpr),
    reflection_urge: r4(uRefl),
    ...(reflectionBlockedReason ? { reflectionBlockedReason } : {}),
    ...(expressionBlockedReason ? { expressionBlockedReason } : {}),
  };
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
