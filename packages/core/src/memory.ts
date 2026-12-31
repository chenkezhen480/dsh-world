import { createAuthorFiles, type AuthorDoc, type MemorySources } from './memoryFiles.ts';
import {
  MAX_QUERY_CHARS, MEMORY_KINDS, MemoryError, chatRef, decodeRef, excerptOf, fileRef, localDayStart, sha,
  type FindParams, type MemoryItem, type MemoryItemMeta, type MemoryKind, type MemoryStatus, type MemoryStore, type ReadResult,
} from './memoryStore.ts';
import type { ConversationRecord } from './types.ts';
import { errorText } from './faults.ts';
import { bestMatch, matchingLines, queryTerms, sections, wikiMatchingLines, type Match, type MatchUnit, type MemoryMatchLine } from './memoryMatch.ts';
import { formatWikiLint, nearTitles, pageNamed, pageRelations, wikiBackrefs, wikiCatalog, wikiCurrentPicture, wikiGaps, wikiSection, wikiTriggerEntries, type PageRelations, type WikiTriggerEntry } from './wiki.ts';
import { createObservationCache, formatObservationFull, formatUncoveredObservations, uncoveredObservations, type StoredObservation } from './wikiObservations.ts';
import { recentDiaryCatalog } from './diaryMemory.ts';
import { formatLocalTime } from './timeContext.ts';

export { MEMORY_KINDS, MemoryError } from './memoryStore.ts';
export { readStable } from './memoryFiles.ts';
export type { MemoryErrorCode, MemoryItem, MemoryKind, MemoryStatus } from './memoryStore.ts';
export type { MemorySources } from './memoryFiles.ts';

export interface MemoryTextItem extends MemoryItemMeta {
  content?: string;
  path?: string;
  matches?: MemoryMatchLine[];
  excerpt?: string;
  nextOffset?: number;
  totalChars?: number;
  /** True when multi-term chat match succeeded across lines of the same turn rather than one line. */
  matchedInTurn?: boolean;
  /** Wiki page titles that cite this record or document via `引用：` or `[mem:...]`. */
  wikiRefs?: string[];
}
export type EmptyFindReason = 'beforeEarliest' | 'emptyWindow' | 'noMatch';
export interface MemoryPage<Item = MemoryItem> {
  items: Item[]; remaining: number; remainingCapped?: true; nextCursor?: string; coverage: MemoryStatus; search: { method: 'browse' | 'fts' | 'scan'; elapsedMs: number };
  /** Set only on empty non-feeling searches to distinguish missing archive history from literal misses. */
  emptyReason?: EmptyFindReason;
  earliest?: string;
}
export interface MemoryContent {
  ref: string; sourceId: string; kind: MemoryKind; version: string; title: string; time: string; timeBasis: ReadResult['timeBasis']; current: boolean;
  content: string; offset: number; nextOffset?: number; totalChars: number; turnId?: string; origin?: ReadResult['origin'];
  /** A wiki page's links each way and what they miss. */
  related?: PageRelations;
}
interface CatalogResult { text?: string; failure?: string }
export interface MemoryService {
  find(input: Record<string, unknown>, exceptTurnId?: string): Promise<MemoryPage>;
  /** The model sees chat text and matching lines in written files. Its turn under way is already in its context. */
  findText(input: Record<string, unknown>, exceptTurnId?: string): Promise<MemoryPage<MemoryTextItem>>;
  hasConversations(fromMs: number, toMs: number): boolean;
  conversationsBetween(fromMs: number, toMs: number): ConversationRecord[];
  read(input: Record<string, unknown>): Promise<MemoryContent>;
  status(): MemoryStatus;
  catalogs(): Promise<{ wiki: CatalogResult; diary: CatalogResult }>;
  /** Her wiki and the gaps her evening review is told about. */
  wiki: {
    dir?: string;
    gaps(): Promise<string | undefined>;
    /** Extended mechanical lint for evening Dreaming (links, catalog, stale refs, relative dates, oversized, stale threads). */
    lint(): Promise<string | undefined>;
    /** Always-loaded summary extracted from `kind: partner` and active `kind: thread` pages. */
    picture(): Promise<string | undefined>;
    /** Concrete trigger entries extracted from wiki page titles and YAML aliases. */
    triggers(): Promise<WikiTriggerEntry[]>;
    /** One page by its name or alias (optionally one `##` section), with its relations. */
    open(input: Record<string, unknown>): Promise<MemoryContent>;
  };
}
export interface MemoryDeps {
  store: MemoryStore;
  timeZone: string;
  sources: MemorySources;
  wikiCatalogMaxChars?: () => number;
  /** Whether the caller may see this chat session; may throw while the host cannot say yet, which counts as no. */
  visible(sessionId: string): boolean;
  now?: () => Date;
}
export const DEFAULT_FIND_LIMIT = 20, MAX_FIND_LIMIT = 100, DEFAULT_READ_LIMIT = 4000, MAX_READ_LIMIT = 16000;
export const TOOL_FIND_LIMIT = 8;
const TOOL_CHAT_CHARS = 8000;

