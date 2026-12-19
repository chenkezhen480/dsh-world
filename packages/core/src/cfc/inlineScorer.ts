import { createHash } from 'node:crypto';
import type { AffectPulse, AffectScorerBackend, BackendCapabilities } from './backends.ts';
import { parseRole, replyExpectationInstruction } from './turn.ts';

export type InlineScoringScale = 'levels' | 'numeric';

export interface AffectCalibration {
  /** 7-level discrete anchor table mapping vLevel (-3..+3) -> pulse_v. */
  vLevels: readonly [number, number, number, number, number, number, number];
  /** 7-level discrete anchor table mapping aLevel (-3..+3) -> pulse_a. */
  aLevels: readonly [number, number, number, number, number, number, number];
  /** 7-level discrete anchor table mapping clueVLevel (-3..+3) -> clue_valence. */
  clueVLevels: readonly [number, number, number, number, number, number, number];
  /** 4-level discrete anchor table mapping shareLevel (0..3) -> clue_urgency. */
  shareLevels: readonly [number, number, number, number];
  /** Optional linear post-scaling (clamped to [-1, 1]) for per-model calibration. */
  scaleV?: number;
  scaleA?: number;
  biasV?: number;
  biasA?: number;
}

/**
 * Empirically calibrated against official VA-CfC v4 weights (n=896 real trajectory pulses, 7x7x4 sensitivity scan):
 * - Keeps pulse_v in [-0.70, +0.70] (training p05=-0.52, p95=+0.52, max=0.76) to avoid +0.85 OOD reflection spikes.
 * - Keeps pulse_a in [-0.52, +0.62] (training min=-0.55, p05=-0.37, p95=+0.57, max=+0.70) for 42/42 monotonic response.
 * - Maps shareLevel 0..3 across the exact expression_urge inflection curve (0.00 silent, 0.30 warm/sub-threshold,
 *   0.50 near-window expression that decays by +90m, 0.78 sustained strong share urge).
 */
export const DEFAULT_V4_CALIBRATION: Readonly<AffectCalibration> = Object.freeze({
  vLevels: Object.freeze([-0.70, -0.45, -0.22, 0.00, 0.22, 0.45, 0.70] as const),
  aLevels: Object.freeze([-0.52, -0.32, -0.15, 0.00, 0.18, 0.40, 0.62] as const),
  clueVLevels: Object.freeze([-0.72, -0.48, -0.24, 0.00, 0.24, 0.48, 0.72] as const),
  shareLevels: Object.freeze([0.00, 0.30, 0.50, 0.78] as const),
  scaleV: 1.0,
  scaleA: 1.0,
  biasV: 0.0,
  biasA: 0.0,
});

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

function validMonotonicTuple(arr: unknown, len: number, lo: number, hi: number): arr is readonly number[] {
  if (!Array.isArray(arr) || arr.length !== len) return false;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return false;
    if (i > 0 && v <= (arr[i - 1] as number)) return false;
  }
  return true;
}

