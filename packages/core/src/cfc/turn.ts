import type { AffectEventV3, PureTSSemanticVAHead } from './engine.ts';
import type { ActivePoint } from './lifecycle.ts';
import { activeContext } from './mood.ts';

export const replyExpectationInstruction = [
  '分清对方的感受和我自己的反应。innerVoice 只写我实际感受到的，平静也可以。',
  '看我整段话最后的意思。只有我确实在等一个回答、确认或约好的回音时，expectsReply 才填 true，即使没用问号。',
  '随口分享、引用、反问、道晚安或让对方先忙等自然收尾填 false。对方可以接话，不等于我在等回复。',
].join('\n');

// Supply this contract at the model boundary. Never use a provider's reasoning channel.
export const roleInstruction = [
  '【系统输出格式要求（覆盖上文的自然对话与工具形式）】',
  '我把想说的话和此刻的感受写在同一个合法 JSON 对象里，以 `{` 开头、以 `}` 结尾，使用标准 ASCII 英文双引号。',
  '我不在 JSON 外写正文、问候、解释或 Markdown 代码块，也不调用或模拟任何工具。',
  '我把对方能看到的正文写进 reply。如果我选择沉默，reply 填 null，expectsReply 填 false。',
  'innerVoice 是我此刻的简短感受和缘由，用第一人称写，最多 64 个字。我不把独白或最近的念头原文照抄进 reply。',
  '我不写推理过程、行动计划、工具指令、评分或对方的隐私原文，也不重复旧独白。',
  replyExpectationInstruction,
  '我只输出 reply、innerVoice、expectsReply 三个字段。',
].join('\n');

export const roleSchema = {
  type: 'object', additionalProperties: false, required: ['reply', 'innerVoice', 'expectsReply'],
  properties: {
    reply: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
    innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
    expectsReply: { type: 'boolean' },
  },
} as const;

export function parseRole(raw: unknown) {
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) throw new TypeError('角色输出格式无效');
  const { reply, innerVoice, expectsReply } = raw as Record<string, unknown>;
  if (Object.keys(raw).length !== roleSchema.required.length ||
      !roleSchema.required.every(key => Object.hasOwn(raw, key)) ||
      (reply !== null && (typeof reply !== 'string' || !reply.trim())) ||
      typeof innerVoice !== 'string' || !innerVoice.trim() ||
      [...innerVoice].length > roleSchema.properties.innerVoice.maxLength ||
      typeof expectsReply !== 'boolean' || (reply === null && expectsReply)) {
    throw new TypeError('角色字段无效，禁止转发原始响应');
  }
  return { reply: reply?.trim() ?? null, innerVoice: innerVoice.replace(/\s+/gu, ' ').trim(), expectsReply };
}

type Binding = {
  worldId: string; homeSessionId: string; conversationId: string;
  turnId: string; revision: number;
};
export type Turn = Binding & (
  | { kind: 'chat'; userText: string; intent?: 'busy' | 'closed' }
  | { kind: 'followup'; triggerId: string; origin: ActivePoint }
  | { kind: 'expression'; triggerId: string; origin: ActivePoint }
  | { kind: 'recall'; triggerId: string; clueId: string; origin: ActivePoint }
);

export type Pulse = ReturnType<PureTSSemanticVAHead['predictVA']>;
type ScoringBase = {
  head: Pick<PureTSSemanticVAHead, 'formatForEmbedding' | 'predictVA'>;
  dimension: number;
  reportEmbeddingFailure(): void;
};
export type Scoring = ScoringBase & (
  | { embed(text: string): Promise<number[]> }
  | { embedPair(prev: string, curr: string): Promise<number[]> }
);

// Only the visible field belongs on the public channel.
// Keep this object private and short-lived. Do not serialize it into messages or logs.
export interface Prepared {
  visible: string | null;
  feeling: string;
  degraded?: boolean;
  expectsReply: boolean;
  pulse?: Pulse;
}

export async function scoreFeeling(scoring: Scoring, prev: string, innerVoice: string) {
  const vector = 'embedPair' in scoring
    ? await scoring.embedPair(prev, innerVoice)
    : await scoring.embed(scoring.head.formatForEmbedding(prev, innerVoice));
  const slice = vector.slice(0, scoring.dimension);
  if (slice.length !== scoring.dimension || !slice.every(Number.isFinite) || Math.hypot(...slice) < 1e-12) {
    throw new RangeError('向量无效');
  }
  const pulse = scoring.head.predictVA(slice);
  if (![pulse.pulse_v, pulse.pulse_a].every(n => Number.isFinite(n) && Math.abs(n) <= 1)) {
    throw new RangeError('情绪脉冲无效');
  }
  return { pulse, vector: slice };
}

