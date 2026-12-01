const k1 = 1.2, b = 0.75;
const length = text => Array.from(text).length;
const unitLength = ({ text, title = '' }) => length(text) + length(title);

export function rankWeights(terms, chat, sections) {
    let docs = chat?.docs ?? 0;
    let chars = chat?.chars ?? 0;
    const frequency = chat ? [...chat.frequency] : terms.map(() => 0);
    for (const unit of sections) {
        docs += 1;
        chars += unitLength(unit);
        for (const [i, term] of terms.entries()) {
            if (unit.text.includes(term) || unit.title?.includes(term)) frequency[i] += 1;
        }
    }
    const avgLength = chars > 0 ? chars / docs : 1;
    const weights = frequency.map(df => Math.log1p((docs - df + 0.5) / (df + 0.5)));
    return { avgLength, weights };
}

function termFrequency(text, term) {
    let count = 0;
    for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) count += 1;
    return count;
}

export function bm25(unit, terms, { avgLength, weights }) {
    const norm = k1 * (1 - b + b * unitLength(unit) / avgLength);
    let score = 0;
    for (const [i, term] of terms.entries()) {
        const tf = termFrequency(unit.text, term) + (unit.title?.includes(term) ? 1 : 0);
        score += weights[i] * tf * (k1 + 1) / (tf + norm);
    }
    return score;
}
