import { createAuthorFiles } from "./memoryFiles.js";
import { MAX_QUERY_CHARS, MEMORY_KINDS, MemoryError, chatRef, decodeRef, excerptOf, sha, } from "./memoryStore.js";
import { errorText } from "./faults.js";
import { bestMatch, queryTerms, sections } from "./memoryMatch.js";
import { bm25, rankWeights } from './bm25.js';
import { nearTitles, pageNamed, pageRelations, wikiCatalog, wikiGaps } from "./wiki.js";
export { MEMORY_KINDS, MemoryError } from "./memoryStore.js";
export { readStable } from "./memoryFiles.js";
export const DEFAULT_FIND_LIMIT = 20, MAX_FIND_LIMIT = 100, DEFAULT_READ_LIMIT = 4000, MAX_READ_LIMIT = 16000;
export const TOOL_FIND_LIMIT = 8;
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
function text(input, key, max) {
    const value = input[key];
    if (value === undefined || value === null || value === '')
        return undefined;
    if (typeof value !== 'string' || value.length > max)
        throw new MemoryError('invalidQuery', `${key} 必须是不超过 ${max} 个字符的字符串`);
    return value;
}
function time(input, key, timeZone) {
    const value = text(input, key, 40);
    if (value === undefined)
        return undefined;
    const ms = iso.test(value) ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms))
        throw new MemoryError('invalidQuery', `${key} 需要带时区的 ISO 时间（如 2026-10-30T00:00:00+08:00）；日期请按 ${timeZone} 换算成当天零点`);
    return ms;
}
function whole(input, key, fallback, min, max) {
    const value = input[key];
    if (value === undefined || value === null)
        return fallback;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
        throw new MemoryError('invalidQuery', `${key} 必须是 ${min} 到 ${max} 的整数`);
    return value;
}
/** desc and asc are the words she reaches for out of habit; refused, they cost her a step for nothing. */
const ORDERS = new Map([[undefined, 'newest'], [null, 'newest'], ['newest', 'newest'], ['oldest', 'oldest'], ['desc', 'newest'], ['asc', 'oldest']]);
/** Newest or oldest first, from what a lookup was given. */
export function findOrder(value) {
    const order = ORDERS.get(value);
    if (!order)
        throw new MemoryError('invalidQuery', 'order 只能是 newest 或 oldest');
    return order;
}
/** The one place a query is checked, for the tools and the console alike. */
export function normalizeFind(input, timeZone, maxLimit = MAX_FIND_LIMIT) {
    const query = text(input, 'query', MAX_QUERY_CHARS * 4);
    if (query !== undefined && (Array.from(query).length > MAX_QUERY_CHARS || query.includes('\0')))
        throw new MemoryError('invalidQuery', `query 不能超过 ${MAX_QUERY_CHARS} 个字符，也不能含空字符`);
    const kindsInput = input.kinds;
    if (kindsInput !== undefined && kindsInput !== null && (!Array.isArray(kindsInput) || kindsInput.some(kind => !MEMORY_KINDS.includes(kind))))
        throw new MemoryError('invalidQuery', `kinds 只能是 ${MEMORY_KINDS.join('、')}`);
    const order = findOrder(input.order);
    const fromMs = time(input, 'from', timeZone), toMs = time(input, 'to', timeZone);
    if (fromMs !== undefined && toMs !== undefined && fromMs >= toMs)
        throw new MemoryError('invalidQuery', 'from 必须早于 to（区间左闭右开）');
    const kinds = kindsInput?.length ? [...new Set(kindsInput)] : undefined;
    const sourceId = text(input, 'sourceId', 300), turnId = text(input, 'turnId', 300), linkedTo = text(input, 'linkedTo', 2000), cursor = text(input, 'cursor', 4000);
    return {
        order, limit: whole(input, 'limit', Math.min(DEFAULT_FIND_LIMIT, maxLimit), 1, maxLimit),
        ...(query === undefined ? {} : { query, terms: queryTerms(query) }), ...(kinds ? { kinds } : {}), ...(fromMs === undefined ? {} : { fromMs }), ...(toMs === undefined ? {} : { toMs }),
        ...(sourceId ? { sourceId } : {}), ...(turnId ? { turnId } : {}), ...(linkedTo ? { linkedTo } : {}), ...(cursor ? { cursor } : {}),
    };
}
export function normalizeRead(input) {
    const ref = text(input, 'ref', 2000);
    if (!ref)
        throw new MemoryError('invalidQuery', 'ref 必须是 memory_find 给出的引用');
    return { ref, offset: whole(input, 'offset', 0, 0, Number.MAX_SAFE_INTEGER), limit: whole(input, 'limit', DEFAULT_READ_LIMIT, 1, MAX_READ_LIMIT) };
}
export function normalizeOpen(input) {
    const title = text(input, 'title', 200);
    if (!title?.trim())
        throw new MemoryError('invalidQuery', 'title 写认识页的页名，就是目录里 [[ ]] 中间的字');
    return { title, offset: whole(input, 'offset', 0, 0, Number.MAX_SAFE_INTEGER), limit: whole(input, 'limit', DEFAULT_READ_LIMIT, 1, MAX_READ_LIMIT) };
}
const chatKind = (params) => !params.kinds || params.kinds.includes('conversation');
const asksForChat = (params) => chatKind(params) && (!params.sourceId || params.sourceId.startsWith('chat:'));
/** The filters every candidate passes the same way, whichever source it came from. */
function accepts(candidate, params) {
    const { item } = candidate;
    return (!params.kinds || params.kinds.includes(item.kind)) && (!params.sourceId || item.sourceId === params.sourceId)
        && (!params.exceptTurnId || item.turnId !== params.exceptTurnId)
        && (params.fromMs === undefined || candidate.timeMs >= params.fromMs) && (params.toMs === undefined || candidate.timeMs < params.toMs)
        && (!params.terms || candidate.hits > 0);
}
/** Only a query of several words says what a result lacks, so a partial match is never taken for a whole one. */
const missingOf = (match, terms) => terms && terms.length > 1 && match?.missing.length ? { missing: match.missing } : {};
const fileSections = doc => sections(doc.content, doc.kind === 'wiki' ? doc.title : undefined);
function scoreMatch(units, terms, rank) {
    if (!rank) return bestMatch(units, terms);
    let bestUnit, score = 0;
    for (const unit of units) {
        const nextScore = bm25(unit, terms, rank);
        if (nextScore > score) { bestUnit = unit; score = nextScore; }
    }
    return { ...bestMatch(bestUnit ? [bestUnit] : [], terms), score };
}
/** Her files count words by section; a wiki page is also found by its title, its file name, which the page itself need not repeat. */
function authorCandidate(doc, terms, rank) {
    const match = terms && scoreMatch(fileSections(doc), terms, rank);
    const item = { ref: doc.ref, sourceId: doc.sourceId, kind: doc.kind, title: doc.title, time: doc.time, timeBasis: doc.timeBasis, current: true, ...missingOf(match, terms) };
    return { item, content: doc.content, ...(match ? { at: match.at } : {}), hits: match?.hits ?? 0, score: match?.score ?? match?.hits ?? 0, timeMs: doc.timeMs };
}
/** A chat line is one place. */
function chatCandidate(store, record, terms, rank) {
    const match = terms && scoreMatch([{ text: record.content, offset: 0 }], terms, rank);
    const item = { ...store.item(record), ...missingOf(match, terms) };
    return { item, content: record.content, ...(match ? { at: match.at } : {}), hits: match?.hits ?? 0, score: match?.score ?? match?.hits ?? 0, timeMs: Date.parse(record.occurredAt) };
}
/**
 * The one entry to long-term memory: tools and console call the same `find` and `read`. Nothing is indexed: chat is
 * scanned in the archive and her files are read when asked, so there is no queue to wait for and no index to rebuild.
 */
