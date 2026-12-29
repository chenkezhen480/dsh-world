import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import { defineTool, type ToolDefinition, type ToolGuard } from '@deepseek-ai/dsh-tools';
import { errorText, type Faults } from './faults.ts';
import { imagesMessage, shortenArchivedImages, shownImage, storedImage } from './images.ts';
import { MemoryError, type MemoryPage, type MemoryService, type MemoryTextItem } from './memory.ts';
import type { MemoryOrigin } from './memoryStore.ts';
import type { Notes } from './notes.ts';
import { GROUP_PRIVACY, sessionMarker } from './history.ts';
import type { PageRelations } from './wiki.ts';
import { OutsideWorldError, registerScopedTool } from './worldScope.ts';

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };

/**
 * The two tools over long-term memory. They run on the same service as the console; the world and scope are the
 * session's, never a parameter. The scope is asked again after the wait, so a session that left her world while a
 * lookup ran gets nothing back.
 */
export const TOOL_READ_LIMIT = 2000;
const who = (origin?: MemoryOrigin) => origin?.speakerName ?? (origin?.role === 'assistant' ? '我' : origin?.role === 'user' ? '对方' : undefined);
const shownTime = (time: string) => time.replace('T', ' ');
function withNote(...parts: (string | undefined)[]) {
  const note = parts.filter(Boolean).join('\n');
  return note ? { note } : {};
}
const readMore = (nextOffset: number) => `还有后文，接着读时把 offset 填成 ${nextOffset}。`;
function relatedNote(related: PageRelations | undefined): string | undefined {
  if (related?.missing.length && related.staleRefs?.length) return '有些链接指向还没有写到的页，有些引用也已对不上现在的原文。';
  if (related?.missing.length) return '有些链接指向还没有写到的页。';
  if (related?.staleRefs?.length) return '有些引用已对不上现在的原文。需要核对时，用 memory_find 再找一遍。';
  return undefined;
}
function memoryToolError(error: unknown): unknown {
  if (!(error instanceof MemoryError)) return error;
  switch (error.code) {
    case 'cursorExpired': return new MemoryError(error.code, '资料或查找条件变了，去掉 cursor，重新从第一页找。', { cause: error });
    case 'invalidCursor': return new MemoryError(error.code, '这次没能接着翻。请用上一页的 nextCursor，或者去掉 cursor 重新找。', { cause: error });
    case 'sourceChanged': return new MemoryError(error.code, '原文已经改过，用 memory_find 再找一次，再用新 ref 来读。', { cause: error });
    default: return error;
  }
}
/** A wiki page's relations without the empty lists, since every field is resent on every later step. */
function compactRelated(related: PageRelations | undefined) {
  if (!related) return {};
  const kept = Object.fromEntries(Object.entries(related).filter(([, value]) => Array.isArray(value) ? value.length : value !== undefined));
  return Object.keys(kept).length ? { related: kept } : {};
}
/**
 * Said only when words found nothing: the match is literal, and the partner's words are often not the ones written
 * down (他说「房子」，日记里写的是「两居室」). Measured: with months of diary she took five misses for "never said".
 */
