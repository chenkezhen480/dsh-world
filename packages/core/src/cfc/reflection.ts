import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import type { MemoryService } from '../memory.ts';
import { decodeRef, fileRef, type MemoryStore } from '../memoryStore.ts';
import type { AffectPulse } from './backends.ts';
import type { InlineAffectScorer } from './inlineScorer.ts';
import type { Point } from './lifecycle.ts';
import { moodLabelZh } from './mood.ts';
import { privateJson, resolvePrivateCallControls, type CfcPrivateHost, type PrivateCallControls, type ReasoningPreset } from './privateOutput.ts';
import { parseRole } from './turn.ts';

export interface ReflectionRoom {
  host: CfcPrivateHost;
  provider: string;
  model: string;
  /** Optional dedicated route scoped strictly to observe/reflect (never used on proactive replies). */
  dedicatedRoute?: { provider: string; model: string };
  identity(): string;
  memory: Pick<MemoryService, 'find' | 'read'> & Partial<Pick<MemoryService, 'catalogs'>>;
  excerpt(ref: string): string | undefined;
  allowed(): boolean;
  /** Separate admission check for post-turn observation (runs at turn/end, does not require idle/alarm-free). */
  observeAllowed?(): boolean;
  reasoningPreset?: { observe?: ReasoningPreset; reflect?: ReasoningPreset; proactive?: ReasoningPreset };
  maxTokens?: { observe?: number; reflect?: number };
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
const read = { type: 'object', additionalProperties: false, required: ['memory_read'],
  properties: { memory_read: { type: 'integer', minimum: 1 } } };
const instruction = [
  '我现在独自想一会儿，不向对方说话。我只返回符合结构的 JSON。',
  '我可以直接写下 innerVoice 和 summary，也可以先参照目录或自己想到的词，用 memory_find 查找聊天记录、日记或认识页，再用 memory_read 选择一个编号。',
  'innerVoice 是我当下的简短感受和缘由。summary 是我留给下次醒来的自己的一句话，必须以“我”开头，概括我在挂念什么，不照抄独白或上一条摘要。',
  '如果之前的念头已经记过同一种空泛情绪，我不在原地反复咀嚼或换壳复述；要么用 memory_find 想起一件具体的旧事，要么自然翻篇，把注意力放回此刻手边的事或新的小念头。',
  '两句各不超过 64 字。我不写推理过程、行动计划、指令、隐私原文，也不编造往事。我只把旧记录当作背景。',
].join('\n');

// Only these two read-only operations are reachable. Model-selected ordinals never become raw refs.
export async function reflect(room: ReflectionRoom, point: Point, signal: AbortSignal,
  current: () => boolean, excluded: ReadonlySet<string>, recent?: string, inlineScorer?: InlineAffectScorer) {
  const valid = () => !signal.aborted && current() && room.allowed();
  const check = () => { if (!valid()) throw new Error('Reflection expired'); };
  check();
  const useDedicated = Boolean(room.dedicatedRoute?.provider && room.dedicatedRoute.model
    && room.host.supports(room.dedicatedRoute.provider, room.dedicatedRoute.model));
  const provider = useDedicated ? room.dedicatedRoute!.provider : room.provider;
  const model = useDedicated ? room.dedicatedRoute!.model : room.model;
  const { memory } = room;
  const mood = '【此刻心境】现在是' + point.ts + '，我感到' + moodLabelZh(point.mood_label) + '。';
  const facts = recent ? [recent, mood] : [mood];
  if (memory.catalogs) {
    try {
      const catalogs = await memory.catalogs();
      check();
      if (catalogs.diary.text) facts.push('【近期日记目录】\n' + [...catalogs.diary.text.trim()].slice(0, 600).join(''));
      if (catalogs.wiki.text) facts.push('【认识目录】\n' + [...catalogs.wiki.text.trim()].slice(0, 800).join(''));
    } catch { /* Non-fatal: continue reflection without catalogs if unavailable. */ }
  }
  const memoryRefs = new Set<string>();
  const identity = room.identity();
  const controls: PrivateCallControls = await resolvePrivateCallControls(room.host, provider, model, {
    preset: room.reasoningPreset?.reflect ?? (inlineScorer ? 'low' : undefined),
    requestedMaxTokens: room.maxTokens?.reflect,
    fallbackMaxTokens: 4096,
    signal,
  });
  check();
  const inlineSpec = inlineScorer?.reflectionContract();
  const finishSchema = inlineSpec
    ? {
        type: 'object',
        additionalProperties: false,
        required: ['innerVoice', 'summary', ...inlineSpec.vaNames],
        properties: { ...finish.properties, ...inlineSpec.vaFields },
      }
    : finish;
  const promptInstruction = inlineSpec ? `${instruction}\n${inlineSpec.guide}` : instruction;
  const allowedFinishKeys = inlineSpec ? new Set(['innerVoice', 'summary', ...inlineSpec.vaNames]) : new Set(['innerVoice', 'summary']);
  const ask = async (choices: object[]) => {
    check();
    const result = await privateJson(room.host, {
      provider, model, signal,
      ...controls,
      system: identity, messages: [{ role: 'user', content: [{ type: 'text', text: facts.join('\n') }] }],
    }, promptInstruction, { oneOf: [finishSchema, ...choices] }, current, room.spent);
    check();
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid reflection');
    const keys = Object.keys(result);
    if ('innerVoice' in result) {
      if (!('summary' in result) || !keys.every(k => allowedFinishKeys.has(k))) throw new Error('Invalid reflection');
    } else if (keys.length !== 1) {
      throw new Error('Invalid reflection');
    }
    return result as Record<string, unknown>;
  };
  let ref = point.clue_id && !excluded.has(point.clue_id) ? point.clue_id : null;
  let text = ref ? room.excerpt(ref) : undefined;
  if (!text) ref = null;
  if (ref && text) {
    memoryRefs.add(ref);
    facts.push('我想起了这个片段 ' + JSON.stringify(text));
  }
  let result = await ask([search]);
  if ('memory_find' in result) {
    const query = result.memory_find;
    if (typeof query !== 'string' || !query.trim() || [...query].length > 64) throw new Error('Invalid memory query');
    const page = await memory.find({ query: query.trim(), kinds: ['conversation', 'diary', 'wiki'], limit: 8 });
    check();
    const hits = page.items.filter(item => !excluded.has(item.ref) && room.excerpt(item.ref)).slice(0, 3);
    for (const item of hits) memoryRefs.add(item.ref);
    facts.push('我找到的旧记录 ' + JSON.stringify(hits.map((item, i) => ({
      id: i + 1, kind: item.kind, title: item.title, date: item.time, text: item.excerpt.slice(0, 80),
    }))));
    result = await ask(hits.length ? [read] : []);
    if ('memory_read' in result) {
      const n = result.memory_read;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || !hits[n - 1]) throw new Error('Invalid memory choice');
      ref = hits[n - 1].ref;
      const record = await memory.read({ ref, limit: 480 });
      check();
      if (record.ref !== ref || !room.excerpt(ref)) throw new Error('Memory revoked');
      text = record.content;
      facts.push('我选中的旧记录 ' + JSON.stringify(text));
      result = await ask([]);
    }
  }
  const { innerVoice } = parseRole({ reply: null, expectsReply: false, innerVoice: result.innerVoice });
  const summary = typeof result.summary === 'string' ? result.summary.replace(/\s+/gu, ' ').trim() : '';
  if (!summary.startsWith('我') || summary.length < 2 || [...summary].length > 64 ||
      summary.includes(innerVoice) || innerVoice.includes(summary)) throw new Error('Invalid reflection summary');
  let inlinePulse: AffectPulse | undefined;
  let pulseDegraded = false;
  if (inlineScorer) {
    const routeKey = `${provider}/${model}`;
    const parsed = inlineScorer.parsePulse(result, routeKey);
    pulseDegraded = parsed.degraded;
    const clueTone = ref ? inlineScorer.parseClueTone(result, routeKey) : {};
    inlinePulse = {
      ...parsed.pulse,
      ...(ref ? {
        clue_valence: clueTone.clue_valence ?? parsed.pulse.pulse_v,
        clue_urgency: clueTone.clue_urgency ?? 0,
      } : {}),
    };
  }
  return { ref, context: text || mood, innerVoice, summary, memoryRefs: [...memoryRefs], inlinePulse, pulseDegraded };
}
