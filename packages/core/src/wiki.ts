import type { AuthorDoc } from './memoryFiles.ts';
import { capOwn } from './self.ts';

/** Her wiki's folder in her room: one page per subject, named by its title. */
export const WIKI_FOLDER = '认识';
/** Her own catalog of the pages, `<room>/认识/目录.md`, the same name she gives the notes on her operations. */
export const WIKI_INDEX = '目录';
/** Characters of her catalog placed at the start of a session; the rest is in the file. */
export const DEFAULT_WIKI_CATALOG_MAX_CHARS = 3000;
/** Always-loaded summary of `partner` and active `thread` pages' `## 当前状态` sections. */
export const DEFAULT_WIKI_PICTURE_MAX_CHARS = 1200;
/** Oversized page hint in evening Dreaming lint. */
const OVERSIZED_PAGE_CHARS = 6000;
/** Active thread age threshold (days) before evening Dreaming flags it for review or omits it from the opening snapshot. */
const STALE_THREAD_DAYS = 14;
/** Dated `## 当前状态` bullets older than this (days) are omitted from the opening snapshot; pages stay intact. */
const CURRENT_STATE_DAYS = 30;
/** Related pages listed with one page, each way; the counts say how many more. */
const RELATED_SHOWN = 20;
/** Gaps named in the review line, each kind; the counts say how many in all. */
const GAPS_SHOWN = 5;
const DAY_MS = 86_400_000;

export const WIKI_KINDS = ['partner', 'person', 'thread', 'world', 'skill'] as const;
export type WikiKind = typeof WIKI_KINDS[number];
const ACTIVE_THREAD_STATUSES = new Set(['进行中', '等待中', 'active', 'pending', 'open']);
const RELATIVE_TIME_WORD = /昨天|前天|今天|明天|后天|上周|下周|上个月|下个月|前阵子/;
const PLACEHOLDER_BULLET = /^[-*]\s*(?:无|暂无|（[^）]*）|\([^)]*\)|\.{3}|…)\s*$/;
const TRIGGER_STOPWORDS = new Set([
  '目录', '伙伴', '自己', '对方', '用户', '今天', '昨天', '前天', '明天', '后天', '上周', '下周',
  '以前', '之前', '上次', '下次', '刚才', '现在', '这里', '那里', '事情', '问题', '东西', '时候',
  '朋友', '家人', '同事', '同学', '世界', '房间', '笔记', '日记', '认识', '记得', '我们', '他们',
  '你们', '自己', 'the', 'and', 'for', 'with', 'that', 'this', 'from', 'you', 'partner',
]);

export interface WikiMeta {
  title?: string;
  aliases?: string[];
  kind?: WikiKind;
  status?: string;
  updated?: string;
}
export interface ParsedWikiPage { meta: WikiMeta; body: string }

/** What a page is linked to and from, worked out from all of her pages each time, so it is never out of date. */
export interface PageRelations {
  links: string[]; linkedFrom: string[];
  /** Pages it names that she has not written (yet, or under another name since). */
  missing: string[];
  /** Its `引用：` or `[mem:...]` refs that no longer point at the text they cited. */
  staleRefs?: string[];
  more?: { links?: number; linkedFrom?: number; missing?: number };
}

export interface WikiLintReport {
  broken: string[];
  outside: string[];
  hasIndex: boolean;
  staleIn: string[];
  relativeDates: string[];
  oversized: string[];
  staleThreads: string[];
}

export interface WikiTriggerEntry { term: string; title: string; hint?: string }

/** File names are compared the way Windows compares them. */
const key = (title: string) => title.trim().toLowerCase();
const isIndex = (page: Pick<AuthorDoc, 'title'>) => key(page.title) === key(WIKI_INDEX);
const shown = (titles: readonly string[]) => [...titles].sort((a, b) => a.localeCompare(b, 'zh'));
const stripQuotes = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2').trim();

