import { EXCERPT_CHARS, MemoryError, excerptOf } from './memoryStore.ts';

/**
 * How a query's words meet a text, in one place: a query is split on white space into words, each matched literally and
 * case-sensitively, and the words count together only inside one place: a section of her diary or a wiki page, one chat
 * line. One word is the literal match a query always was.
 */
export const MAX_TERMS = 5;

/** The words of a query, each once. Full-width spaces, tabs and new lines part words too; commas do not, since they sit inside the sentences she copies. */
export function queryTerms(query: string, field = 'query'): string[] {
  const terms = [...new Set(query.split(/\s+/u).filter(Boolean))];
  if (!terms.length) throw new MemoryError('invalidQuery', `${field} 里没有可找的词`);
  if (terms.length > MAX_TERMS) throw new MemoryError('invalidQuery', `${field} 最多 ${MAX_TERMS} 个词，用空格隔开`);
  return terms;
}

/** One place words count together; `offset` is where its text starts in the whole, and a `title` counts in it without being part of the text. */
export interface MatchUnit { text: string; offset: number; title?: string }
/**
 * A diary or wiki page by sections: a line of one to six `#` and a space opens one, the heading in it; what comes before
 * the first heading is a section of its own, and a page without headings is one. A wiki page's name counts in each.
 */
export function sections(text: string, title?: string): MatchUnit[] {
  const units: MatchUnit[] = [];
  let start = 0;
  for (const heading of text.matchAll(/^#{1,6} /gm)) {
    if (heading.index > start) units.push({ text: text.slice(start, heading.index), offset: start });
    start = heading.index;
  }
  units.push({ text: text.slice(start), offset: start });
  return title === undefined ? units : units.map(unit => ({ ...unit, title }));
}

/** How a text answers the words: how many different words its best place has, which it lacks, and where the excerpt centers. */
export interface Match { hits: number; missing: string[]; at: number }
/**
 * The best place is the one with the most words; of those, the first whose words are in its text and not only in its
 * title, else the first. The console preview centers on the earliest matched word in that place.
 */
export function bestMatch(units: readonly MatchUnit[], terms: readonly string[]): Match {
  let best: Match = { hits: 0, missing: [...terms], at: 0 }, inText = false;
  for (const unit of units) {
    const found = terms.filter(term => unit.text.includes(term) || !!unit.title?.includes(term));
    const positions = found.map(term => unit.text.indexOf(term)).filter(at => at >= 0);
    if (!found.length || found.length < best.hits || (found.length === best.hits && (inText || !positions.length))) continue;
    best = { hits: found.length, missing: terms.filter(term => !found.includes(term)), at: unit.offset + (positions.length ? Math.min(...positions) : 0) };
    inText = positions.length > 0;
    if (best.hits === terms.length && inText) break;
  }
  return best;
}

export interface MemoryMatchLine { line: number; text: string }
/** One occurrence per word in the best section, in source order. A large source line has a window around its match. */
export function matchingLines(content: string, unit: MatchUnit, terms: readonly string[]): MemoryMatchLine[] {
  const results: MemoryMatchLine[] = [];
  for (const term of terms) {
    const at = unit.text.indexOf(term);
    if (at < 0) continue;
    const start = unit.text.lastIndexOf('\n', at - 1) + 1, end = unit.text.indexOf('\n', at);
    const line = content.slice(0, unit.offset + start).split('\n').length;
    if (results.some(result => result.line === line && result.text.includes(term))) continue;
    const source = unit.text.slice(start, end < 0 ? undefined : end).replace(/\r$/, '');
    const text = source.length > EXCERPT_CHARS ? excerptOf(source, at - start) : source;
    results.push({ line, text });
  }
  return results.sort((a, b) => a.line - b.line);
}

/** Matching lines across an entire wiki page (with 1-based line numbers); falls back to the first non-empty line on a title-only hit. */
export function wikiMatchingLines(content: string, terms: readonly string[], limit = 10): MemoryMatchLine[] {
  const lines = content.split('\n');
  const results: MemoryMatchLine[] = [];
  for (let i = 0; i < lines.length && results.length < limit; i++) {
    const source = lines[i]!.replace(/\r$/, '');
    let at = -1;
    for (const term of terms) {
      const idx = source.indexOf(term);
      if (idx >= 0 && (at < 0 || idx < at)) at = idx;
    }
    if (at < 0) continue;
    results.push({ line: i + 1, text: source.length > EXCERPT_CHARS ? excerptOf(source, at) : source });
  }
  if (!results.length) {
    for (let i = 0; i < lines.length; i++) {
      const source = lines[i]!.replace(/\r$/, '');
      if (!source.trim()) continue;
      results.push({ line: i + 1, text: source.length > EXCERPT_CHARS ? excerptOf(source, 0) : source });
      break;
    }
  }
  return results;
}
