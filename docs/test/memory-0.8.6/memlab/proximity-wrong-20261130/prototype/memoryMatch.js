/**
 * A diary or wiki page by sections: a line of one to six `#` and a space opens one, the heading in it; what comes before
 * the first heading is a section of its own, and a page without headings is one. A wiki page's name counts in each.
 */
export function sections(text, title) {
    const units = [];
    let start = 0;
    for (const heading of text.matchAll(/^#{1,6} /gm)) {
        if (heading.index > start)
            units.push({ text: text.slice(start, heading.index), offset: start });
        start = heading.index;
    }
    units.push({ text: text.slice(start), offset: start });
    return title === undefined ? units : units.map(unit => ({ ...unit, title }));
}
function closestSpan(text, occurrences) {
    let closest = { span: Infinity, at: 0 };
    for (;;) {
        let left = occurrences[0], right = left.at;
        for (const match of occurrences) {
            if (match.at < left.at)
                left = match;
            if (match.at > right)
                right = match.at;
        }
        const span = right - left.at;
        if (span < closest.span)
            closest = { span, at: left.at };
        if (span === 0)
            return closest;
        // Only moving the leftmost occurrence can shrink this window.
        const next = text.indexOf(left.term, left.at + 1);
        if (next < 0)
            return closest;
        left.at = next;
    }
}
/**
 * Prefer more words in one place, then a tighter group of occurrences. Title hits count without creating a position
 * in the body. The preview centers on the best window, or the first word when there is only one in the body.
 */
export function bestMatch(units, terms) {
    let best = { hits: 0, missing: [...terms], at: 0 }, inText = false;
    for (const unit of units) {
        const missing = [], occurrences = [];
        for (const term of terms) {
            const at = unit.text.indexOf(term);
            if (at >= 0)
                occurrences.push({ term, at });
            else if (!unit.title?.includes(term))
                missing.push(term);
        }
        const hits = terms.length - missing.length;
        if (!hits || hits < best.hits)
            continue;
        const window = occurrences.length > 1 ? closestSpan(unit.text, occurrences) : undefined;
        const span = window?.span ?? Infinity, bestSpan = best.span ?? Infinity;
        if (hits === best.hits && (span > bestSpan || (span === bestSpan && (inText || !occurrences.length))))
            continue;
        best = { hits, missing, at: unit.offset + (window?.at ?? occurrences[0]?.at ?? 0), ...(window ? { span: window.span } : {}) };
        inText = occurrences.length > 0;
        if (hits === terms.length && (span === 0 || (hits === 1 && inText)))
            break;
    }
    return best;
}