export async function prepareTurn(turn: Turn, raw: unknown, scoring: Scoring): Promise<Prepared> {
  if (turn.kind !== 'chat' && (!turn.triggerId || turn.origin.action !== turn.kind || turn.origin.blocked_by ||
      (turn.kind === 'recall' && (!turn.clueId || turn.origin.clue_id !== turn.clueId)))) {
    throw new Error('交接与推演点不匹配');
  }
  const { reply, innerVoice, expectsReply } = parseRole(raw);
  const result: Prepared = {
    visible: reply, feeling: innerVoice,
    expectsReply: turn.kind === 'chat' && turn.intent ? false : expectsReply,
  };
  // No real partner input, no expression: do not feed a silent self-generated thought back.
  if (turn.kind !== 'chat' && reply === null) return result;
  const prev = turn.kind === 'chat' ? turn.userText : activeContext(turn.origin);
  try {
    result.pulse = (await scoreFeeling(scoring, prev, innerVoice)).pulse;
  } catch {
    // The provider's exception may include prompt text. Report the failure without the payload.
    scoring.reportEmbeddingFailure();
  }
  return result;
}

// No raw user text, reply or innerVoice in the pending receipt record.
export type Pending = Binding & {
  kind: Turn['kind']; triggerId?: string; clueId?: string; intent?: 'busy' | 'closed';
  messageId: string | null; expectsReply: boolean; pulse?: Pulse;
};

export function bindDelivery(turn: Turn, prepared: Pick<Prepared, 'visible' | 'expectsReply' | 'pulse'>, messageId: string | null): Pending {
  if ((prepared.visible === null) !== (messageId === null) || messageId?.trim() === '') {
    throw new Error('投递编号与正文不匹配');
  }
  const { worldId, homeSessionId, conversationId, turnId, revision, kind } = turn;
  return {
    worldId, homeSessionId, conversationId, turnId, revision, kind, messageId,
    expectsReply: prepared.expectsReply, pulse: prepared.pulse,
    ...(turn.kind === 'chat' ? { intent: turn.intent } : { triggerId: turn.triggerId }),
    ...(turn.kind === 'recall' ? { clueId: turn.clueId } : {}),
    ...(turn.kind === 'expression' && turn.origin.clue_id ? { clueId: turn.origin.clue_id } : {}),
  };
}

export type Receipt = Binding & {
  triggerId?: string; messageId: string | null;
  status: 'sent' | 'silent' | 'failed' | 'cancelled' | 'unknown';
  ts: string;
};
export type Settlement =
  | { kind: 'ignore' | 'hold' }
  | { kind: 'close'; event?: AffectEventV3 };

// Pure reducer. Read pending, resolve, apply event and remove pending in the same host transaction.
// A missing record means a duplicate or expired receipt. Never guess the current clue ID.
export function settle(p: Pending | undefined, receipt: Receipt, currentRevision: number): Settlement {
  if (!p || p.revision !== currentRevision || p.revision !== receipt.revision ||
      p.worldId !== receipt.worldId || p.homeSessionId !== receipt.homeSessionId ||
      p.conversationId !== receipt.conversationId || p.turnId !== receipt.turnId ||
      p.triggerId !== receipt.triggerId || p.messageId !== receipt.messageId ||
      (receipt.status === 'silent') !== (p.messageId === null)) return { kind: 'ignore' };
  if (receipt.status === 'unknown') return { kind: 'hold' };
  const ts = receipt.ts;
  if (!Number.isFinite(Date.parse(ts)) || !/(Z|[+-]\d\d:\d\d)$/.test(ts)) throw new RangeError('回执时间无效');
  if (p.kind === 'chat') {
    const type = p.intent === 'busy' ? 'partner_declared_busy' : p.intent === 'closed' ? 'calm_chat_closed'
      : receipt.status === 'sent' && p.expectsReply ? 'self_emotional_hook' : 'partner_reply';
    // No embedding: preserve the factual event without inventing a warm partner reply.
    const pulse = p.pulse ?? { pulse_v: 0, pulse_a: 0 };
    return { kind: 'close', event: { ts, type, ...pulse } };
  }
  if (receipt.status !== 'sent') return { kind: 'close' };
  const common = { ts, ...p.pulse, expectsReply: p.expectsReply };
  if (p.kind === 'followup') return { kind: 'close', event: { ...common, type: 'self_followup_sent' } };
  if (p.kind === 'expression') return { kind: 'close', event: { ...common, type: 'expression_sent', clue_id: p.clueId } };
  if (!p.clueId) throw new Error('缺少原始线索编号');
  return { kind: 'close', event: { ...common, type: 'clue_handed_off', clue_id: p.clueId } };
}
