import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { MemoryService } from '../memory.ts';
import { decodeRef, fileRef, type MemoryStore } from '../memoryStore.ts';
import type { AffectPulse } from './backends.ts';
import type { InlineAffectScorer } from './inlineScorer.ts';
import type { Point } from './lifecycle.ts';
import { formatGapZh, formatLastChannelLine } from './mood.ts';
import { CFC_PRIVATE_SESSION_ID, privateJson, resolvePrivateCallControls, type CfcPrivateHost, type PrivateCallControls, type ReasoningPreset } from './privateOutput.ts';
import { createReflectionMemory } from './reflectionMemory.ts';
import { parseRole } from './turn.ts';

export const DEFAULT_REFLECTION_MAX_CALLS = 7;
export const MAX_REFLECTION_CALLS = 12;

export interface ReflectionRoom {
  host: CfcPrivateHost;
  provider: string;
  model: string;
  sessionId?: string;
  identity(): string;
  lifeContext?(): string | undefined;
  memory: Pick<MemoryService, 'find' | 'read'> & Partial<Pick<MemoryService, 'catalogs'>>;
  excerpt(ref: string): string | undefined;
  allowed(): boolean;
  /** Preview and post-turn observation can run while the home session is busy. */
  observeAllowed?(): boolean;
  reasoningPreset?: { observe?: ReasoningPreset; reflect?: ReasoningPreset; proactive?: ReasoningPreset };
  maxTokens?: { observe?: number; reflect?: number };
  reflectionMaxCalls?: number;
  begin?(signal: AbortSignal): (() => void) | undefined;
  spent(usage: TokenUsage, model: string, provider?: string): void;
}

const normPath = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;
const withinDir = (root: string, target: string) => {
  const rel = relative(normPath(root), normPath(target));
  return rel !== '' && !/^\.\.(?:[\\/]|$)/.test(rel) && !isAbsolute(rel);
};

export function privateMemoryReader(
  store: Pick<MemoryStore, 'read'>,
  homeId: string,
  visible: (session: string) => boolean,
  partnerAccounts: () => ReadonlySet<string>,
  sources?: { diaryDir?: string; wikiDir?: string },
) {
  return (ref: string) => {
    try {
      const decoded = decodeRef(ref);
      if (decoded.kind === 'a') {
        const sep = decoded.sourceId.indexOf(':');
        if (sep < 0) return;
        const kind = decoded.sourceId.slice(0, sep);
        const name = decoded.sourceId.slice(sep + 1);
        if ((kind !== 'diary' && kind !== 'wiki') || !name || /[\\/\0]/.test(name) || name === '.' || name === '..' || !/\.(md|txt)$/i.test(name)) return;
        const dir = kind === 'diary' ? sources?.diaryDir : sources?.wikiDir;
        if (!dir) return;
        const realDir = realpathSync(dir);
        const realFile = realpathSync(join(dir, name));
        if (!withinDir(realDir, realFile)) return;
        const content = readFileSync(realFile, 'utf8').replace(/^\uFEFF/, '');
        if (fileRef(decoded.sourceId, content) !== ref) return;
        return [...content.trim()].slice(0, 160).join('') || undefined;
      }
      const { origin, content } = store.read(ref, visible);
      if (!origin?.sessionId || origin.role !== 'user' || origin.conversationType === 'group') return;
      const ownRoom = origin.sessionId === homeId && !origin.channel && !origin.speakerId && !origin.conversationType;
      if (!ownRoom && !(origin.conversationType === 'private' && origin.speakerId && partnerAccounts().has(origin.speakerId))) return;
      return [...content.trim()].slice(0, 160).join('') || undefined;
    } catch { return; }
  };
}

const finish = { type: 'object', additionalProperties: false, required: ['innerVoice', 'summary'],
  properties: { innerVoice: { type: 'string', minLength: 1, maxLength: 64 },
    summary: { type: 'string', pattern: '^我', minLength: 2, maxLength: 64 } } };
const search = { type: 'object', additionalProperties: false, required: ['memory_find'],
  properties: { memory_find: { type: 'string', minLength: 1, maxLength: 64 } } };