export function createMemory(deps) {
    const { store, timeZone } = deps;
    const authors = createAuthorFiles(deps.sources, timeZone);
    const now = deps.now ?? (() => new Date());
    let checkedAt = now().toISOString();
    const scopeFailures = new Map();
    const canSee = (sessionId) => {
        try {
            const yes = deps.visible(sessionId);
            scopeFailures.delete('scope');
            return yes;
        }
        catch (error) {
            scopeFailures.set('scope', `暂时说不清哪些会话在范围内：${errorText(error)}`);
            return false;
        }
    };
    const sessionsInScope = () => store.sessionIds().filter(canSee);
    const docs = async () => { const all = await authors.docs(); checkedAt = now().toISOString(); return all; };
    function status() {
        const failures = [...authors.failures(), ...[...scopeFailures].map(([sourceId, message]) => ({ sourceId, message }))];
        return { state: failures.length ? 'partial' : 'ready', failures, checkedAt };
    }
    function readCursor(cursor, hash, files) {
        let parsed;
        try {
            parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        }
        catch {
            throw new MemoryError('invalidCursor', '翻页游标无效');
        }
        if (typeof parsed.hash !== 'string' || !Number.isSafeInteger(parsed.upTo) || !Number.isSafeInteger(parsed.revisions) || typeof parsed.files !== 'string' || !Number.isSafeInteger(parsed.offset) || parsed.offset < 0)
            throw new MemoryError('invalidCursor', '翻页游标无效');
        if (parsed.hash !== hash || parsed.revisions !== store.snapshot().revisions || parsed.files !== files)
            throw new MemoryError('cursorExpired', '查询条件、访问范围或资料已经变化，请重新查询（cursorExpired）');
        return parsed;
    }
    const cursorOf = (state) => Buffer.from(JSON.stringify(state)).toString('base64url');
    /**
     * What a ref points at now: her file as it is, or a chat line she may see; `unseen` for a line out of her sight,
     * which is not hers to judge; nothing when it no longer finds the text it cited.
     */
    function resolve(ref, all) {
        let decoded;
        try {
            decoded = decodeRef(ref);
        }
        catch {
            return undefined;
        }
        if (decoded.kind === 'a') {
            const file = all.find(doc => doc.ref === ref);
            return file ? { file } : undefined;
        }
        const record = store.byRecordId(decoded.recordId);
        if (!record)
            return undefined;
        if (!canSee(record.sourceSessionId))
            return 'unseen';
        return chatRef(record.recordId, record.content) === ref ? { record } : undefined;
    }
    /** What a link-following query looks at: the files that cite the ref and what the ref's own file cites, never a line she may not see. */
    function linked(ref, all, terms) {
        const found = new Map();
        for (const doc of all)
            if (doc.links.includes(ref))
                found.set(doc.ref, authorCandidate(doc, terms));
        for (const target of all.find(doc => doc.ref === ref)?.links ?? []) {
            const now = resolve(target, all);
            if (typeof now !== 'object')
                continue;
            if ('file' in now)
                found.set(now.file.ref, authorCandidate(now.file, terms));
            else
                found.set(target, chatCandidate(store, now.record, terms));
        }
        return [...found.values()];
    }
    const wikiPages = (all) => all.filter(doc => doc.kind === 'wiki');
    /** Her `引用：` refs that no longer find the text they cited. */
    const staleRefs = (doc, all) => doc.links.filter(ref => resolve(ref, all) === undefined);
    function relationsOf(doc, all) {
        const stale = staleRefs(doc, all);
        return { ...pageRelations(doc, wikiPages(all)), ...(stale.length ? { staleRefs: stale.slice(0, 5) } : {}) };
    }
    /** A wiki page comes back with its relations; any other item as it is. */
    function withRelations(item, all) {
        const doc = item.kind === 'wiki' ? all.find(each => each.sourceId === item.sourceId) : undefined;
        return doc ? { ...item, related: relationsOf(doc, all) } : item;
    }
    const wikiFailure = () => authors.failures().filter(({ sourceId }) => sourceId === 'dir:wiki' || sourceId.startsWith('wiki:')).map(({ message }) => message).join('；') || undefined;
    const wiki = {
        ...(deps.sources.wikiDir ? { dir: deps.sources.wikiDir } : {}),
        async catalog() {
            if (!deps.sources.wikiDir)
                return {};
            const text = wikiCatalog(wikiPages(await docs()), deps.sources.wikiDir), failure = wikiFailure();
            return { ...(text ? { text } : {}), ...(failure ? { failure } : {}) };
        },
        async gaps() {
            if (!deps.sources.wikiDir)
                return undefined;
            const all = await docs();
            return wikiGaps(wikiPages(all), page => staleRefs(page, all));
        },
        async open(input) {
            const { title, offset, limit } = normalizeOpen(input);
            if (!deps.sources.wikiDir)
                throw new MemoryError('notFound', '这个世界没有认识页');
            const all = await docs(), pages = wikiPages(all), page = pageNamed(pages, title);
            if (!page) {
                const near = nearTitles(pages, title);
                throw new MemoryError('notFound', near.length ? `没有叫「${title}」的认识页；有的页：${near.join('、')}` : '还没有写过认识页');
            }
            return contentPage(fileFound(page), offset, limit, relationsOf(page, all));
        },
    };
    async function findPage(input, exceptTurnId, project, maxLimit = MAX_FIND_LIMIT) {
        const started = performance.now();
        const params = { ...normalizeFind(input, timeZone, maxLimit), ...(exceptTurnId ? { exceptTurnId } : {}) };
        const all = await docs();
        const sessions = sessionsInScope();
        if (params.linkedTo) {
            const session = store.refSession(params.linkedTo);
            if (session !== undefined && !canSee(session))
                throw new MemoryError('outOfScope', 'linkedTo 指向的聊天不在当前可读范围内');
        }
        const hash = sha(JSON.stringify([params.query ?? null, params.kinds ?? null, params.fromMs ?? null, params.toMs ?? null, params.sourceId ?? null, params.turnId ?? null, params.linkedTo ?? null, params.order, params.exceptTurnId ?? null, [...sessions].sort()]));
        const files = sha(all.map(doc => doc.sourceId + doc.ref).sort().join('\n'));
        const resumed = params.cursor ? readCursor(params.cursor, hash, files) : undefined;
        const upTo = resumed?.upTo ?? store.snapshot().head, offset = resumed?.offset ?? 0;
        const want = offset + params.limit + 1;
        let candidates;
        let total;
        if (params.linkedTo) {
            candidates = linked(params.linkedTo, all, params.terms).filter(candidate => accepts(candidate, params));
            total = candidates.length;
        }
        else {
            const includeChat = asksForChat(params);
            const eligible = { ...params, terms: undefined };
            const writtenDocs = params.turnId ? [] : all.filter(doc => accepts(authorCandidate(doc), eligible));
            const rank = params.terms && !params.turnId ? rankWeights(params.terms,
                includeChat ? store.corpus(params, sessions, upTo) : undefined, writtenDocs.flatMap(fileSections)) : undefined;
            const chat = includeChat ? store.find(params, sessions, upTo, want, rank).map(record => chatCandidate(store, record, params.terms, rank)) : [];
            const written = writtenDocs.map(doc => authorCandidate(doc, params.terms, rank)).filter(candidate => candidate.hits || !params.terms);
            candidates = [...chat, ...written];
            // A full SQL batch may have left more chat lines on disk. Count those under the same filters and snapshot.
            total = (chat.length === want ? store.count(params, sessions, upTo) : chat.length) + written.length;
        }
        // A turn is read in speaking order; ranked queries go by score, then by time.
        if (!params.turnId) {
            const way = params.order === 'newest' ? -1 : 1;
            candidates.sort((a, b) => b.score - a.score || way * (a.timeMs - b.timeMs));
        }
        const page = candidates.slice(offset, offset + params.limit);
        // Membership is asked again on what is about to be returned: a session that left the scope meanwhile is refused, not trimmed.
        for (const { item } of page)
            if (item.kind === 'conversation' && item.origin?.sessionId && !canSee(item.origin.sessionId))
                throw new MemoryError('scopeChanged', '查询期间可读范围变了，请重新查询');
        const remaining = Math.max(0, total - offset - page.length);
        return {
            items: page.map(candidate => withRelations(project(candidate), all)),
            remaining,
            ...(remaining ? { nextCursor: cursorOf({ hash, upTo, revisions: store.snapshot().revisions, files, offset: offset + page.length }) } : {}),
            coverage: status(), search: { method: params.query ? 'scan' : 'browse', elapsedMs: Math.round((performance.now() - started) * 10) / 10 },
        };
    }
    async function read(input) {
        const { ref, offset, limit } = normalizeRead(input);
        const decoded = decodeRef(ref);
        let found, related;
        if (decoded.kind === 'c') {
            found = store.read(ref, canSee);
            if (found.origin?.sessionId && !canSee(found.origin.sessionId))
                throw new MemoryError('scopeChanged', '读取期间可读范围变了，请重新读取');
        }
        else {
            const all = await docs(), doc = all.find(candidate => candidate.sourceId === decoded.sourceId);
            if (!doc)
                throw new MemoryError('notFound', '这条引用对应的文件不存在');
            if (doc.ref !== ref)
                throw new MemoryError('sourceChanged', '这个文件在引用之后被改过，旧版正文没有保留（sourceChanged）');
            found = fileFound(doc);
            if (doc.kind === 'wiki')
                related = relationsOf(doc, all);
        }
        return contentPage(found, offset, limit, related);
    }
    return {
        find: (input, exceptTurnId) => findPage(input, exceptTurnId, ({ item, content, at }) => ({ ...item, excerpt: excerptOf(content, at) })),
        findText: (input, exceptTurnId) => findPage(input, exceptTurnId, ({ item, content }) => ({ ...item, content }), TOOL_FIND_LIMIT),
        read, status, wiki,
    };
}
function fileFound(doc) {
    return { ref: doc.ref, sourceId: doc.sourceId, kind: doc.kind, version: decodeRef(doc.ref).hash, title: doc.title, time: doc.time, timeBasis: doc.timeBasis, current: true, content: doc.content };
}
/** One stretch of a text she reads, `offset` to `offset + limit` characters, saying where the rest begins. */
function contentPage(found, offset, limit, related) {
    const chars = Array.from(found.content);
    const end = Math.min(chars.length, offset + limit);
    return {
        ref: found.ref, sourceId: found.sourceId, kind: found.kind, version: found.version, title: found.title, time: found.time, timeBasis: found.timeBasis, current: found.current,
        content: chars.slice(offset, end).join(''), offset, ...(end < chars.length ? { nextOffset: end } : {}), totalChars: chars.length,
        ...(found.turnId ? { turnId: found.turnId } : {}), ...(found.origin ? { origin: found.origin } : {}), ...(related ? { related } : {}),
    };
}