function parseInlineList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!inner) return [];
  return inner.split(/[,，]/).map(stripQuotes).filter(Boolean);
}

/**
 * Parses optional lightweight YAML frontmatter on a wiki page (`title`, `aliases`, `kind`, `status`, `updated`).
 * Never throws: freeform pages and broken frontmatter fall back gracefully to `{ meta: {}, body: content }`.
 */
export function parseWikiPage(content: string): ParsedWikiPage {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return { meta: {}, body: normalized };
  const meta: WikiMeta = {};
  const lines = match[1]!.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const kv = /^([a-zA-Z_]+):[ \t]*(.*)$/.exec(line);
    if (!kv) continue;
    const field = kv[1]!.toLowerCase();
    const raw = kv[2]!.trim();
    if (field === 'title' && raw) meta.title = stripQuotes(raw);
    else if (field === 'status' && raw) meta.status = stripQuotes(raw);
    else if (field === 'updated' && /^\d{4}-\d{2}-\d{2}/.test(stripQuotes(raw))) meta.updated = stripQuotes(raw).slice(0, 10);
    else if (field === 'kind') {
      const candidate = stripQuotes(raw).toLowerCase() as WikiKind;
      if ((WIKI_KINDS as readonly string[]).includes(candidate)) meta.kind = candidate;
    } else if (field === 'aliases') {
      if (raw.startsWith('[')) meta.aliases = parseInlineList(raw);
      else if (raw) meta.aliases = parseInlineList(raw);
      else {
        const list: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+-[ \t]+/.test(lines[i + 1]!)) {
          list.push(stripQuotes(lines[++i]!.replace(/^[ \t]+-[ \t]+/, '')));
        }
        if (list.length) meta.aliases = list.filter(Boolean);
      }
    }
  }
  return { meta, body: normalized.slice(match[0].length) };
}

/** Extracts one `## <name>` section body (excluding heading line); returns undefined when missing. */
export function wikiSection(content: string, sectionName: string): string | undefined {
  const { body } = parseWikiPage(content);
  const target = key(sectionName);
  const lines = body.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const heading = /^##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(lines[i]!);
    if (!heading) continue;
    if (start >= 0) return lines.slice(start, i).join('\n').trim() || undefined;
    const name = key(heading[1]!);
    if (name === target || name.startsWith(target)) start = i + 1;
  }
  if (start >= 0) return lines.slice(start).join('\n').trim() || undefined;
  return undefined;
}

/** Canonical lookup key set for one page: title plus optional YAML aliases. */
function pageKeys(page: Pick<AuthorDoc, 'title' | 'content'>): Set<string> {
  const keys = new Set([key(page.title)]);
  const { meta } = parseWikiPage(page.content);
  if (meta.title) keys.add(key(meta.title));
  for (const alias of meta.aliases ?? []) keys.add(key(alias));
  return keys;
}

export function pageRelations(page: AuthorDoc, pages: readonly AuthorDoc[]): PageRelations {
  const titleKeys = new Set(pages.map(each => key(each.title)));
  const ownKeys = pageKeys(page);
  const lists = {
    links: shown(page.pages),
    linkedFrom: shown(pages.filter(each => each !== page && !isIndex(each) && each.pages.some(target => ownKeys.has(key(target)))).map(each => each.title)),
    missing: shown(page.pages.filter(title => !titleKeys.has(key(title)) && !pages.some(each => pageKeys(each).has(key(title))))),
  };
  const more = Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > RELATED_SHOWN).map(([name, list]) => [name, list.length - RELATED_SHOWN]));
  return {
    links: lists.links.slice(0, RELATED_SHOWN), linkedFrom: lists.linkedFrom.slice(0, RELATED_SHOWN), missing: lists.missing.slice(0, RELATED_SHOWN),
    ...(Object.keys(more).length ? { more } : {}),
  };
}