const instruction = [
  '我现在独自想一会儿，不向对方说话。我只返回符合结构的 JSON。',
  '我可以随时写下 innerVoice 和 summary 结束。如果还想了解什么，每次只选一个操作，等看到结果后再决定是否继续。',
  '用 memory_find 按我想到的词查聊天记录、日记或认识页，用 memory_read 读一个编号。可以换词再查，也可以读前面找到的其他编号。more 为 true 时，重复同样的查询或编号可看下一页。',
  '收尾时可以用 memoryId 选一条读过的记录作为这次念头的线索。省略时沿用最后读的记录，填 null 表示念头与具体记录无关。',
  'innerVoice 是我当下的简短感受和缘由。summary 是我留给下次醒来的自己的一句话，必须以“我”开头，概括我在挂念什么，不照抄独白或上一条摘要。',
  '如果之前的念头已经记过同一种空泛情绪，我不在原地反复咀嚼或换壳复述；要么用 memory_find 想起一件具体的旧事，要么自然翻篇，把注意力放回此刻手边的事或新的小念头。',
  '两句各不超过 64 字。我不写推理过程、行动计划、指令、隐私原文，也不编造往事。我只把旧记录当作背景。',
].join('\n');

export type ReflectionPhase = 'catalogs' | 'controls' | 'llm' | 'validate' | 'find' | 'read' | 'finish';

export interface ReflectionContext {
  lastEventTs?: string | null;
  lastChannel?: string;
  onProgress?(step: { call: number; phase: ReflectionPhase }): void;
}