export function resolveCalibration(
  routeKey?: string,
  base?: Partial<AffectCalibration>,
  byRoute?: Readonly<Record<string, Partial<AffectCalibration>>>,
): AffectCalibration {
  const routeOverride = routeKey && byRoute ? byRoute[routeKey] : undefined;
  const pick = <K extends keyof AffectCalibration>(key: K): AffectCalibration[K] => {
    const r = routeOverride?.[key];
    if (r !== undefined) return r as AffectCalibration[K];
    const b = base?.[key];
    if (b !== undefined) return b as AffectCalibration[K];
    return DEFAULT_V4_CALIBRATION[key];
  };
  const vRaw = pick('vLevels');
  const aRaw = pick('aLevels');
  const cvRaw = pick('clueVLevels');
  const shRaw = pick('shareLevels');
  const num = (v: unknown, fallback: number, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
  return {
    vLevels: validMonotonicTuple(vRaw, 7, -1, 1) ? vRaw as AffectCalibration['vLevels'] : DEFAULT_V4_CALIBRATION.vLevels,
    aLevels: validMonotonicTuple(aRaw, 7, -1, 1) ? aRaw as AffectCalibration['aLevels'] : DEFAULT_V4_CALIBRATION.aLevels,
    clueVLevels: validMonotonicTuple(cvRaw, 7, -1, 1) ? cvRaw as AffectCalibration['clueVLevels'] : DEFAULT_V4_CALIBRATION.clueVLevels,
    shareLevels: validMonotonicTuple(shRaw, 4, 0, 1) ? shRaw as AffectCalibration['shareLevels'] : DEFAULT_V4_CALIBRATION.shareLevels,
    scaleV: num(pick('scaleV'), 1.0, 0.25, 2.0),
    scaleA: num(pick('scaleA'), 1.0, 0.25, 2.0),
    biasV: num(pick('biasV'), 0.0, -0.5, 0.5),
    biasA: num(pick('biasA'), 0.0, -0.5, 0.5),
  };
}

export function calibrationId(cal: AffectCalibration): string {
  return createHash('sha256').update(JSON.stringify(cal)).digest('hex').slice(0, 16);
}

export function mapLevel7(level: number, table: readonly number[], scale = 1.0, bias = 0.0): number {
  const idx = clamp(Math.round(level), -3, 3) + 3;
  return round4(clamp(table[idx]! * scale + bias, -1, 1));
}

export function mapShareLevel4(level: number, table: readonly number[]): number {
  const idx = clamp(Math.round(level), 0, 3);
  return round4(clamp(table[idx]!, 0, 1));
}

function isIntInRange(x: unknown, lo: number, hi: number): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= lo && x <= hi;
}

function isFiniteInRange(x: unknown, lo: number, hi: number): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
}

export function parsePulseFromFields(
  rec: Record<string, unknown>,
  scale: InlineScoringScale = 'levels',
  cal: AffectCalibration = DEFAULT_V4_CALIBRATION,
): { pulse: AffectPulse; degraded: boolean } {
  if (scale === 'numeric') {
    if (isFiniteInRange(rec.pulseV, -1, 1) && isFiniteInRange(rec.pulseA, -1, 1)) {
      return {
        pulse: {
          pulse_v: round4(clamp(rec.pulseV * (cal.scaleV ?? 1) + (cal.biasV ?? 0), -1, 1)),
          pulse_a: round4(clamp(rec.pulseA * (cal.scaleA ?? 1) + (cal.biasA ?? 0), -1, 1)),
        },
        degraded: false,
      };
    }
    return { pulse: { pulse_v: 0, pulse_a: 0 }, degraded: true };
  }
  if (isIntInRange(rec.vLevel, -3, 3) && isIntInRange(rec.aLevel, -3, 3)) {
    return {
      pulse: {
        pulse_v: mapLevel7(rec.vLevel, cal.vLevels, cal.scaleV ?? 1, cal.biasV ?? 0),
        pulse_a: mapLevel7(rec.aLevel, cal.aLevels, cal.scaleA ?? 1, cal.biasA ?? 0),
      },
      degraded: false,
    };
  }
  return { pulse: { pulse_v: 0, pulse_a: 0 }, degraded: true };
}

export function parseClueToneFromFields(
  rec: Record<string, unknown>,
  scale: InlineScoringScale = 'levels',
  cal: AffectCalibration = DEFAULT_V4_CALIBRATION,
): { clue_valence?: number; clue_urgency?: number } {
  if (scale === 'numeric') {
    const cv = isFiniteInRange(rec.clueValence, -1, 1) ? round4(rec.clueValence) : undefined;
    const cu = isFiniteInRange(rec.clueUrgency, 0, 1) ? round4(rec.clueUrgency) : undefined;
    return { ...(cv !== undefined ? { clue_valence: cv } : {}), ...(cu !== undefined ? { clue_urgency: cu } : {}) };
  }
  const cv = isIntInRange(rec.clueVLevel, -3, 3) ? mapLevel7(rec.clueVLevel, cal.clueVLevels) : undefined;
  const cu = isIntInRange(rec.shareLevel, 0, 3) ? mapShareLevel4(rec.shareLevel, cal.shareLevels) : undefined;
  return { ...(cv !== undefined ? { clue_valence: cv } : {}), ...(cu !== undefined ? { clue_urgency: cu } : {}) };
}