/** Matches a page by file title first, then by YAML `title` or `aliases` (`[[小林]]`, `小林.md`, `林子`). */
export function pageNamed<T extends Pick<AuthorDoc, 'title'> & Partial<Pick<AuthorDoc, 'content'>>>(pages: readonly T[], title: string): T | undefined {
  const wanted = key(title.trim().replace(/^\[\[|\]\]$/g, '').replace(/\.(md|txt)$/i, ''));
  const exact = pages.find(page => key(page.title) === wanted);
  if (exact) return exact;
  return pages.find(page => {
    if (typeof page.content !== 'string') return false;
    const { meta } = parseWikiPage(page.content);
    return (meta.title && key(meta.title) === wanted) || (meta.aliases ?? []).some(alias => key(alias) === wanted);
  });
}

/** Names to offer when `title` names no page: those that contain it or that it contains (including aliases), else the newest. */
export function nearTitles(pages: readonly AuthorDoc[], title: string, count = 8): string[] {
  const wanted = key(title.replace(/^\[\[|\]\]$/g, ''));
  const near = pages.filter(page => {
    for (const candidate of pageKeys(page)) {
      if (candidate.includes(wanted) || wanted.includes(candidate)) return true;
    }
    return false;
  });
  return (near.length ? near : [...pages].sort((a, b) => b.timeMs - a.timeMs)).slice(0, count).map(page => page.title);
}

/** Wiki page titles that explicitly cite `ref` (via `引用：` or `[mem:...]`), capped for compact tool output. */
export function wikiBackrefs(ref: string, pages: readonly AuthorDoc[], limit = 3): string[] {
  return shown(pages.filter(page => !isIndex(page) && page.links.includes(ref)).map(page => page.title)).slice(0, limit);
}

function isUsefulTriggerTerm(raw: string): boolean {
  const term = raw.trim();
  if (!term || /[\r\n\0]/.test(term)) return false;
  const lowered = term.normalize('NFKC').toLowerCase();
  if (TRIGGER_STOPWORDS.has(lowered)) return false;
  if (/^[\p{P}\p{S}\s\d]+$/u.test(term)) return false;
  const hasCjk = /\p{Script=Han}/u.test(term);
  const len = Array.from(term).length;
  return hasCjk ? len >= 2 && len <= 24 : len >= 3 && len <= 32;
}

/**
 * Extracts concrete entity/topic trigger terms from wiki page titles and YAML aliases
 * so `autoRecall` can offer 1-line Wiki pointers before scanning raw chat history.
 */
