/** Delivery facts belong to the world and survive a change of model weights. */
export interface CfcPolicyState {
  unansweredProactiveCount: number;
}

const outreachPolicy = { unansweredDecay: 0.72, maxUnanswered: 3 } as const;

/** Adjust only the decision to speak. Never feed this back into the recurrent state or training. */
export function expressionAfterOutreach(raw: number, state?: CfcPolicyState): number {
  const count = state?.unansweredProactiveCount ?? 0;
  if (count >= outreachPolicy.maxUnanswered) return 0;
  return raw * outreachPolicy.unansweredDecay ** count;
}
