import type { AffectEventV3 } from './engine.ts';
import type { ActivePoint } from './lifecycle.ts';

export const replyExpectationInstruction = [
  '分清对方的感受和我自己的反应。innerVoice 只写我实际感受到的，平静也可以。',
  '看我整段话最后的意思，评估这一瞬间我有多期待对方回复。道晚安或让对方先忙等自然收尾记最低档，对方可以接话不等于我在等回复。',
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

export type Pulse = { pulse_v: number; pulse_a: number };

// Only the visible field belongs on the public channel.
// Keep this object private and short-lived. Do not serialize it into messages or logs.
export interface Prepared {
  visible: string | null;
  feeling: string;
  degraded?: boolean;
  expectsReply: boolean;
  expectReply?: number;
  pulse?: Pulse;
}

// No raw user text, reply or innerVoice in the pending receipt record.
export type Pending = Binding & {
  kind: Turn['kind']; triggerId?: string; clueId?: string; intent?: 'busy' | 'closed';
  messageId: string | null; expectsReply: boolean; expectReply?: number; pulse?: Pulse;
};

export function bindDelivery(turn: Turn, prepared: Pick<Prepared, 'visible' | 'expectsReply' | 'expectReply' | 'pulse'>, messageId: string | null): Pending {
  if ((prepared.visible === null) !== (messageId === null) || messageId?.trim() === '') {
    throw new Error('投递编号与正文不匹配');
  }
  const { worldId, homeSessionId, conversationId, turnId, revision, kind } = turn;
  return {
    worldId, homeSessionId, conversationId, turnId, revision, kind, messageId,
    expectsReply: prepared.expectsReply,
    ...(prepared.expectReply !== undefined ? { expectReply: prepared.expectReply } : {}),
    pulse: prepared.pulse,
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
  const expectReply = typeof p.expectReply === 'number' && Number.isFinite(p.expectReply)
    ? Math.max(0, Math.min(1, p.expectReply))
    : (p.expectsReply ? 0.65 : 0);
  if (p.kind === 'chat') {
    const type = p.intent === 'busy' ? 'partner_declared_busy' : p.intent === 'closed' ? 'calm_chat_closed'
      : receipt.status === 'sent' && p.expectsReply ? 'self_emotional_hook' : 'partner_reply';
    // No embedding: preserve the factual event without inventing a warm partner reply.
    const pulse = p.pulse ?? { pulse_v: 0, pulse_a: 0 };
    const reach = receipt.status === 'sent' && !p.intent ? expectReply : 0;
    return { kind: 'close', event: { ts, type, ...pulse, expect_reply: reach, reach_impulse: reach } };
  }
  if (receipt.status !== 'sent') return { kind: 'close' };
  const common = { ts, ...p.pulse, expectsReply: p.expectsReply, expect_reply: expectReply, reach_impulse: expectReply };
  if (p.kind === 'followup') return { kind: 'close', event: { ...common, type: 'self_followup_sent' } };
  if (p.kind === 'expression') return { kind: 'close', event: { ...common, type: 'expression_sent', clue_id: p.clueId } };
  if (!p.clueId) throw new Error('缺少原始线索编号');
  return { kind: 'close', event: { ...common, type: 'clue_handed_off', clue_id: p.clueId } };
}