const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
function text(input: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max) throw new MemoryError('invalidQuery', `${key} 必须是不超过 ${max} 个字符的字符串`);
  return value;
}
function time(input: Record<string, unknown>, key: 'from' | 'to', timeZone: string): number | undefined {
  const value = text(input, key, 40);
  if (value === undefined) return undefined;
  const ms = iso.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new MemoryError('invalidQuery', `${key} 需要带时区的 ISO 时间（如 2026-10-30T00:00:00+08:00）；日期请按 ${timeZone} 换算成当天零点`);
  return ms;
}
function whole(input: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = input[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new MemoryError('invalidQuery', `${key} 必须是 ${min} 到 ${max} 的整数；使用默认值请省略 ${key}`);
  return value;
}
/** desc and asc are the words she reaches for out of habit; refused, they cost her a step for nothing. */
const ORDERS = new Map<unknown, 'newest' | 'oldest'>([[undefined, 'newest'], [null, 'newest'], ['newest', 'newest'], ['oldest', 'oldest'], ['desc', 'newest'], ['asc', 'oldest']]);
/** Newest or oldest first, from what a lookup was given. */
export function findOrder(value: unknown): 'newest' | 'oldest' {
  const order = ORDERS.get(value);
  if (!order) throw new MemoryError('invalidQuery', 'order 只能是 newest 或 oldest；默认 newest 请省略 order');
  return order;
}
/** The one place a query is checked, for the tools and the console alike. */
export function normalizeFind(input: Record<string, unknown>, timeZone: string, maxLimit = MAX_FIND_LIMIT): FindParams {
  const query = text(input, 'query', MAX_QUERY_CHARS * 4);
  const feeling = text(input, 'feeling', MAX_QUERY_CHARS * 4);
  for (const [field, value] of [['query', query], ['feeling', feeling]] as const) {
    if (value !== undefined && (Array.from(value).length > MAX_QUERY_CHARS || value.includes('\0'))) throw new MemoryError('invalidQuery', `${field} 不能超过 ${MAX_QUERY_CHARS} 个字符，也不能含空字符`);
  }
  const KIND_ALIASES = new Map<unknown, MemoryKind>([
    ['conversation', 'conversation'], ['chat', 'conversation'],
    ['diary', 'diary'], ['wiki', 'wiki'],
  ]);
  const kindsInput = input.kinds;
  if (kindsInput !== undefined && kindsInput !== null && (!Array.isArray(kindsInput) || kindsInput.some(kind => !KIND_ALIASES.has(kind)))) {
    const askedNote = Array.isArray(kindsInput) && kindsInput.some(kind => kind === 'note' || kind === 'notes');
    throw new MemoryError('invalidQuery', `kinds 只能是 ${MEMORY_KINDS.join('、')}${askedNote ? '（笔记位于近期记忆块与 note.md，不在此处检索）' : ''}`);
  }
  const order = findOrder(input.order);
  const role = text(input, 'role', 9);
  if (role !== undefined && role !== 'user' && role !== 'assistant') throw new MemoryError('invalidQuery', 'role 只能是 user 或 assistant');
  const fromMs = time(input, 'from', timeZone), toMs = time(input, 'to', timeZone);
  if (fromMs !== undefined && toMs !== undefined && fromMs >= toMs) throw new MemoryError('invalidQuery', 'from 必须早于 to（区间左闭右开）');
  const kinds = kindsInput?.length ? [...new Set(kindsInput.map(kind => KIND_ALIASES.get(kind)!))] : undefined;
  const sourceId = text(input, 'sourceId', 300), turnId = text(input, 'turnId', 300), linkedTo = text(input, 'linkedTo', 2000), cursor = text(input, 'cursor', 4000);
  return {
    order, limit: whole(input, 'limit', Math.min(DEFAULT_FIND_LIMIT, maxLimit), 1, maxLimit),
    ...(query === undefined ? {} : { query, terms: queryTerms(query) }), ...(kinds ? { kinds } : {}), ...(fromMs === undefined ? {} : { fromMs }), ...(toMs === undefined ? {} : { toMs }),
    ...(feeling === undefined ? {} : { feeling, feelingTerms: queryTerms(feeling, 'feeling') }),
    ...(sourceId ? { sourceId } : {}), ...(turnId ? { turnId } : {}), ...(linkedTo ? { linkedTo } : {}), ...(cursor ? { cursor } : {}), ...(role ? { role } : {}),
  };
}
export function normalizeRead(input: Record<string, unknown>): { ref: string; offset: number; limit: number } {
  const ref = text(input, 'ref', 2000);
  if (!ref) throw new MemoryError('invalidQuery', 'ref 必须是 memory_find 给出的引用');
  return { ref, offset: whole(input, 'offset', 0, 0, Number.MAX_SAFE_INTEGER), limit: whole(input, 'limit', DEFAULT_READ_LIMIT, 1, MAX_READ_LIMIT) };
}
export function normalizeOpen(input: Record<string, unknown>): { title: string; section?: string; offset: number; limit: number } {
  const title = text(input, 'title', 200);
  if (!title?.trim()) throw new MemoryError('invalidQuery', 'title 写认识页的页名，就是目录里 [[ ]] 中间的字');
  const section = text(input, 'section', 100);
  return { title, ...(section?.trim() ? { section: section.trim() } : {}), offset: whole(input, 'offset', 0, 0, Number.MAX_SAFE_INTEGER), limit: whole(input, 'limit', DEFAULT_READ_LIMIT, 1, MAX_READ_LIMIT) };
}

/** A hit of either source, before it becomes an item: what the filters and the ordering need. `hits`: how many of the query's words its best place has. */
interface Candidate { item: MemoryItemMeta; content: string; path?: string; at?: number; matchedSection?: MatchUnit; hits: number; lineHits?: number; matchedInTurn?: boolean; feelingHits: number; timeMs: number }
const chatKind = (params: FindParams) => !params.kinds || params.kinds.includes('conversation');
const asksForChat = (params: FindParams) => chatKind(params) && (!params.feelingTerms || !!params.terms) && (!params.sourceId || params.sourceId.startsWith('chat:'));
/** The filters every candidate passes the same way, whichever source it came from. */
function accepts(candidate: Candidate, params: FindParams): boolean {
  const { item } = candidate;
  return (!params.kinds || params.kinds.includes(item.kind)) && (!params.sourceId || item.sourceId === params.sourceId)
    && (!params.role || item.origin?.role === params.role)
    && (!params.exceptTurnId || item.turnId !== params.exceptTurnId)
    && (params.fromMs === undefined || candidate.timeMs >= params.fromMs) && (params.toMs === undefined || candidate.timeMs < params.toMs)
    && ((!params.terms && !params.feelingTerms) || candidate.hits > 0 || candidate.feelingHits > 0);
}
/** Only a query of several words says what a result lacks, so a partial match is never taken for a whole one. */
const missingOf = (match: Match | undefined, terms: readonly string[] | undefined) => terms && terms.length > 1 && match?.missing.length ? { missing: match.missing } : {};
/** Her files count words by section; a wiki page is also found by its title, its file name, which the page itself need not repeat. */
function authorCandidate(doc: AuthorDoc, { terms, feelingTerms }: FindParams): Candidate {
  const content = doc.diaryIndex?.body ?? doc.content;
  const units = terms && sections(content, doc.kind === 'wiki' ? doc.title : undefined);
  const match = units && terms && bestMatch(units, terms);
  const matchedSection = match?.hits ? units?.findLast(unit => unit.offset <= match.at) : undefined;
  let feelingHits = 0, matchedFeeling: string | undefined;
  if (feelingTerms && doc.diaryIndex) {
    // Only one cue counts: words from unrelated moments in the same diary should not add up.
    for (const cue of doc.diaryIndex.feelings) {
      const hits = feelingTerms.filter(term => cue.includes(term)).length;
      if (hits > feelingHits) { feelingHits = hits; matchedFeeling = cue; }
    }
  }
  const item = { ref: doc.ref, sourceId: doc.sourceId, kind: doc.kind, title: doc.title, time: doc.time, timeBasis: doc.timeBasis, current: true, ...missingOf(match, terms), ...(matchedFeeling ? { matchedFeeling } : {}) };
  return { item, content, path: doc.path, ...(match ? { at: match.at } : {}), ...(matchedSection ? { matchedSection } : {}), hits: match?.hits ?? 0, feelingHits, timeMs: doc.timeMs };
}
/** A chat line is one place; FTS-matched terms keep Porter-stemmed hits from being dropped by literal checks. */
function chatCandidate(
  store: MemoryStore,
  record: ConversationRecord,
  terms: readonly string[] | undefined,
  turnMatched?: readonly string[],
  lineMatched?: readonly string[],
): Candidate {
  const match = terms && bestMatch([{ text: record.content, offset: 0 }], terms);
  const lineHits = lineMatched ? lineMatched.length : (match?.hits ?? 0);
  const effectiveHits = turnMatched && turnMatched.length > lineHits ? turnMatched.length : lineHits;
  const effectiveMissing = terms && terms.length > 1
    ? (turnMatched ? terms.filter(term => !turnMatched.includes(term)) : lineMatched ? terms.filter(term => !lineMatched.includes(term)) : match?.missing ?? [])
    : [];
  const matchedInTurn = Boolean(terms && terms.length > 1 && turnMatched && turnMatched.length > lineHits);
  const missing = terms && terms.length > 1 && effectiveMissing.length ? { missing: effectiveMissing } : {};
  const item = { ...store.item(record), ...missing };
  return { item, content: record.content, ...(match ? { at: match.at } : {}), hits: effectiveHits, lineHits, ...(matchedInTurn ? { matchedInTurn: true } : {}), feelingHits: 0, timeMs: Date.parse(record.occurredAt) };
}

const OBS_MATCH_LINE_CHARS = 420;
function observationMatchLines(content: string, terms: readonly string[]): MemoryMatchLine[] {
  const lines = content.split('\n').map(line => line.replace(/\r$/, '')).filter(Boolean);
  const hits: MemoryMatchLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (i === 0 || terms.some(term => line.includes(term))) {
      const chars = Array.from(line);
      if (chars.length <= OBS_MATCH_LINE_CHARS) {
        hits.push({ line: i + 1, text: line });
      } else {
        const matchAt = terms.map(term => line.indexOf(term)).find(at => at >= 0) ?? 0;
        const lead = Array.from(line.slice(0, matchAt)).length;
        const start = Math.max(0, Math.min(chars.length - OBS_MATCH_LINE_CHARS, lead - 80));
        hits.push({ line: i + 1, text: chars.slice(start, start + OBS_MATCH_LINE_CHARS).join('') });
      }
    }
  }
  return hits;
}
function toolItem({ item, content, path, matchedSection, matchedInTurn }: Candidate, params: FindParams, allDocs: readonly AuthorDoc[]): MemoryTextItem {
  const backrefs = item.kind === 'conversation' ? wikiBackrefs(item.ref, allDocs) : [];
  const refsField = backrefs.length ? { wikiRefs: backrefs } : {};
  if (item.kind !== 'conversation') return {
    ...item, path,
    ...(matchedSection && params.terms
      ? { matches: item.sourceId.startsWith('obs:') ? observationMatchLines(content, params.terms) : item.kind === 'wiki' ? wikiMatchingLines(content, params.terms) : matchingLines(content, matchedSection, params.terms) }
      : item.matchedFeeling ? { excerpt: excerptOf(content) } : {}),
  };
  const extra = { ...(matchedInTurn ? { matchedInTurn: true } : {}), ...refsField };
  if (content.length <= TOOL_CHAT_CHARS) return { ...item, content, ...extra };
  const chars = Array.from(content);
  if (chars.length <= TOOL_CHAT_CHARS) return { ...item, content, ...extra };
  const start = chars.slice(0, TOOL_CHAT_CHARS).join('');
  const beyond = params.terms?.find(term => !start.includes(term) && content.includes(term));
  return {
    ...item, content: start, nextOffset: TOOL_CHAT_CHARS, totalChars: chars.length, ...extra,
    ...(beyond ? { excerpt: excerptOf(content, content.indexOf(beyond)) } : {}),
  };
}