const LEVEL_ANCHOR_GUIDE = [
  '情绪增量档位定义（仅评估本轮事件带来的增量脉冲，不叠加之前已有的心情，不被礼貌用词误导）：',
  '- vLevel（效价变化，整数 -3 到 +3）：-3 强烈失落/委屈/刺痛，-2 明显低落/烦闷/担心，-1 轻微不快/遗憾，0 平常/日常事务，+1 轻微暖意/轻松，+2 明显开心/安心/感动，+3 强烈欣喜/深切慰藉。',
  '- aLevel（唤醒变化，整数 -3 到 +3）：-3 非常困倦/彻底放空，-2 沉静/松弛/慢下来，-1 略微平静，0 常态平稳，+1 略微提神/好奇，+2 明显兴奋/紧张/牵挂，+3 高度激动/焦灼。',
  '普通日常对话或例行汇报通常为 0 或 ±1；只有在真实情绪明显波动时才给 ±2 或 ±3。',
].join('\n');

const NUMERIC_ANCHOR_GUIDE = [
  '情绪增量数值定义（仅评估本轮事件带来的增量脉冲，不叠加之前已有的心情）：',
  '- pulseV（效价变化，-1.0 到 +1.0 浮点数，日常多在 -0.25 到 +0.25 之间）。',
  '- pulseA（唤醒变化，-1.0 到 +1.0 浮点数，负值表示平静/困倦，正值表示提神/紧张/兴奋）。',
].join('\n');

/** Fixed 5-field proactive inline contract: reply -> innerVoice -> expectsReply -> vLevel -> aLevel. */
export function buildInlineRoleContract(scale: InlineScoringScale = 'levels', cal: AffectCalibration = DEFAULT_V4_CALIBRATION) {
  const vaFields = scale === 'numeric'
    ? {
        pulseV: { type: 'number', minimum: -1, maximum: 1 },
        pulseA: { type: 'number', minimum: -1, maximum: 1 },
      }
    : {
        vLevel: { type: 'integer', minimum: -3, maximum: 3 },
        aLevel: { type: 'integer', minimum: -3, maximum: 3 },
      };
  const vaNames = scale === 'numeric' ? ['pulseV', 'pulseA'] as const : ['vLevel', 'aLevel'] as const;
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['reply', 'innerVoice', 'expectsReply', ...vaNames],
    properties: {
      reply: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
      innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
      expectsReply: { type: 'boolean' },
      ...vaFields,
    },
  } as const;
  const instruction = [
    '【系统输出格式要求（覆盖上文的自然对话与工具形式）】',
    '我把想说的话、此刻的感受与情绪变化写在同一个合法 JSON 对象里，以 `{` 开头、以 `}` 结尾，使用标准 ASCII 英文双引号。',
    '我不在 JSON 外写正文、问候、解释或 Markdown 代码块，也不调用或模拟任何工具。',
    `请严格按顺序输出以下五个字段：reply、innerVoice、expectsReply、${vaNames[0]}、${vaNames[1]}。`,
    '我把对方能看到的正文写进 reply。如果我选择沉默，reply 填 null，expectsReply 填 false，情绪档位填 0。',
    'innerVoice 是我此刻的简短感受和缘由，用第一人称写，最多 64 个字。我不把独白或最近的念头原文照抄进 reply。',
    '我不写推理过程、行动计划、工具指令、评分或对方的隐私原文，也不重复旧独白。',
    replyExpectationInstruction,
    scale === 'numeric' ? NUMERIC_ANCHOR_GUIDE : LEVEL_ANCHOR_GUIDE,
  ].join('\n');

  const parse = (raw: unknown) => {
    if (typeof raw !== 'object' || !raw || Array.isArray(raw)) throw new TypeError('角色输出格式无效');
    const rec = raw as Record<string, unknown>;
    const allowedKeys = new Set(['reply', 'innerVoice', 'expectsReply', vaNames[0], vaNames[1]]);
    if (!Object.keys(rec).every(k => allowedKeys.has(k))) {
      throw new TypeError('角色字段无效，禁止转发原始响应');
    }
    // Check untruncated innerVoice leak BEFORE clipping or parsing.
    const rawInner = typeof rec.innerVoice === 'string' ? rec.innerVoice.replace(/\s+/gu, ' ').trim() : '';
    const rawReply = typeof rec.reply === 'string' ? rec.reply.replace(/\s+/gu, ' ').trim() : '';
    if (rawReply && rawInner && rawReply.includes(rawInner)) {
      throw new Error('private field copied into reply');
    }
    const base = parseRole({
      reply: rec.reply,
      innerVoice: rec.innerVoice,
      expectsReply: rec.expectsReply,
    });
    if (base.reply?.replace(/\s+/gu, ' ').includes(base.innerVoice)) {
      throw new Error('private field copied into reply');
    }
    // Silent turn carries no pulse.
    if (base.reply === null) {
      return { ...base, pulse: undefined as AffectPulse | undefined, pulseDegraded: false };
    }
    // Graceful pulse degradation: NEVER discard a valid visible reply when only VA fields are missing/malformed.
    const { pulse, degraded } = parsePulseFromFields(rec, scale, cal);
    return { ...base, pulse, pulseDegraded: degraded };
  };

  return { schema, instruction, parse };
}