export function wikiTriggerEntries(pages: readonly AuthorDoc[]): WikiTriggerEntry[] {
  const indexContent = pages.find(isIndex)?.content ?? '';
  const hints = new Map<string, string>();
  for (const line of indexContent.split(/\r?\n/)) {
    const match = /\[\[([^[\]]+)\]\][：:｜|\s]*(.*)$/.exec(line);
    if (!match) continue;
    const rawHint = match[2]!.trim().slice(0, 48);
    if (rawHint) hints.set(key(match[1]!), rawHint);
  }
  const seen = new Set<string>();
  const entries: WikiTriggerEntry[] = [];
  for (const page of pages) {
    if (isIndex(page)) continue;
    const { meta } = parseWikiPage(page.content);
    const hint = hints.get(key(page.title));
    for (const raw of [page.title, ...(meta.aliases ?? [])]) {
      const term = raw.trim();
      if (!isUsefulTriggerTerm(term)) continue;
      const dedupeKey = `${term.normalize('NFKC').toLowerCase()}\0${key(page.title)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      entries.push({ term, title: page.title, ...(hint ? { hint } : {}) });
    }
  }
  return entries;
}

function cleanBullets(section: string | undefined): string[] {
  if (!section) return [];
  return section
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim() && !PLACEHOLDER_BULLET.test(line.trim()));
}

function latestDateMs(text: string): number | undefined {
  let latest: number | undefined;
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (Number.isFinite(ms) && (latest === undefined || ms > latest)) latest = ms;
  }
  return latest;
}

/** Keeps undated bullets and dated bullets within `maxDays`, sorting dated entries newest first. */
function filterRecentBullets(lines: readonly string[], nowMs: number, maxDays: number): string[] {
  const cutoff = nowMs - maxDays * DAY_MS;
  const dated: { line: string; ms: number; index: number }[] = [];
  const undated: string[] = [];
  lines.forEach((line, index) => {
    const ms = latestDateMs(line);
    if (ms === undefined) { undated.push(line); return; }
    if (ms >= cutoff) dated.push({ line, ms, index });
  });
  dated.sort((a, b) => b.ms - a.ms || a.index - b.index);
  return [...dated.map(item => item.line), ...undated];
}

/**
 * Extracts a short, non-realtime snapshot from `kind: partner` and recent active `kind: thread` pages.
 * `## 偏好与约定` is long-lived; `## 当前状态` drops bullets older than 30 days and threads stale past 14 days
 * without deleting or modifying any underlying page.
 */
export function wikiCurrentPicture(pages: readonly AuthorDoc[], maxChars = DEFAULT_WIKI_PICTURE_MAX_CHARS, nowMs = Date.now()): string | undefined {
  const structured = pages.filter(page => !isIndex(page)).map(page => ({ page, parsed: parseWikiPage(page.content) }));
  const partners = structured.filter(({ parsed }) => parsed.meta.kind === 'partner');
  const threadCutoff = nowMs - STALE_THREAD_DAYS * DAY_MS;
  const activeThreads = structured
    .filter(({ page, parsed }) => {
      if (parsed.meta.kind !== 'thread') return false;
      if (parsed.meta.status && !ACTIVE_THREAD_STATUSES.has(parsed.meta.status.toLowerCase())) return false;
      const updatedMs = parsed.meta.updated ? latestDateMs(parsed.meta.updated) : undefined;
      const stateMs = latestDateMs(wikiSection(page.content, '当前状态') ?? '');
      const refMs = updatedMs ?? stateMs ?? page.timeMs;
      return refMs >= threadCutoff;
    })
    .sort((a, b) => (b.parsed.meta.updated ?? '').localeCompare(a.parsed.meta.updated ?? '') || b.page.timeMs - a.page.timeMs);

  const partnerBlocks: string[] = [];
  for (const { page, parsed } of partners) {
    const state = filterRecentBullets(cleanBullets(wikiSection(page.content, '当前状态')), nowMs, CURRENT_STATE_DAYS);
    const prefs = cleanBullets(wikiSection(page.content, '偏好与约定'));
    const lines = [...state, ...prefs];
    if (lines.length) partnerBlocks.push(`### [[${parsed.meta.title || page.title}]]（伙伴）\n${lines.join('\n')}`);
  }
  const threadBlocks: string[] = [];
  for (const { page, parsed } of activeThreads) {
    const state = filterRecentBullets(cleanBullets(wikiSection(page.content, '当前状态')), nowMs, STALE_THREAD_DAYS);
    if (state.length) threadBlocks.push(`### [[${parsed.meta.title || page.title}]]（${parsed.meta.status ?? '进行中'}）\n${state.join('\n')}`);
  }
  if (!partnerBlocks.length && !threadBlocks.length) return undefined;

  const header = '【上次整理的近况和进行中的事】从认识页摘出，非实时（看细节、演变或待核对用 wiki_open）：';
  const bodyBudget = Math.max(0, maxChars - Array.from(header).length - 1);
  // Reserve a protected share for `partner` pages while always honoring `bodyBudget` even when there are no threads.
  const partnerRaw = partnerBlocks.join('\n\n');
  const threadRaw = threadBlocks.join('\n\n');
  const partnerLen = Array.from(partnerRaw).length;
  const threadLen = Array.from(threadRaw).length;
  const partnerFloor = threadLen ? Math.min(bodyBudget, Math.max(600, Math.floor(bodyBudget * 0.6))) : bodyBudget;
  const threadNeed = threadLen ? Math.min(threadLen, Math.max(0, bodyBudget - partnerFloor)) : 0;
  const partnerCap = Math.min(partnerLen, Math.max(partnerFloor, bodyBudget - (threadNeed ? threadNeed + 2 : 0)));
  const partnerOut = partnerRaw ? capOwn(partnerRaw, partnerCap) : { text: '', rest: 0 };
  const threadBudget = Math.max(0, bodyBudget - Array.from(partnerOut.text).length - (partnerOut.text && threadRaw ? 2 : 0));
  const threadOut = threadRaw && threadBudget > 0 ? capOwn(threadRaw, threadBudget) : { text: '', rest: threadLen };

  const body = [partnerOut.text, threadOut.text].filter(Boolean).join('\n\n');
  const rest = partnerOut.rest + threadOut.rest;
  return `${header}\n${body}${rest ? `\n（后面还有 ${rest} 字，用 wiki_open 展开查看。）` : ''}`;
}

const HEAD = (dir: string) => `【我写过的认识】页面在 ${dir}，一个主题一个文件，页和页用 [[标题]] 互相链接。想看哪一页，用 wiki_open 写页名打开；想查哪一页提到过某件事，用 memory_find（kinds 写 wiki）。`;
/**
 * What she sees of her wiki when a session starts: her own `目录.md`, cut like her 「我」; before she has written one,
 * the page names, newest first, as many as fit. Nothing of a page's body. Undefined when she has no page.
 */
export function wikiCatalog(pages: readonly AuthorDoc[], dir: string, maxChars = DEFAULT_WIKI_CATALOG_MAX_CHARS): string | undefined {
  const index = pages.find(isIndex)?.content.trim();
  if (index) {
    const { text, rest } = capOwn(index, maxChars);
    return `${HEAD(dir)}下面是我自己整理的目录：\n<目录.md>\n${text}\n</目录.md>${rest ? `\n（目录后面还有 ${rest} 字没读进来，要看全就读 目录.md。）` : ''}`;
  }
  const others = pages.filter(page => !isIndex(page)).sort((a, b) => b.timeMs - a.timeMs);
  if (!others.length) return undefined;
  const lines: string[] = [];
  let used = 0;
  for (const page of others) {
    const line = `- [[${page.title}]]`;
    const size = Array.from(line).length + (lines.length ? 1 : 0);
    if (used + size > maxChars) break;
    lines.push(line); used += size;
  }
  const cut = lines.length < others.length ? `\n（只列出最近改过的 ${lines.length} 页，共 ${others.length} 页，其余用 memory_find 翻。）` : '';
  return `${HEAD(dir)}还没有整理目录（每晚回顾时可以写 目录.md），这些是我写过的页，最近改过的在前：\n${lines.join('\n')}${cut}`;
}

const listed = (items: readonly string[]) => `${items.slice(0, GAPS_SHOWN).join('、')}${items.length > GAPS_SHOWN ? ` 等 ${items.length} 个` : ''}`;

/** Structured mechanical lint over the wiki (zero LLM cost). */
export function wikiLint(pages: readonly AuthorDoc[], stale: (page: AuthorDoc) => readonly string[] = () => [], nowMs = Date.now()): WikiLintReport {
  const lookupKeys = new Set<string>();
  for (const page of pages) for (const each of pageKeys(page)) lookupKeys.add(each);
  const broken = pages.flatMap(page => page.pages.filter(target => !lookupKeys.has(key(target))).map(target => `${page.title} → ${target}`));
  // A page named anywhere in her catalog is in it, written as [[标题]] or not.
  const index = pages.find(isIndex), catalogText = index?.content.toLowerCase() ?? '';
  const outside = pages.filter(page => !isIndex(page) && !catalogText.includes(key(page.title))).map(page => page.title);
  const staleIn = pages.filter(page => stale(page).length).map(page => page.title);
  const relativeDates: string[] = [];
  const oversized: string[] = [];
  const staleThreads: string[] = [];
  for (const page of pages) {
    if (isIndex(page)) continue;
    const { meta } = parseWikiPage(page.content);
    if (Array.from(page.content).length > OVERSIZED_PAGE_CHARS) oversized.push(page.title);
    for (const sectionName of ['当前状态', '演变记录']) {
      const section = wikiSection(page.content, sectionName);
      if (section && cleanBullets(section).some(line => RELATIVE_TIME_WORD.test(line))) {
        relativeDates.push(page.title);
        break;
      }
    }
    if (meta.kind === 'thread' && (!meta.status || ACTIVE_THREAD_STATUSES.has(meta.status.toLowerCase()))) {
      const updatedMs = meta.updated ? Date.parse(`${meta.updated}T00:00:00Z`) : page.timeMs;
      if (Number.isFinite(updatedMs) && nowMs - updatedMs >= STALE_THREAD_DAYS * DAY_MS) staleThreads.push(page.title);
    }
  }
  return { broken, outside, hasIndex: Boolean(index), staleIn, relativeDates, oversized, staleThreads };
}

/**
 * The facts her evening review is given about her wiki, for her to mend while she tidies it: links to pages that do
 * not exist, pages her catalog leaves out, refs that went stale. Undefined when there is nothing to say.
 */
export function wikiGaps(pages: readonly AuthorDoc[], stale: (page: AuthorDoc) => readonly string[] = () => []): string | undefined {
  const { broken, outside, hasIndex, staleIn } = wikiLint(pages, stale);
  const parts = [
    ...broken.length ? [`${broken.length} 处 [[链接]] 指向还没有的页：${listed(broken)}（可以改指已有页、去掉无用链接，值得单独记的再建页）`] : [],
    ...outside.length ? [hasIndex ? `${outside.length} 页还不在目录.md 里：${listed(outside)}` : `有 ${outside.length} 页，还没有目录.md`] : [],
    ...staleIn.length ? [`${staleIn.length} 页里有「引用：」指向的原文已经改过：${listed(staleIn)}`] : [],
  ];
  return parts.length ? `认识页的情况：${parts.join('；')}。整理认识时顺手处理。` : undefined;
}

/** Extended Dreaming lint message including relative dates, oversized pages, and stale active threads. */
export function formatWikiLint(pages: readonly AuthorDoc[], stale: (page: AuthorDoc) => readonly string[] = () => [], nowMs = Date.now()): string | undefined {
  const report = wikiLint(pages, stale, nowMs);
  const parts = [
    ...report.broken.length ? [`${report.broken.length} 处 [[链接]] 指向还没有的页：${listed(report.broken)}`] : [],
    ...report.outside.length ? [report.hasIndex ? `${report.outside.length} 页还不在目录.md 里：${listed(report.outside)}` : `有 ${report.outside.length} 页，还没有目录.md`] : [],
    ...report.staleIn.length ? [`${report.staleIn.length} 页里的引用对不上现在的原文：${listed(report.staleIn)}`] : [],
    ...report.relativeDates.length ? [`${report.relativeDates.length} 页的状态/演变里含相对日期（请改成 YYYY-MM-DD）：${listed(report.relativeDates)}`] : [],
    ...report.oversized.length ? [`${report.oversized.length} 页偏长（超过 ${OVERSIZED_PAGE_CHARS} 字，建议拆分或精简）：${listed(report.oversized)}`] : [],
    ...report.staleThreads.length ? [`${report.staleThreads.length} 个进行中事项超过 ${STALE_THREAD_DAYS} 天未更新（核对是否已办结或暂停）：${listed(report.staleThreads)}`] : [],
  ];
  return parts.length ? `认识页的情况：${parts.join('；')}。整理认识时顺手处理。` : undefined;
}
