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
  /** 4-level discrete anchor table mapping expectLevel (0..3) -> instantaneous expect_reply. */
  expectLevels: readonly [number, number, number, number];
  /** Optional linear post-scaling (clamped to [-1, 1]) for per-model calibration. */
  scaleV?: number;
  scaleA?: number;
  biasV?: number;
  biasA?: number;
}

/**
 * Preserve the contributor's seven pulse levels. The share levels are checked
 * against both releases in docs/test/心情模块测试/2026-12-19-cfc-41-inline.
 */
export const DEFAULT_V4_CALIBRATION: Readonly<AffectCalibration> = Object.freeze({
  vLevels: Object.freeze([-0.70, -0.45, -0.22, 0.00, 0.22, 0.45, 0.70] as const),
  aLevels: Object.freeze([-0.52, -0.32, -0.15, 0.00, 0.18, 0.40, 0.62] as const),
  clueVLevels: Object.freeze([-0.72, -0.48, -0.24, 0.00, 0.24, 0.48, 0.72] as const),
  shareLevels: Object.freeze([0.00, 0.30, 0.48, 0.80] as const),
  expectLevels: Object.freeze([0.00, 0.30, 0.65, 1.00] as const),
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

export function resolveCalibration(base?: Partial<AffectCalibration>): AffectCalibration {
  const pick = <K extends keyof AffectCalibration>(key: K): AffectCalibration[K] => {
    const b = base?.[key];
    if (b !== undefined) return b as AffectCalibration[K];
    return DEFAULT_V4_CALIBRATION[key];
  };
  const vRaw = pick('vLevels');
  const aRaw = pick('aLevels');
  const cvRaw = pick('clueVLevels');
  const shRaw = pick('shareLevels');
  const exRaw = pick('expectLevels');
  const num = (v: unknown, fallback: number, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
  return {
    vLevels: validMonotonicTuple(vRaw, 7, -1, 1) ? vRaw as AffectCalibration['vLevels'] : DEFAULT_V4_CALIBRATION.vLevels,
    aLevels: validMonotonicTuple(aRaw, 7, -1, 1) ? aRaw as AffectCalibration['aLevels'] : DEFAULT_V4_CALIBRATION.aLevels,
    clueVLevels: validMonotonicTuple(cvRaw, 7, -1, 1) ? cvRaw as AffectCalibration['clueVLevels'] : DEFAULT_V4_CALIBRATION.clueVLevels,
    shareLevels: validMonotonicTuple(shRaw, 4, 0, 1) ? shRaw as AffectCalibration['shareLevels'] : DEFAULT_V4_CALIBRATION.shareLevels,
    expectLevels: validMonotonicTuple(exRaw, 4, 0, 1) ? exRaw as AffectCalibration['expectLevels'] : DEFAULT_V4_CALIBRATION.expectLevels,
    scaleV: num(pick('scaleV'), 1.0, 0.25, 2.0),
    scaleA: num(pick('scaleA'), 1.0, 0.25, 2.0),
    biasV: num(pick('biasV'), 0.0, -0.5, 0.5),
    biasA: num(pick('biasA'), 0.0, -0.5, 0.5),
  };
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

export type ObserveTurnKind = 'chat' | 'alarm' | 'proactive' | 'group';
export type ObserveChannel = 'partner' | 'proactive' | 'alarm' | 'group';

export function parseReachFromFields(
  rec: Record<string, unknown>,
  scale: InlineScoringScale = 'levels',
  cal: AffectCalibration = DEFAULT_V4_CALIBRATION,
): { reachImpulse: number; expectReply: number; expectsReply: boolean; degraded: boolean } {
  if (scale === 'numeric') {
    const raw = isFiniteInRange(rec.reachImpulse, 0, 1) ? rec.reachImpulse
      : isFiniteInRange(rec.expectReply, 0, 1) ? rec.expectReply : undefined;
    if (raw !== undefined) {
      const val = round4(raw);
      return { reachImpulse: val, expectReply: val, expectsReply: val >= 0.35, degraded: false };
    }
  } else {
    const lvl = isIntInRange(rec.reachLevel, 0, 3) ? rec.reachLevel
      : isIntInRange(rec.expectLevel, 0, 3) ? rec.expectLevel : undefined;
    if (lvl !== undefined) {
      const val = mapShareLevel4(lvl, cal.expectLevels);
      return { reachImpulse: val, expectReply: val, expectsReply: val >= 0.35, degraded: false };
    }
  }
  if (typeof rec.expectsReply === 'boolean') {
    const val = rec.expectsReply ? cal.expectLevels[2] : 0;
    return { reachImpulse: val, expectReply: val, expectsReply: rec.expectsReply, degraded: false };
  }
  return { reachImpulse: 0, expectReply: 0, expectsReply: false, degraded: true };
}

export function parseExpectFromFields(
  rec: Record<string, unknown>,
  scale: InlineScoringScale = 'levels',
  cal: AffectCalibration = DEFAULT_V4_CALIBRATION,
): { expectReply: number; expectsReply: boolean; degraded: boolean } {
  const { expectReply, expectsReply, degraded } = parseReachFromFields(rec, scale, cal);
  return { expectReply, expectsReply, degraded };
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
  '情绪增量档位定义（仅评估本轮事件带来的增量脉冲，不叠加之前已有的心情，不被嘴上的客气或克制误导）：',
  '- vLevel（效价变化，整数 -3 到 +3）：-3 强烈失落/委屈/刺痛，-2 明显低落/难过/受挫/被打断，-1 轻微失落/遗憾/发紧，0 平常/纯事实/接受现状，+1 轻微暖意/小开心，+2 明显开心/安心/感动，+3 强烈欣喜/深切慰藉。',
  '- aLevel（唤醒变化，整数 -3 到 +3）：-3 非常困倦/彻底放空，-2 沉静/松弛/慢下来，-1 略微平静，0 常态平稳，+1 略微提神/好奇/微紧，+2 明显兴奋/紧张/牵挂，+3 高度激动/焦灼。',
  '日常寒暄多在 0 或 ±1；当发生明确的好消息、委屈、计划被打断、离别或被点破心事时，不要刻意压低档位，如实给 ±2 或 ±3。',
].join('\n');

const NUMERIC_ANCHOR_GUIDE = [
  '情绪增量数值定义（仅评估本轮事件带来的增量脉冲，不叠加之前已有的心情，不被嘴上的客气或克制误导）：',
  '- pulseV（效价变化，-1.0 到 +1.0 浮点数，日常多在 -0.25 到 +0.25 之间，明确情绪波动时如实给更高幅度）。',
  '- pulseA（唤醒变化，-1.0 到 +1.0 浮点数，负值表示平静/困倦，正值表示提神/紧张/兴奋）。',
].join('\n');

const REACH_LEVEL_GUIDE = [
  'reachLevel（整数 0 到 3）表示这一瞬间我有多想找伴侣说话、分享或继续这段对话（仅描述此刻，不锁定后续）：',
  '- 0：自然收尾、道晚安、让对方先忙、独处日常杂事或群聊发言，此时不想找伴侣说话也不在等回复。',
  '- 1：随口一提或心里淡淡惦记，伴侣回不回都行。',
  '- 2：话还悬着很想听伴侣回音，或刚遇到一件很想告诉伴侣的事。',
  '- 3：紧要确认、很牵挂的约定，或心里很强烈想立刻跟伴侣说。',
].join('\n');

const REACH_NUMERIC_GUIDE = [
  'reachImpulse（0.0 到 1.0 浮点数）表示这一瞬间我有多想找伴侣说话、分享或继续这段对话：',
  '0 表示自然收尾/日常杂事/群聊不等回复，0.30 表示淡淡惦记，0.65 表示话还悬着等回音或很想分享，1.00 表示紧要确认或强烈想立刻倾诉。',
].join('\n');

const HONEST_FEELING_GUIDE =
  '分清「嘴上的克制/礼貌/认命」与「心里的真实感受」：即使我表面说「行」「没事」「别惦记」「不用抱歉」，如果这件事打断了我原本的计划、意味着离别/暂停、或者让我失望/发紧，innerVoice 和 vLevel 要如实反映内心的失落或紧绷，不要把懂事、认命或自我安慰误判成正向暖意。反过来，如果事情本身确实暖心、愉快或踏实，就如实给正值。';

const EXPECT_LEVEL_GUIDE = REACH_LEVEL_GUIDE;
const EXPECT_NUMERIC_GUIDE = REACH_NUMERIC_GUIDE;

/** Fixed 5-field proactive inline contract: reply -> innerVoice -> expectLevel/expectReply -> vLevel/pulseV -> aLevel/pulseA. */
export function buildInlineRoleContract(scale: InlineScoringScale = 'levels', cal: AffectCalibration = DEFAULT_V4_CALIBRATION) {
  const expectFieldName = scale === 'numeric' ? 'expectReply' as const : 'expectLevel' as const;
  const expectFieldSchema = scale === 'numeric'
    ? { expectReply: { type: 'number', minimum: 0, maximum: 1 } }
    : { expectLevel: { type: 'integer', minimum: 0, maximum: 3 } };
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
    required: ['reply', 'innerVoice', expectFieldName, ...vaNames],
    properties: {
      reply: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
      innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
      ...expectFieldSchema,
      ...vaFields,
    },
  } as const;
  const instruction = [
    '【系统输出格式要求（覆盖上文的自然对话与工具形式）】',
    '我把想说的话、此刻的感受与情绪变化写在同一个合法 JSON 对象里，以 `{` 开头、以 `}` 结尾，使用标准 ASCII 英文双引号。',
    '我不在 JSON 外写正文、问候、解释或 Markdown 代码块，也不调用或模拟任何工具。',
    `请严格按顺序输出以下五个字段：reply、innerVoice、${expectFieldName}、${vaNames[0]}、${vaNames[1]}。`,
    `我把对方能看到的正文写进 reply。如果我选择沉默，reply 填 null，${expectFieldName} 填 0，情绪档位填 0。`,
    'innerVoice 是我此刻的简短感受和缘由，用第一人称写，最多 64 个字。我不把独白或最近的念头原文照抄进 reply。',
    '我不写推理过程、行动计划、工具指令、评分或对方的隐私原文，也不重复旧独白。',
    replyExpectationInstruction,
    scale === 'numeric' ? EXPECT_NUMERIC_GUIDE : EXPECT_LEVEL_GUIDE,
    scale === 'numeric' ? NUMERIC_ANCHOR_GUIDE : LEVEL_ANCHOR_GUIDE,
  ].join('\n');

  const parse = (raw: unknown) => {
    if (typeof raw !== 'object' || !raw || Array.isArray(raw)) throw new TypeError('角色输出格式无效');
    const rec = raw as Record<string, unknown>;
    const allowedKeys = new Set(['reply', 'innerVoice', expectFieldName, 'expectsReply', vaNames[0], vaNames[1]]);
    if (!Object.keys(rec).every(k => allowedKeys.has(k))) {
      throw new TypeError('角色字段无效，禁止转发原始响应');
    }
    // Check untruncated innerVoice leak BEFORE clipping or parsing.
    const rawInner = typeof rec.innerVoice === 'string' ? rec.innerVoice.replace(/\s+/gu, ' ').trim() : '';
    const rawReply = typeof rec.reply === 'string' ? rec.reply.replace(/\s+/gu, ' ').trim() : '';
    if (rawReply && rawInner && rawReply.includes(rawInner)) {
      throw new Error('private field copied into reply');
    }
    const silent = rec.reply === null;
    if (silent && rec.expectsReply === true) {
      throw new TypeError('角色字段无效，禁止转发原始响应');
    }
    const expRes = silent
      ? { expectReply: 0, expectsReply: false, degraded: false }
      : parseExpectFromFields(rec, scale, cal);
    const base = parseRole({
      reply: rec.reply,
      innerVoice: rec.innerVoice,
      expectsReply: expRes.expectsReply,
    });
    if (base.reply?.replace(/\s+/gu, ' ').includes(base.innerVoice)) {
      throw new Error('private field copied into reply');
    }
    // Silent turn carries no pulse.
    if (base.reply === null) {
      return { ...base, expectReply: 0, pulse: undefined as AffectPulse | undefined, pulseDegraded: false };
    }
    // Graceful pulse & expect degradation: NEVER discard a valid visible reply when only numeric fields are missing/malformed.
    const { pulse, degraded } = parsePulseFromFields(rec, scale, cal);
    return { ...base, expectReply: expRes.expectReply, pulse, pulseDegraded: degraded || expRes.degraded };
  };

  return { schema, instruction, parse };
}

export function buildInlineObserveContract(
  kind: ObserveTurnKind = 'chat',
  scale: InlineScoringScale = 'levels',
) {
  const includeReach = kind !== 'group';
  const reachFieldName = scale === 'numeric' ? 'reachImpulse' as const : 'reachLevel' as const;
  const reachFieldSchema = !includeReach ? {}
    : scale === 'numeric'
      ? { reachImpulse: { type: 'number', minimum: 0, maximum: 1 } }
      : { reachLevel: { type: 'integer', minimum: 0, maximum: 3 } };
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
  const required = includeReach
    ? (['innerVoice', reachFieldName, ...vaNames] as const)
    : (['innerVoice', ...vaNames] as const);
  const schema = {
    type: 'object',
    additionalProperties: false,
    required,
    properties: {
      innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
      ...reachFieldSchema,
      ...vaFields,
    },
  } as const;
  const opening = kind === 'alarm'
    ? '我刚结束一轮自己定下的闹钟或生活时刻，现在只用 JSON 记录此刻真实的内心感受与本轮情绪增量，不向对方说话。'
    : kind === 'proactive'
    ? '我刚主动向伴侣发了一段话，现在只用 JSON 记录此刻真实的内心感受与本轮情绪增量，不向对方说话。'
    : kind === 'group'
    ? '我刚结束一轮群聊发言，现在只用 JSON 记录此刻真实的内心感受与本轮情绪增量，不向对方说话。'
    : '我刚结束一轮对话，现在只用 JSON 记录此刻真实的内心感受与本轮情绪增量，不向对方说话。';
  const instruction = [
    opening,
    'innerVoice 是我此刻第一人称的简短真实感受和缘由，最多 64 字，不写推理过程、计划或工具指令。',
    HONEST_FEELING_GUIDE,
    ...(kind === 'chat' || kind === 'proactive' ? [replyExpectationInstruction] : []),
    ...(includeReach ? [scale === 'numeric' ? REACH_NUMERIC_GUIDE : REACH_LEVEL_GUIDE] : []),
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
 * Format optional today's life context + 3-5 recent private turns + current turn within a strict total character cap
 * (`maxTotalChars`, default 1100). Group observations strictly omit private `lifeContext` and `recentTurns`.
 */
export function buildObservePromptText(input: {
  kind: ObserveTurnKind;
  channel?: ObserveChannel;
  triggerText: string;
  replyText?: string;
  lifeContext?: string;
  recentTurns?: readonly RecentPrivateTurn[];
  maxTurns?: number;
  maxTotalChars?: number;
}): string {
  const effectiveChannel: ObserveChannel = input.channel ?? (input.kind === 'chat' ? 'partner' : input.kind);
  const isGroup = effectiveChannel === 'group';
  const maxTurns = clamp(Math.floor(input.maxTurns ?? 4), 0, 5);
  const maxTotalChars = clamp(Math.floor(input.maxTotalChars ?? 1100), 1, 2000);
  const triggerPrefix = effectiveChannel === 'alarm' ? '触发闹钟或日程：'
    : effectiveChannel === 'proactive' ? '触发主动唤醒：'
    : effectiveChannel === 'group' ? '本轮群聊消息：'
    : '本轮对方说：';
  const replyPrefix = '本轮我说：';
  const fixedOverhead = triggerPrefix.length + replyPrefix.length + 1;
  const maxCurrentEach = Math.min(240, Math.max(8, Math.floor(Math.max(0, maxTotalChars - fixedOverhead) / 2)));
  const trigger = observationText(input.triggerText, maxCurrentEach);
  const currentLines = [triggerPrefix + trigger];
  if (input.replyText !== undefined) currentLines.push(replyPrefix + observationText(input.replyText, maxCurrentEach));
  const currentLen = currentLines.join('\n').length;

  const lifeLine = !isGroup && input.lifeContext?.trim()
    ? '今日生活背景（仅供参考）：' + observationText(input.lifeContext, 180)
    : undefined;
  const lifeCost = lifeLine ? lifeLine.length + 1 : 0;

  const historyHeader = '最近几轮对话（仅作上下文参考，勿重复叠加历史情绪）：';
  let remaining = maxTotalChars - currentLen - lifeCost - historyHeader.length - 2;
  const historyLines: string[] = [];
  if (!isGroup && (effectiveChannel === 'partner' || effectiveChannel === 'proactive')
      && maxTurns > 0 && remaining > 16 && input.recentTurns?.length) {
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

  const lines = [
    ...(lifeLine && currentLen + lifeCost <= maxTotalChars ? [lifeLine] : []),
    ...(historyLines.length ? [historyHeader, ...historyLines] : []),
    ...currentLines,
  ];
  const joined = lines.join('\n');
  return joined.length <= maxTotalChars ? joined : [...joined].slice(0, maxTotalChars).join('');
}

export function buildInlineReflectionContract(scale: InlineScoringScale = 'levels') {
  const vaFields = scale === 'numeric'
    ? {
        pulseV: { type: 'number', minimum: -1, maximum: 1 },
        pulseA: { type: 'number', minimum: -1, maximum: 1 },
        clueValence: { anyOf: [{ type: 'number', minimum: -1, maximum: 1 }, { type: 'null' }] },
        clueUrgency: { type: 'number', minimum: 0, maximum: 1 },
      }
    : {
        vLevel: { type: 'integer', minimum: -3, maximum: 3 },
        aLevel: { type: 'integer', minimum: -3, maximum: 3 },
        clueVLevel: { anyOf: [{ type: 'integer', minimum: -3, maximum: 3 }, { type: 'null' }] },
        shareLevel: { type: 'integer', minimum: 0, maximum: 3 },
      };
  const vaNames = scale === 'numeric'
    ? ['pulseV', 'pulseA', 'clueValence', 'clueUrgency'] as const
    : ['vLevel', 'aLevel', 'clueVLevel', 'shareLevel'] as const;

  const clueGuide = scale === 'numeric'
    ? 'clueValence（-1 到 +1）只评估这次选中的旧记录本身的效价，没有选中旧记录就填 null。'
    : 'clueVLevel（整数 -3 到 +3）只评估这次选中的旧记录本身的效价，没有选中旧记录就填 null。';
  const shareGuide = scale === 'numeric'
    ? 'clueUrgency（0 到 1）表示我有多想把这个念头说给对方听。0 表示只想留在心里，0.3 表示有点想提，0.48 表示近期挺想聊，0.80 表示很想立刻分享。'
    : 'shareLevel（整数 0 到 3）表示我有多想把这个念头说给对方听。0 表示只想留在心里，1 表示有点想提，2 表示近期挺想聊，3 表示很想立刻分享。';

  return {
    vaFields,
    vaNames,
    guide: [scale === 'numeric' ? NUMERIC_ANCHOR_GUIDE : LEVEL_ANCHOR_GUIDE, clueGuide,
      shareGuide, '每个念头都要评估分享意愿，包括没查过旧记录、刚刚想到的事。平静时也可以想分享，情绪强烈时也可以只想自己留着。'].join('\n'),
  };
}

export interface InlineAffectScorer extends AffectScorerBackend {
  readonly scale: InlineScoringScale;
  readonly calibration: Readonly<AffectCalibration>;
  readonly roleContract: ReturnType<typeof buildInlineRoleContract>;
  observeContract(kind?: ObserveTurnKind): ReturnType<typeof buildInlineObserveContract>;
  reflectionContract(): ReturnType<typeof buildInlineReflectionContract>;
  parsePulse(rec: Record<string, unknown>): { pulse: AffectPulse; degraded: boolean };
  parseReach(rec: Record<string, unknown>): { reachImpulse: number; expectReply: number; expectsReply: boolean; degraded: boolean };
  parseExpect(rec: Record<string, unknown>): { expectReply: number; expectsReply: boolean; degraded: boolean };
  parseClueTone(rec: Record<string, unknown>): { clue_valence?: number; clue_urgency?: number };
}

export function createInlineAffectScorer(options: {
  scale?: InlineScoringScale;
  calibration?: Partial<AffectCalibration>;
} = {}): InlineAffectScorer {
  const scale: InlineScoringScale = options.scale === 'numeric' ? 'numeric' : 'levels';
  const cal = resolveCalibration(options.calibration);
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
    roleContract,
    observeContract: (kind = 'chat') => buildInlineObserveContract(kind, scale),
    reflectionContract: () => buildInlineReflectionContract(scale),
    parsePulse: rec => parsePulseFromFields(rec, scale, cal),
    parseReach: rec => parseReachFromFields(rec, scale, cal),
    parseExpect: rec => parseExpectFromFields(rec, scale, cal),
    parseClueTone: rec => parseClueToneFromFields(rec, scale, cal),
    health: () => ({ ok: true }),
    close() {},
  };
}

export function previewContract(scorer?: InlineAffectScorer) {
  const vaFields = !scorer ? {} : scorer.scale === 'numeric'
    ? { pulseV: { type: 'number', minimum: -1, maximum: 1 }, pulseA: { type: 'number', minimum: -1, maximum: 1 } }
    : { vLevel: { type: 'integer', minimum: -3, maximum: 3 }, aLevel: { type: 'integer', minimum: -3, maximum: 3 } };
  const properties = {
    innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
    ...vaFields,
    focus: { type: 'string', maxLength: 12 },
  };
  return {
    instruction: [
      '我刚读到最新来信，还没有回复。用 JSON 记录这一瞬间我自己的感受，分清对方的经历和我的反应。',
      'innerVoice 用第一人称简述当下感受，最多 64 字。不要写推理过程、计划或回复。',
      'focus 只取来信中引起注意的连续原文，最多 12 字，找不到就填空字符串。',
      scorer ? (scorer.scale === 'numeric' ? NUMERIC_ANCHOR_GUIDE : LEVEL_ANCHOR_GUIDE) : '',
    ].filter(Boolean).join('\n'),
    schema: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties },
  };
}