export const NO_LITERAL_MATCH = '照字面没找到。换 1 个核心词试一次，或者去掉 query，用 kinds 和 from / to 翻那几天的日记和聊天；连查 2–3 次仍没有就如实说没找到，不必反复换近义词。';
function compactFind(page: MemoryPage<MemoryTextItem>, query: unknown, feeling: unknown, inGroup: boolean) {
  return {
    items: page.items.map(item => ({
      ref: item.ref, time: shownTime(item.time), kind: item.kind, ...(item.kind === 'conversation' ? {} : { title: item.title, timeBasis: item.timeBasis }),
      ...(item.kind === 'conversation' && item.origin?.sessionId ? { session: sessionMarker(item.origin.sessionId) } : {}),
      ...(item.kind === 'conversation' && item.turnId ? { turnId: item.turnId } : {}),
      ...(item.path ? { path: item.path } : {}),
      ...(who(item.origin) ? { who: who(item.origin) } : {}), ...(item.current ? {} : { old: true }),
      ...(item.content === undefined ? {} : { text: shortenArchivedImages(item.content) }),
      ...(item.excerpt ? { excerpt: shortenArchivedImages(item.excerpt) } : {}),
      ...(item.matches ? { matches: item.matches.map(({ line, text }) => ({ line, text: shortenArchivedImages(text) })) } : {}),
      ...(item.nextOffset === undefined ? {} : { nextOffset: item.nextOffset, totalChars: item.totalChars }),
      ...(item.missing ? { missing: item.missing } : {}),
      ...(item.matchedInTurn ? { matchedInTurn: true } : {}),
      ...(item.wikiRefs?.length ? { wikiRefs: item.wikiRefs } : {}),
      ...(item.matchedFeeling ? { matchedFeeling: item.matchedFeeling } : {}),
      ...compactRelated(item.related),
    })),
    remaining: page.remaining,
    ...(page.remainingCapped ? { remainingCapped: true } : {}),
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    ...(page.coverage.state === 'ready' ? {} : { coverage: page.coverage }),
    ...withNote(
      !page.items.length
        ? (feeling ? '没找到对应的日记感受索引，可以换个线索，不必硬找。'
          : page.emptyReason === 'beforeEarliest' ? `这段时间早于记忆库最早一条（${page.earliest ?? ''}），更早的没有留档。`
            : page.emptyReason === 'emptyWindow' ? '这段时间里没有对应的聊天、日记或认识页记录。'
              : query ? NO_LITERAL_MATCH : undefined)
        : undefined,
      page.coverage.state === 'partial' ? '有些来源没能读到，这次结果可能不全。' : undefined,
      page.nextCursor
        ? (page.remainingCapped
          ? `还有超过 ${page.remaining} 条，沿用这次的条件，把 nextCursor 填进 cursor 接着找，或加关键词/时间缩小范围。`
          : `还有 ${page.remaining} 条，沿用这次的条件，把 nextCursor 填进 cursor 接着找。`)
        : undefined,
      page.items.some(item => item.nextOffset !== undefined) ? '想接着读截断的那条原话，用 memory_read，带上它的 ref，把 nextOffset 填进 offset。' : undefined,
      page.items.some(item => item.missing?.length) ? '带 missing 的条目只找到了部分词，missing 里是原处没找到的词。' : undefined,
      page.items.length && inGroup ? GROUP_PRIVACY : undefined,
    ),
  };
}
/** What the tools know of the session that calls them. */
export interface MemoryToolSession {
  worldId?: string;
  images?(): AttachmentStore | undefined;
  /**
   * The session is a group. What she finds is still all hers to read, since a group needs what she lived at home to
   * sound like her; what she found comes with the reminder that knowing it is not the same as telling it (#71).
   */
  inGroup?(): boolean;
  /**
   * The turn under way. What was said in it is archived as it arrives, so a lookup with the partner's own words found
   * those words first: 108 of 118 first lookups of a turn in the 2026-11-29 memory lab.
   */
  turnId?(): string | undefined;
}
export function memoryTools(service: MemoryService, inside: () => boolean, session: MemoryToolSession = {}): ToolDefinition[] {
  const inGroup = () => session.inGroup?.() ?? false;
  const checked = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!inside()) throw new OutsideWorldError();
    try {
      const result = await work();
      if (!inside()) throw new OutsideWorldError();
      return result;
    } catch (error) {
      if (!inside()) throw new OutsideWorldError();
      throw memoryToolError(error);
    }
  };
  return [
    defineTool({
      name: 'memory_find',
      description: [
        'Search past conversations, diary entries, and wiki pages. ',
        ...(service.wiki.dir ? ['If 目录.md or the recent snapshot already lists a relevant page, call wiki_open first (and follow [[links]]) before scanning raw logs. '] : []),
        'When the user mentions past events, people, preferences, or promises—or before making a past-claim or denial (e.g., "从没", "没有", "第一次", "不记得", "以前说过") or asking the user to remind you—call this tool immediately before replying; not recalling does not mean it never happened. ',
        'Pass 1 to 5 space-separated terms in query (multi-word chat matching also counts words split across the same turn; session and turnId are returned so you can pull the full turn), or omit both query and feeling to browse by time or kind. ',
        'Use feeling only when you want a diary by its optional feeling cues (1 to 5 space-separated terms); a cue can match even without a body keyword hit. Use memory_read for the full original text. ',
        'Each call returns at most 8 results; follow nextCursor when more remain, and for list/count questions ("all", "which", "how many") also check kinds: ["wiki"] or a follow-up query instead of stopping at the first few hits.',
      ].join(''),
      parameters: {
        query: { type: 'string', description: 'Use one double-quoted JSON string for 1 to 5 space-separated literal terms (max 200 chars), e.g. {"query":"海边 潮汐"}. Omit to browse by time or kind.' },
        feeling: { type: 'string', description: '1 to 5 space-separated diary feeling cues (diary only).' },
        kinds: { type: 'array', items: { type: 'string' }, description: "Sources to search: 'conversation', 'diary', and/or 'wiki' (notes live in the memory block / note.md, not here)." },
        from: { type: 'string', description: "Inclusive start time as ISO-8601 with timezone offset, e.g. '2026-12-01T00:00:00+08:00' (half-open [from, to))." },
        to: { type: 'string', description: "Exclusive end time as ISO-8601 with timezone offset, e.g. '2026-12-02T00:00:00+08:00'." },
        sourceId: { type: 'string' }, turnId: { type: 'string' },
        role: { type: 'string', enum: ['user', 'assistant'], description: 'Filter chat by role; user includes other group participants.' },
        linkedTo: { type: 'string' },
        order: { type: 'string', description: "'newest' (default) or 'oldest'." },
        cursor: { type: 'string', description: 'Opaque nextCursor from the previous page.' },
      },
      output,
      execute: async input => {
        const { query, feeling } = input as Record<string, unknown>;
        const raw = await checked(() => service.findText(input as Record<string, unknown>, session.turnId?.()));
        const found = compactFind(raw, query, feeling, inGroup());
        return JSON.stringify(found);
      },
    }),
    defineTool({
      name: 'memory_read',
      description: 'Read original text by a ref returned from memory_find; if more text remains, the result indicates how to continue reading.',
      parameters: { ref: { type: 'string', required: true }, offset: { type: 'integer' }, limit: { type: 'integer' } },
      output,
      execute: async input => {
        const found = await checked(() => service.read({ limit: TOOL_READ_LIMIT, ...(input as Record<string, unknown>) }));
        return JSON.stringify({ ref: found.ref, kind: found.kind, title: found.title, time: shownTime(found.time), ...(who(found.origin) ? { who: who(found.origin) } : {}), ...(found.turnId ? { turnId: found.turnId } : {}), content: shortenArchivedImages(found.content), offset: found.offset, ...(found.nextOffset === undefined ? {} : { nextOffset: found.nextOffset }), totalChars: found.totalChars, ...compactRelated(found.related), ...withNote(found.nextOffset === undefined ? undefined : readMore(found.nextOffset), relatedNote(found.related), inGroup() ? GROUP_PRIVACY : undefined) });
      },
    }),
    // Her own pages by the name or alias she gave them: the catalog she sees names them, and a name needs no ref first.
    ...service.wiki.dir ? [defineTool({
      name: 'wiki_open',
      description: 'Open a wiki page by title or alias (optionally one ## section, e.g. "当前状态") to read its content and linked pages.',
      parameters: { title: { type: 'string', required: true }, section: { type: 'string', description: 'Optional ## heading to read only that section.' }, offset: { type: 'integer' }, limit: { type: 'integer' } },
      output,
      execute: async input => {
        const found = await checked(() => service.wiki.open({ limit: TOOL_READ_LIMIT, ...(input as Record<string, unknown>) }));
        return JSON.stringify({ title: found.title, time: shownTime(found.time), content: found.content, offset: found.offset, ...(found.nextOffset === undefined ? {} : { nextOffset: found.nextOffset }), totalChars: found.totalChars, ...compactRelated(found.related), ...withNote(found.nextOffset === undefined ? undefined : readMore(found.nextOffset), relatedNote(found.related), inGroup() ? GROUP_PRIVACY : undefined) });
      },
    })] : [],
    // A picture in memory is one line naming the stored object; the line itself is what brings it back, so nothing is looked up.
    defineTool({
      name: 'memory_image',
      description: 'View an image from memory again. Pass the full "[图片 sha256:… image/jpeg W×H N字节]" marker verbatim from [ through ] as image (for album entries, use the image field from list_photos); the image is attached to the next message.',
      parameters: { image: { type: 'string', required: true } },
      output,
      execute: async ({ image }, context) => {
        const ref = await checked(() => storedImage(session.images?.(), image, context.signal));
        context.deferContext(imagesMessage(shownImage('这是记忆里的那张图片。', ref), session.worldId));
        return '图片已附在下一条消息里。';
      },
    }),
  ];
}