export function buildInlineObserveContract(
  kind: 'chat' | 'alarm',
  scale: InlineScoringScale = 'levels',
) {
  const vaFields = scale === 'numeric'
    ? {
        pulseV: { type: 'number', minimum: -1, maximum: 1 },
        pulseA: { type: 'number', minimum: -1, maximum: 1 },
      }
    : {
        vLevel: { type: 'integer', minimum: -3, maximum: 3 },
        aLevel: { type: 'integer', minimum: -3, maximum: 3 },
      };
  const vaNames = scale === 'numeric' ? ['pulseV', 'pulseA'] as const : ['vLevel', 'aLevel'] as const;
  const required = kind === 'chat'
    ? (['innerVoice', 'expectsReply', ...vaNames] as const)
    : (['innerVoice', ...vaNames] as const);
  const schema = {
    type: 'object',
    additionalProperties: false,
    required,
    properties: {
      innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
      ...(kind === 'chat' ? { expectsReply: { type: 'boolean' } } : {}),
      ...vaFields,
    },
  } as const;
  const instruction = [
    kind === 'chat'
      ? '我刚结束一轮对话，现在只用 JSON 记录此刻真实感受与本轮情绪增量，不向对方说话。'
      : '我刚结束一轮自己定下的闹钟或日程，现在只用 JSON 记录此刻真实感受与本轮情绪增量，不向对方说话。',
    'innerVoice 是我此刻第一人称的简短感受和缘由，最多 64 字，不写推理过程、计划或工具指令。',
    ...(kind === 'chat'
      ? [replyExpectationInstruction]
      : []),
    scale === 'numeric' ? NUMERIC_ANCHOR_GUIDE : LEVEL_ANCHOR_GUIDE,
    `只输出 ${required.join('、')} 这 ${required.length} 个字段。`,
  ].join('\n');
  return { schema, instruction, required };
}

export interface RecentPrivateTurn {
  role: 'user' | 'assistant';
  text: string;
}