/** The state a page cursor was taken in: it applies only while nothing it depends on has changed. */
interface CursorState { hash: string; upTo: number; revisions: number; files: string; offset: number }

/**
 * The one entry to long-term memory: tools and console call the same `find` and `read`. Nothing is indexed: chat is
 * scanned in the archive and her files are read when asked, so there is no queue to wait for and no index to rebuild.
 */
export function createMemory(deps: MemoryDeps): MemoryService {
  const { store, timeZone } = deps;
  const authors = createAuthorFiles(deps.sources, timeZone);
  const obsCache = deps.sources.wikiDir ? createObservationCache(deps.sources.wikiDir) : undefined;
  const now = deps.now ?? (() => new Date());
  let checkedAt = now().toISOString();
  const scopeFailures = new Map<string, string>();
  const canSee = (sessionId: string): boolean => {
    try { const yes = deps.visible(sessionId); scopeFailures.delete('scope'); return yes; }
    catch (error) { scopeFailures.set('scope', `暂时说不清哪些会话在范围内：${errorText(error)}`); return false; }
  };
  const sessionsInScope = () => store.sessionIds().filter(canSee);
  const docs = async () => { const all = await authors.docs(); checkedAt = now().toISOString(); return all; };
  function obsDocOf(obs: StoredObservation): AuthorDoc {
    const sourceId = `obs:${obs.id}`;
    const content = formatObservationFull(obs);
    const day = localDayStart(obs.date, timeZone);
    return {
      sourceId, kind: 'wiki', path: obsCache!.file, title: `观测：${obs.subject}`, content, ref: fileRef(sourceId, content),
      links: obs.ref ? [obs.ref] : [], pages: [],
      timeMs: day?.ms ?? Date.parse(`${obs.date}T00:00:00Z`), time: day?.time ?? `${obs.date}T00:00:00Z`, timeBasis: 'fileObserved',
    };
  }
  const loadObs = async () => obsCache ? await obsCache.load() : { items: [] as StoredObservation[], stat: 'none' };

  function status(): MemoryStatus {
    const failures = [...authors.failures(), ...[...scopeFailures].map(([sourceId, message]) => ({ sourceId, message }))];
    return { state: failures.length ? 'partial' : 'ready', failures, checkedAt };
  }
  function readCursor(cursor: string, hash: string, files: string, revisions: number): CursorState {
    let parsed: Partial<CursorState>;
    try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<CursorState>; } catch { throw new MemoryError('invalidCursor', '翻页游标无效'); }
    if (typeof parsed.hash !== 'string' || !Number.isSafeInteger(parsed.upTo) || !Number.isSafeInteger(parsed.revisions) || typeof parsed.files !== 'string' || !Number.isSafeInteger(parsed.offset) || parsed.offset! < 0) throw new MemoryError('invalidCursor', '翻页游标无效');
    if (parsed.hash !== hash || parsed.revisions !== revisions || parsed.files !== files) throw new MemoryError('cursorExpired', '查询条件、访问范围或资料已经变化，请重新查询（cursorExpired）');
    return parsed as CursorState;
  }
  const cursorOf = (state: CursorState) => Buffer.from(JSON.stringify(state)).toString('base64url');

  /**
   * What a ref points at now: her file as it is, or a chat line she may see; `unseen` for a line out of her sight,
   * which is not hers to judge; nothing when it no longer finds the text it cited.
   */
  function resolve(ref: string, all: readonly AuthorDoc[], obsDocs: readonly AuthorDoc[] = []): { file: AuthorDoc } | { record: NonNullable<ReturnType<MemoryStore['byRecordId']>> } | 'unseen' | undefined {
    let decoded: ReturnType<typeof decodeRef>;
    try { decoded = decodeRef(ref); } catch { return undefined; }
    if (decoded.kind === 'a') {
      const pool = decoded.sourceId.startsWith('obs:') ? obsDocs : all;
      const file = pool.find(doc => doc.ref === ref);
      return file ? { file } : undefined;
    }
    const record = store.byRecordId(decoded.recordId);
    if (!record) return undefined;
    if (!canSee(record.sourceSessionId)) return 'unseen';
    return chatRef(record.recordId, record.content) === ref ? { record } : undefined;
  }
  /** What a link-following query looks at: the files that cite the ref and what the ref's own file cites, never a line she may not see. */
  function linked(ref: string, all: readonly AuthorDoc[], params: FindParams, obsDocs: readonly AuthorDoc[] = []): Candidate[] {
    const found = new Map<string, Candidate>();
    for (const doc of [...all, ...obsDocs]) if (doc.links.includes(ref)) found.set(doc.ref, authorCandidate(doc, params));
    for (const target of [...all, ...obsDocs].find(doc => doc.ref === ref)?.links ?? []) {
      const now = resolve(target, all, obsDocs);
      if (typeof now !== 'object') continue;
      if ('file' in now) found.set(now.file.ref, authorCandidate(now.file, params));
      else found.set(target, chatCandidate(store, now.record, params.terms));
    }
    return [...found.values()];
  }

  const wikiPages = (all: readonly AuthorDoc[]) => all.filter(doc => doc.kind === 'wiki');
  /** Her `引用：` refs that no longer find the text they cited. */
  const staleRefs = (doc: AuthorDoc, all: readonly AuthorDoc[]) => doc.links.filter(ref => resolve(ref, all) === undefined);
  function relationsOf(doc: AuthorDoc, all: readonly AuthorDoc[]): PageRelations {
    const stale = staleRefs(doc, all);
    return { ...pageRelations(doc, wikiPages(all)), ...(stale.length ? { staleRefs: stale.slice(0, 5) } : {}) };
  }
  /** A wiki page comes back with its relations; any other item as it is. */
  function withRelations<Item extends MemoryItemMeta>(item: Item, all: readonly AuthorDoc[]): Item {
    const doc = item.kind === 'wiki' ? all.find(each => each.sourceId === item.sourceId) : undefined;
    return doc ? { ...item, related: relationsOf(doc, all) } : item;
  }
  function catalogResult(kind: 'wiki' | 'diary', text: string | undefined): CatalogResult {
    const failure = authors.failures().filter(({ sourceId }) => sourceId === `dir:${kind}` || sourceId.startsWith(`${kind}:`)).map(({ message }) => message).join('；');
    return { ...(text ? { text } : {}), ...(failure ? { failure } : {}) };
  }
  const wiki: MemoryService['wiki'] = {
    ...(deps.sources.wikiDir ? { dir: deps.sources.wikiDir } : {}),
    async gaps() {
      if (!deps.sources.wikiDir) return undefined;
      const all = await docs();
      return wikiGaps(wikiPages(all), page => staleRefs(page, all));
    },
    async lint() {
      if (!deps.sources.wikiDir) return undefined;
      const [all, obs] = await Promise.all([docs(), loadObs()]);
      const pages = wikiPages(all);
      const base = formatWikiLint(pages, page => staleRefs(page, all), now().getTime());
      // Pending review items are already shown in full by `obsDigest`; flag Dreaming or acked items missing from `.md` pages.
      const checkItems = obs.items.filter(item => item.source === 'dream' || item.acked);
      const uncoveredHint = formatUncoveredObservations(uncoveredObservations(checkItems, pages));
      return [base, uncoveredHint].filter(Boolean).join('\n') || undefined;
    },
    async picture() {
      if (!deps.sources.wikiDir) return undefined;
      return wikiCurrentPicture(wikiPages(await docs()), undefined, now().getTime());
    },
    async triggers() {
      if (!deps.sources.wikiDir) return [];
      return wikiTriggerEntries(wikiPages(await docs()));
    },
    async open(input) {
      const { title, section, offset, limit } = normalizeOpen(input);
      if (!deps.sources.wikiDir) throw new MemoryError('notFound', '这个世界没有认识页');
      const all = await docs(), pages = wikiPages(all), page = pageNamed(pages, title);
      if (!page) {
        const near = nearTitles(pages, title);
        throw new MemoryError('notFound', near.length ? `没有叫「${title}」的认识页；有的页：${near.join('、')}` : '还没有写过认识页');
      }
      const found = fileFound(page);
      if (section) {
        const body = wikiSection(page.content, section);
        if (body === undefined) throw new MemoryError('notFound', `认识页「${page.title}」里没有「${section}」这一节`);
        return contentPage({ ...found, content: body }, offset, limit, relationsOf(page, all));
      }
      return contentPage(found, offset, limit, relationsOf(page, all));
    },
  };

  async function findPage<Item extends MemoryItemMeta>(
    input: Record<string, unknown>,
    exceptTurnId: string | undefined,
    project: (candidate: Candidate, params: FindParams, allDocs: readonly AuthorDoc[]) => Item,
  ): Promise<MemoryPage<Item>> {
    const started = performance.now();
    const params = { ...normalizeFind(input, timeZone), ...(exceptTurnId ? { exceptTurnId } : {}) };
    const wantsWikiOrObs = !params.kinds || params.kinds.includes('wiki') || Boolean(params.linkedTo);
    const [all, obs] = await Promise.all([docs(), wantsWikiOrObs ? loadObs() : Promise.resolve({ items: [] as StoredObservation[], stat: 'none' })]);
    const sessions = sessionsInScope();
    if (params.linkedTo) {
      const session = store.refSession(params.linkedTo);
      if (session !== undefined && !canSee(session)) throw new MemoryError('outOfScope', 'linkedTo 指向的聊天不在当前可读范围内');
    }
    const pages = wikiPages(all);
    // Include uncovered atomic observations (plus exact obs: sourceId lookups) so items Stage 2 missed stay searchable.
    const searchableObs = obs.items.length
      ? (params.sourceId?.startsWith('obs:') || params.linkedTo ? obs.items : uncoveredObservations(obs.items, pages)).map(obsDocOf)
      : [];
    const hash = sha(JSON.stringify([params.query ?? null, params.kinds ?? null, params.fromMs ?? null, params.toMs ?? null, params.sourceId ?? null, params.turnId ?? null, params.linkedTo ?? null, params.order, params.exceptTurnId ?? null, [...sessions].sort(), ...(params.role ? [params.role] : []), ...(params.feeling ? [{ feeling: params.feeling }] : [])]));
    const files = sha([...all.map(doc => doc.sourceId + doc.ref), ...(obs.stat !== 'none' ? [`_obs:${obs.stat}`] : [])].sort().join('\n'));
    const { head, revisions } = store.snapshot();
    const resumed = params.cursor ? readCursor(params.cursor, hash, files, revisions) : undefined;
    const upTo = resumed?.upTo ?? head, offset = resumed?.offset ?? 0;
    const want = offset + params.limit + 1;
    let candidates: Candidate[];
    let total: number;
    let remainingCapped = false;
    let chatMethod: 'browse' | 'fts' | 'scan' = params.query || params.feeling ? 'scan' : 'browse';
    if (params.linkedTo) {
      candidates = linked(params.linkedTo, all, params, searchableObs).filter(candidate => accepts(candidate, params));
      total = candidates.length;
    } else {
      const chatRes = asksForChat(params) ? store.findWithMethod(params, sessions, upTo, want) : { records: [], method: chatMethod };
      const chatRecords = chatRes.records;
      if (asksForChat(params)) chatMethod = chatRes.method;
      const lineMap = params.terms?.length && chatMethod === 'fts' && chatRecords.length
        ? store.lineHitsByRecord(chatRecords.map(record => record.recordId), params.terms)
        : undefined;
      const turnMap = params.terms && params.terms.length > 1 && !params.turnId && chatRecords.length
        ? store.turnHits(chatRecords.map(record => record.turnId), params.terms)
        : undefined;
      const chat = chatRecords.map(record => chatCandidate(store, record, params.terms, turnMap?.get(record.turnId), lineMap?.get(record.recordId)));
      const writtenPool = params.turnId || params.role ? [] : [...all, ...searchableObs];
      const written = writtenPool.map(doc => authorCandidate(doc, params)).filter(candidate => accepts(candidate, params));
      candidates = [...chat, ...written];
      // Bound counting on large archives so common words never trigger a 50k-row recount just to format `remaining`.
      const COUNT_CAP = 200;
      const countLimit = want + COUNT_CAP;
      const chatTotal = chat.length === want ? store.count(params, sessions, upTo, countLimit) : chat.length;
      if (chat.length === want && chatTotal >= countLimit) remainingCapped = true;
      total = chatTotal + written.length;
    }
    // Keep a turn in spoken order. Otherwise a requested feeling adds its hits before pagination.
    // Canonical `.md` pages rank ahead of raw observations on exact ties.
    if (!params.turnId) {
      const way = params.order === 'newest' ? -1 : 1;
      candidates.sort((a, b) => (b.hits + b.feelingHits) - (a.hits + a.feelingHits)
        || b.feelingHits - a.feelingHits
        || (b.lineHits ?? b.hits) - (a.lineHits ?? a.hits)
        || Number(a.item.sourceId.startsWith('obs:')) - Number(b.item.sourceId.startsWith('obs:'))
        || way * (a.timeMs - b.timeMs));
    }
    const page = candidates.slice(offset, offset + params.limit);
    // Membership is asked again on what is about to be returned: a session that left the scope meanwhile is refused, not trimmed.
    for (const { item } of page) if (item.kind === 'conversation' && item.origin?.sessionId && !canSee(item.origin.sessionId)) throw new MemoryError('scopeChanged', '查询期间可读范围变了，请重新查询');
    const remaining = Math.max(0, total - offset - page.length);
    if (store.snapshot().revisions !== revisions) throw new MemoryError('cursorExpired', '查询期间资料已经变化，请重新查询（cursorExpired）');
    let emptyMeta: { emptyReason?: EmptyFindReason; earliest?: string } = {};
    if (!page.length && !params.feeling && !params.linkedTo && !params.turnId && !params.cursor) {
      const chatEarliest = asksForChat(params) ? store.earliest(sessions) : undefined;
      const allDocs = [...all, ...searchableObs];
      const docEarliest = allDocs.reduce<number | undefined>((min, doc) => {
        if (params.kinds?.length && !params.kinds.includes(doc.kind)) return min;
        return min === undefined || doc.timeMs < min ? doc.timeMs : min;
      }, undefined);
      const earliestMs = chatEarliest === undefined ? docEarliest
        : docEarliest === undefined ? chatEarliest
          : Math.min(chatEarliest, docEarliest);
      const earliestDay = earliestMs === undefined ? undefined : formatLocalTime(new Date(earliestMs), timeZone).slice(0, 10);
      if (params.toMs !== undefined && earliestMs !== undefined && params.toMs <= earliestMs) {
        emptyMeta = { emptyReason: 'beforeEarliest', ...(earliestDay ? { earliest: earliestDay } : {}) };
      } else if (params.query) {
        const { query: _q, terms: _t, ...windowParams } = params;
        const anyChat = asksForChat(windowParams) && store.has(windowParams, sessions);
        const anyDoc = !params.role && allDocs.some(doc => accepts(authorCandidate(doc, windowParams), windowParams));
        emptyMeta = anyChat || anyDoc ? { emptyReason: 'noMatch' } : { emptyReason: 'emptyWindow' };
      } else {
        emptyMeta = { emptyReason: 'emptyWindow' };
      }
    }
    return {
      items: page.map(candidate => withRelations(project(candidate, params, all), all)),
      remaining,
      ...(remainingCapped ? { remainingCapped: true as const } : {}),
      ...(remaining ? { nextCursor: cursorOf({ hash, upTo, revisions, files, offset: offset + page.length }) } : {}),
      coverage: status(), search: { method: chatMethod, elapsedMs: Math.round((performance.now() - started) * 10) / 10 },
      ...emptyMeta,
    };
  }

  async function read(input: Record<string, unknown>): Promise<MemoryContent> {
    const { ref, offset, limit } = normalizeRead(input);
    const decoded = decodeRef(ref);
    let found: ReadResult, related: PageRelations | undefined;
    if (decoded.kind === 'c') {
      found = store.read(ref, canSee);
      if (found.origin?.sessionId && !canSee(found.origin.sessionId)) throw new MemoryError('scopeChanged', '读取期间可读范围变了，请重新读取');
    } else if (decoded.sourceId.startsWith('obs:')) {
      const obs = await loadObs();
      const matched = obs.items.find(item => `obs:${item.id}` === decoded.sourceId);
      const doc = matched ? obsDocOf(matched) : undefined;
      if (!doc) throw new MemoryError('notFound', '这条引用对应的观测记录不存在');
      if (doc.ref !== ref) throw new MemoryError('sourceChanged', '这条观测在引用之后被改过，请重新用 memory_find 查找（sourceChanged）');
      found = fileFound(doc);
    } else {
      const all = await docs(), doc = all.find(candidate => candidate.sourceId === decoded.sourceId);
      if (!doc) throw new MemoryError('notFound', '这条引用对应的文件不存在');
      if (doc.ref !== ref) throw new MemoryError('sourceChanged', '这个文件在引用之后被改过，旧版正文没有保留（sourceChanged）');
      found = fileFound(doc);
      if (doc.kind === 'wiki') related = relationsOf(doc, all);
    }
    return contentPage(found, offset, limit, related);
  }
  return {
    find: (input, exceptTurnId) => findPage(input, exceptTurnId, ({ item, content, at }) => ({ ...item, excerpt: excerptOf(content, at) })),
    // The tool's page size belongs to the program, not the caller: an old limit is overwritten, never obeyed or refused.
    findText: (input, exceptTurnId) => findPage({ ...input, limit: TOOL_FIND_LIMIT }, exceptTurnId, toolItem),
    hasConversations: (fromMs, toMs) => store.has({ fromMs, toMs, order: 'newest', limit: 1 }, sessionsInScope()),
    conversationsBetween: (fromMs, toMs) => store.between(fromMs, toMs, sessionsInScope()),
    async catalogs() {
      const all = await docs();
      const { wikiDir, diaryDir } = deps.sources;
      const pages = wikiPages(all);
      const wikiText = wikiDir ? [wikiCatalog(pages, wikiDir, deps.wikiCatalogMaxChars?.()), wikiCurrentPicture(pages, undefined, now().getTime())].filter(Boolean).join('\n\n') || undefined : undefined;
      return {
        wiki: catalogResult('wiki', wikiText),
        diary: catalogResult('diary', diaryDir ? recentDiaryCatalog(all, diaryDir) : undefined),
      };
    },
    read, status, wiki,
  };
}

function fileFound(doc: AuthorDoc): ReadResult {
  return { ref: doc.ref, sourceId: doc.sourceId, kind: doc.kind, version: decodeRef(doc.ref).hash, title: doc.title, time: doc.time, timeBasis: doc.timeBasis, current: true, content: doc.content };
}
/** One stretch of a text she reads, `offset` to `offset + limit` characters, saying where the rest begins. */
function contentPage(found: ReadResult, offset: number, limit: number, related?: PageRelations): MemoryContent {
  const chars = Array.from(found.content);
  const end = Math.min(chars.length, offset + limit);
  return {
    ref: found.ref, sourceId: found.sourceId, kind: found.kind, version: found.version, title: found.title, time: found.time, timeBasis: found.timeBasis, current: found.current,
    content: chars.slice(offset, end).join(''), offset, ...(end < chars.length ? { nextOffset: end } : {}), totalChars: chars.length,
    ...(found.turnId ? { turnId: found.turnId } : {}), ...(found.origin ? { origin: found.origin } : {}), ...(related ? { related } : {}),
  };
}