/** Her one way to write a note: added at the end with the time, never an old one changed. */
export function noteTools(notes: Notes, inside: () => boolean): ToolDefinition[] {
  return [defineTool({
    name: 'note_add',
    description: 'Leave a fleeting, short-term timestamped reminder for yourself (sliding window; older reminders naturally expire and are not searchable). Write one note per call (up to 200 characters). When a reminder changes, add a new entry stating it supersedes the old one. For durable cross-session facts, partner preferences, people, or ongoing commitments, write directly into your wiki pages instead.',
    parameters: { notes: { type: 'string', required: true } },
    output,
    execute: async input => {
      if (!inside()) throw new OutsideWorldError();
      const { count, time } = await notes.add(input as Record<string, unknown>);
      return `记下了 ${count} 条（${time}）。`;
    },
  })];
}

/**
 * Gives world sessions their long-term memory tools, whatever the life line does: a session has them
 * while it is in her world, and loses them when it leaves. A registration that fails is a fault, never a broken agent.
 */
export function createWorldToolRegistry(deps: { tools(inside: () => boolean, agent: Agent): ToolDefinition[]; inWorld(agent: Agent): boolean; guard?: ToolGuard; faults: Faults; logger: { error(...args: unknown[]): void } }) {
  const registered = new Map<Agent, (() => void)[]>();
  const guards = new Map<Agent, () => void>();
  const key = (agent: Agent) => `world-tools:${agent.id}`;
  function undo(agent: Agent): boolean {
    const list = registered.get(agent);
    const disposeGuard = guards.get(agent);
    registered.delete(agent); guards.delete(agent); deps.faults.clear(key(agent));
    for (const dispose of (list ?? []).splice(0).reverse()) { try { dispose(); } catch { /* the agent scope is already gone */ } }
    if (disposeGuard) { try { disposeGuard(); } catch { /* the agent scope is already gone */ } }
    return Boolean(list?.length || disposeGuard);
  }
  return {
    /** Registers the tools once; true when the agent's tool list changed. */
    attach(agent: Agent): boolean {
      const inside = () => deps.inWorld(agent);
      let changed = false;
      // Install world security guards independently so a naming clash in optional memory tools never drops policy enforcement.
      if (deps.guard && !guards.has(agent)) {
        try {
          guards.set(agent, agent.ctx.tools.guard(execution => inside() ? deps.guard!(execution) : undefined));
          changed = true;
        } catch (error) {
          deps.faults.set(key(agent), `世界工具门控挂载失败：${errorText(error)}`); deps.logger.error(error);
        }
      }
      if (registered.get(agent)?.length) return changed;
      const done: (() => void)[] = [];
      try {
        for (const tool of deps.tools(inside, agent)) done.push(registerScopedTool(agent, tool, inside));
        registered.set(agent, done); deps.faults.clear(key(agent));
        return changed || done.length > 0;
      } catch (error) {
        for (const dispose of done.reverse()) { try { dispose(); } catch { /* ignore */ } }
        deps.faults.set(key(agent), `世界工具挂载失败：${errorText(error)}`); deps.logger.error(error);
        return changed;
      }
    },
    detach: undo,
    forget(agent: Agent): void { registered.delete(agent); guards.delete(agent); deps.faults.clear(key(agent)); },
    clear(): void { for (const agent of new Set([...registered.keys(), ...guards.keys()])) undo(agent); },
  };
}