// The closing sentence can qualify or withdraw a request made at the start.
export function observationText(text: string, limit = 400) {
  const clean = text.replace(/\s+/gu, ' ').trim();
  const chars = [...clean];
  if (chars.length <= limit) return clean;
  const head = Math.floor(limit / 2);
  const tail = limit - head - 1;
  return chars.slice(0, head).join('') + '…' + chars.slice(-tail).join('');
}

/**
 * Format 3-5 recent private turns + current turn within a strict total character cap (`maxTotalChars`, default 900)
 * so the inline LLM scorer perceives topic pivots without token bloat or tool trace leakage.
 */
export function buildObservePromptText(input: {
  kind: 'chat' | 'alarm';
  triggerText: string;
  replyText: string;
  recentTurns?: readonly RecentPrivateTurn[];
  maxTurns?: number;
  maxTotalChars?: number;
}): string {
  const maxTurns = clamp(Math.floor(input.maxTurns ?? 4), 0, 5);
  const maxTotalChars = clamp(Math.floor(input.maxTotalChars ?? 900), 1, 2000);
  const triggerPrefix = input.kind === 'alarm' ? '触发闹钟或日程：' : '本轮对方说：';
  const replyPrefix = '本轮我说：';
  const fixedOverhead = triggerPrefix.length + replyPrefix.length + 1;
  const maxCurrentEach = Math.min(240, Math.max(8, Math.floor(Math.max(0, maxTotalChars - fixedOverhead) / 2)));
  const trigger = observationText(input.triggerText, maxCurrentEach);
  const reply = observationText(input.replyText, maxCurrentEach);
  const currentLines = [`${triggerPrefix}${trigger}`, `${replyPrefix}${reply}`];
  const currentLen = currentLines.join('\n').length;

  const historyHeader = '最近几轮对话（仅作上下文参考，勿重复叠加历史情绪）：';
  let remaining = maxTotalChars - currentLen - historyHeader.length - 2;
  const historyLines: string[] = [];
  if (input.kind === 'chat' && maxTurns > 0 && remaining > 16 && input.recentTurns?.length) {
    // A reply without its question can reverse the apparent speaker or mood.
    const slice = input.recentTurns.slice(-(maxTurns * 2));
    for (let i = slice.length - 1; i > 0; i -= 2) {
      const question = slice[i - 1]!, answer = slice[i]!;
      if (question.role !== 'user' || answer.role !== 'assistant') continue;
      const user = observationText(question.text, 140), self = observationText(answer.text, 140);
      if (!user || !self) continue;
      const pair = '对方：' + user + '\n我：' + self;
      if (pair.length + 1 > remaining) break;
      remaining -= pair.length + 1;
      historyLines.unshift(pair);
    }
  }

  const lines = historyLines.length ? [historyHeader, ...historyLines, ...currentLines] : currentLines;
  const joined = lines.join('\n');
  return joined.length <= maxTotalChars ? joined : [...joined].slice(0, maxTotalChars).join('');
}