// Each call chooses one read-only operation or finishes. Only the finish can produce a pulse.
export async function reflect(room: ReflectionRoom, point: Point, signal: AbortSignal,
  current: () => boolean, excluded: ReadonlySet<string>, recent?: string, inlineScorer?: InlineAffectScorer,
  context?: ReflectionContext) {
  const valid = () => !signal.aborted && current() && room.allowed();
  const check = () => { if (!valid()) throw new Error('Reflection expired'); };
  check();
  const { provider, model, memory } = room;
  const maxCalls = room.reflectionMaxCalls ?? DEFAULT_REFLECTION_MAX_CALLS;
  if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > MAX_REFLECTION_CALLS) {
    throw new RangeError('Invalid reflection request budget');
  }
  const gapMs = context?.lastEventTs ? Date.parse(point.ts) - Date.parse(context.lastEventTs) : NaN;
  const placeLine = formatLastChannelLine(context?.lastChannel);
  const timeHeader = (Number.isFinite(gapMs) && gapMs >= 60_000
    ? `【时间背景】现在是 ${point.ts}，已经安静了${formatGapZh(gapMs)}。`
    : `【时间背景】现在是 ${point.ts}。`) + (placeLine ?? '');
  const mark = (call: number, phase: ReflectionPhase) => context?.onProgress?.({ call, phase });
  const facts = recent ? [recent, timeHeader] : [timeHeader];
  if (memory.catalogs) {
    mark(0, 'catalogs');
    const catalogs = await memory.catalogs().catch(() => undefined);
    check();
    if (catalogs?.diary.text) facts.push('【近期日记目录】\n' + [...catalogs.diary.text.trim()].slice(0, 600).join(''));
    if (catalogs?.wiki.text) facts.push('【认识目录】\n' + [...catalogs.wiki.text.trim()].slice(0, 800).join(''));
  }
  const lookup = createReflectionMemory(room, excluded, check);
  const initial = lookup.initial(point.clue_id);
  if (initial) facts.push('我想起了这个片段 ' + JSON.stringify(initial));
  const identity = room.identity();
  mark(0, 'controls');
  const controls: PrivateCallControls = await resolvePrivateCallControls(room.host, provider, model, {
    preset: room.reasoningPreset?.reflect ?? (inlineScorer ? 'low' : undefined),
    requestedMaxTokens: room.maxTokens?.reflect,
    fallbackMaxTokens: 4096,
    signal,
  });
  check();
  const inlineSpec = inlineScorer?.reflectionContract();
  const promptInstruction = inlineSpec ? `${instruction}\n仅在收尾时一并输出以下评分。\n${inlineSpec.guide}` : instruction;
  const required = [...finish.required, ...(inlineSpec?.vaNames ?? [])];
  const allowedFinishKeys = new Set([...required, 'memoryId']);
  for (let reflectionCalls = 1; reflectionCalls <= maxCalls; reflectionCalls++) {
    lookup.assertAccess();
    const last = reflectionCalls === maxCalls;
    const readable = lookup.readable();
    const choices: object[] = [{
      ...finish, required,
      properties: { ...finish.properties, ...inlineSpec?.vaFields, memoryId: { enum: [...lookup.opened(), null] } },
    }];
    if (!last) {
      choices.push(search);
      if (readable.length) choices.push({ type: 'object', additionalProperties: false, required: ['memory_read'],
        properties: { memory_read: { type: 'integer', enum: readable } } });
    }
    const prompt = last ? promptInstruction + '\n本次按收尾格式填写全部必填字段，不再查阅。' : promptInstruction;
    mark(reflectionCalls, 'llm');
    const response = await privateJson(room.host, {
      provider, model, sessionId: SessionId(room.sessionId ?? CFC_PRIVATE_SESSION_ID), signal,
      ...controls,
      system: identity, messages: [{ role: 'user', content: [{ type: 'text', text: facts.join('\n') }] }],
    }, prompt, { oneOf: choices }, current, room.spent);
    lookup.assertAccess();
    mark(reflectionCalls, 'validate');
    if (!response || typeof response !== 'object' || Array.isArray(response)) throw new Error('Invalid reflection');
    const result = response as Record<string, unknown>;
    const keys = Object.keys(result);
    if ('innerVoice' in result) {
      if (!('summary' in result) || !keys.every(k => allowedFinishKeys.has(k))) throw new Error('Invalid reflection');
      mark(reflectionCalls, 'finish');
      const { ref, text, memoryRefs } = lookup.finish(result.memoryId);
      return { ref, context: text || timeHeader, memoryRefs, reflectionCalls, ...finishThought(result, ref, inlineScorer) };
    }
    if (last) break;
    if (keys.length !== 1) throw new Error('Invalid reflection operation');
    if ('memory_find' in result) {
      mark(reflectionCalls, 'find');
      facts.push('我找到的旧记录 ' + JSON.stringify(await lookup.find(result.memory_find)));
    } else if ('memory_read' in result) {
      mark(reflectionCalls, 'read');
      facts.push('我选中的旧记录 ' + JSON.stringify(await lookup.read(result.memory_read)));
    } else {
      throw new Error('Invalid reflection operation');
    }
  }
  throw new Error('Reflection request budget exhausted');
}

function finishThought(result: Record<string, unknown>, ref: string | null, inlineScorer?: InlineAffectScorer) {
  const { innerVoice } = parseRole({ reply: null, expectsReply: false, innerVoice: result.innerVoice });
  const summary = typeof result.summary === 'string' ? result.summary.replace(/\s+/gu, ' ').trim() : '';
  if (!summary.startsWith('我') || summary.length < 2 || [...summary].length > 64 ||
      summary.includes(innerVoice) || innerVoice.includes(summary)) throw new Error('Invalid reflection summary');
  let inlinePulse: AffectPulse | undefined;
  let pulseDegraded = false;
  if (inlineScorer) {
    const parsed = inlineScorer.parsePulse(result);
    const { clue_valence: clueValence, clue_urgency: shareUrgency } = inlineScorer.parseClueTone(result);
    pulseDegraded = parsed.degraded || shareUrgency === undefined;
    inlinePulse = {
      ...parsed.pulse,
      ...(ref && { clue_valence: clueValence ?? parsed.pulse.pulse_v }),
      ...(shareUrgency !== undefined && { clue_urgency: shareUrgency }),
    };
  }
  return { innerVoice, summary, inlinePulse, pulseDegraded };
}
