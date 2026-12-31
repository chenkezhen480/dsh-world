/**
 * Pure tokenizer and FTS5/BM25 query builder for the rebuildable `recordsFts` derived index.
 *
 * Strategy:
 * - Non-CJK word runs (`[\p{L}\p{N}]+`) pass through intact so SQLite's `porter unicode61 remove_diacritics 2`
 *   handles case folding, diacritic stripping, and English Porter stemming (`running` -> `run`, `visited` -> `visit`).
 * - CJK runs of length >= 2 emit overlapping character bigrams so 2-char words (`杭州`, `小芸`) match directly
 *   and 3+ char words (`天文馆`) match as strict adjacent phrases (`"天文 文馆"`).
 * - Single-char CJK query terms return `undefined` so callers fall back cleanly to exact literal scan with zero
 *   false negatives and without bloating the index with CJK unigrams.
 */
export const FTS_VERSION = 1;

const CJK_CLASS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const RUN_PATTERN = new RegExp(`([${CJK_CLASS}]+)|((?:(?![${CJK_CLASS}])[\\p{L}\\p{N}])+)`, 'gu');
const CJK_RUN_START = new RegExp(`^[${CJK_CLASS}]`, 'u');
const LITERAL_ONLY_CHARS = /['"\\*%+#:$]/;

function cjkBigrams(run: string): string[] {
  const chars = Array.from(run);
  if (chars.length < 2) return [];
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i]! + chars[i + 1]!);
  return out;
}

/** Space-separated token stream stored in `recordsFts.text`. */
export function tokenizeForFts(text: string): string {
  const tokens: string[] = [];
  for (const match of text.matchAll(RUN_PATTERN)) {
    const piece = match[0]!;
    if (CJK_RUN_START.test(piece)) tokens.push(...cjkBigrams(piece));
    else tokens.push(piece);
  }
  return tokens.join(' ');
}

function escapeFtsPhrase(tokens: readonly string[]): string {
  return `"${tokens.join(' ').replace(/"/g, '""')}"`;
}

/**
 * Converts one query term into an FTS5 match expression, or `undefined` when exact literal scan
 * should be used instead (punctuation-only terms or terms containing a 1-character CJK run).
 */
export function ftsTermQuery(term: string): string | undefined {
  if (LITERAL_ONLY_CHARS.test(term)) return undefined;
  const tokens: string[] = [];
  for (const match of term.matchAll(RUN_PATTERN)) {
    const piece = match[0]!;
    if (CJK_RUN_START.test(piece)) {
      const bigrams = cjkBigrams(piece);
      if (!bigrams.length) return undefined;
      tokens.push(...bigrams);
    } else {
      tokens.push(piece);
    }
  }
  return tokens.length ? escapeFtsPhrase(tokens) : undefined;
}

export interface FtsMatchExpression {
  or: string;
  and: string;
  terms: string[];
}

/** Builds safe FTS5 expressions for all query terms, or `undefined` if any term requires literal fallback. */
export function ftsMatchExpression(terms: readonly string[]): FtsMatchExpression | undefined {
  if (!terms.length) return undefined;
  const queries: string[] = [];
  for (const term of terms) {
    const q = ftsTermQuery(term);
    if (!q) return undefined;
    queries.push(q);
  }
  return {
    or: queries.length === 1 ? queries[0]! : queries.join(' OR '),
    and: queries.length === 1 ? queries[0]! : queries.join(' AND '),
    terms: queries,
  };
}