export function buildInlineReflectionContract(scale: InlineScoringScale = 'levels') {
  const vaFields = scale === 'numeric'
    ? {
        pulseV: { type: 'number', minimum: -1, maximum: 1 },
        pulseA: { type: 'number', minimum: -1, maximum: 1 },
        clueValence: { anyOf: [{ type: 'number', minimum: -1, maximum: 1 }, { type: 'null' }] },
        clueUrgency: { anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, { type: 'null' }] },
      }
    : {
        vLevel: { type: 'integer', minimum: -3, maximum: 3 },
        aLevel: { type: 'integer', minimum: -3, maximum: 3 },
        clueVLevel: { anyOf: [{ type: 'integer', minimum: -3, maximum: 3 }, { type: 'null' }] },
        shareLevel: { anyOf: [{ type: 'integer', minimum: 0, maximum: 3 }, { type: 'null' }] },
      };
  const vaNames = scale === 'numeric'
    ? ['pulseV', 'pulseA', 'clueValence', 'clueUrgency'] as const
    : ['vLevel', 'aLevel', 'clueVLevel', 'shareLevel'] as const;

  const clueGuide = scale === 'numeric'
    ? '如果 ref 不为 null，请额外评估这条记忆线索本身的效价 clueValence（-1 到 +1）与想分享给对方的急切度 clueUrgency（0 到 1，0=只留在心里，0.3=微微泛起念头，0.5=近期想提一句，0.78=很想立刻分享）；若 ref 为 null，两者均填 null。'
    : '如果 ref 不为 null，请额外评估这条记忆线索本身的效价 clueVLevel（整数 -3 到 +3）与想分享给对方的急切度 shareLevel（整数 0 到 3：0=只留在心里不想打扰，1=轻轻记起暂不主动提，2=近期挺想提一句，3=非常想立刻跟对方说）；若 ref 为 null，两者均填 null。';

  return {
    vaFields,
    vaNames,
    guide: [scale === 'numeric' ? NUMERIC_ANCHOR_GUIDE : LEVEL_ANCHOR_GUIDE, clueGuide].join('\n'),
  };
}

export interface InlineAffectScorer extends AffectScorerBackend {
  readonly scale: InlineScoringScale;
  readonly calibration: Readonly<AffectCalibration>;
  readonly calibrationId: string;
  readonly roleContract: ReturnType<typeof buildInlineRoleContract>;
  observeContract(kind: 'chat' | 'alarm'): ReturnType<typeof buildInlineObserveContract>;
  reflectionContract(): ReturnType<typeof buildInlineReflectionContract>;
  parsePulse(rec: Record<string, unknown>, routeKey?: string): { pulse: AffectPulse; degraded: boolean };
  parseClueTone(rec: Record<string, unknown>, routeKey?: string): { clue_valence?: number; clue_urgency?: number };
  calibrationFor(routeKey?: string): Readonly<AffectCalibration>;
}

export function createInlineAffectScorer(options: {
  scale?: InlineScoringScale;
  routeKey?: string;
  calibration?: Partial<AffectCalibration>;
  calibrationByRoute?: Readonly<Record<string, Partial<AffectCalibration>>>;
} = {}): InlineAffectScorer {
  const scale: InlineScoringScale = options.scale === 'numeric' ? 'numeric' : 'levels';
  const cal = resolveCalibration(options.routeKey, options.calibration, options.calibrationByRoute);
  const calId = calibrationId(cal);
  const routeCache = new Map<string, Readonly<AffectCalibration>>();
  const calibrationFor = (routeKey?: string): Readonly<AffectCalibration> => {
    if (!routeKey || routeKey === options.routeKey || !options.calibrationByRoute) return cal;
    let cached = routeCache.get(routeKey);
    if (!cached) {
      cached = Object.freeze(resolveCalibration(routeKey, options.calibration, options.calibrationByRoute));
      routeCache.set(routeKey, cached);
    }
    return cached;
  };
  const roleContract = buildInlineRoleContract(scale, cal);
  const capabilities: Readonly<BackendCapabilities> = Object.freeze({
    receivesInnerVoice: true,
    receivesConversation: true,
    receivesMemoryExcerpt: true,
    receivesNumericState: false,
    supportsDream: true,
    supportsCancellation: true,
  });
  return {
    id: 'llm-inline',
    inlineMode: true,
    capabilities,
    scale,
    calibration: Object.freeze({ ...cal }),
    calibrationId: calId,
    roleContract,
    observeContract: kind => buildInlineObserveContract(kind, scale),
    reflectionContract: () => buildInlineReflectionContract(scale),
    parsePulse: (rec, routeKey) => parsePulseFromFields(rec, scale, calibrationFor(routeKey)),
    parseClueTone: (rec, routeKey) => parseClueToneFromFields(rec, scale, calibrationFor(routeKey)),
    calibrationFor,
    health: () => ({ ok: true }),
    close() {},
  };
}
