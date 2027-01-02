// The BSP engine's answers over corpus cases, counted, and the log lines a
// reader of the nightly job logs greps for (deep-dive E1: the count is driven
// down to zero). One line a suite, `bsp-count {...}`, and one a night,
// `bsp-count-total {...}`, each a JSON object on one line.

/**
 * The BSP engine's calls over a suite's cases (the worker's `bsp`), with
 * the exact engine's refusals that sent it there, most first; `cases`
 * counts the cases it answered at least once.
 */
export function bspCount(outcomes) {
    let cases = 0, alone = 0, fallback = 0, refused = 0;
    const by = new Map(), refusedBy = new Map();
    const tally = (into, counts) => {
        let total = 0;
        for (const [why, n] of Object.entries(counts ?? {})) {
            total += n;
            into.set(why, (into.get(why) ?? 0) + n);
        }
        return total;
    };
    for (const c of outcomes) {
        if (!c.bsp) continue;
        const answered = c.bsp.alone + tally(by, c.bsp.fallback);
        // A case counts where the BSP engine answered at least once (as the fuzz count does), not where the exact
        // engine only refused.
        if (answered > 0) cases++;
        alone += c.bsp.alone;
        fallback += answered - c.bsp.alone;
        refused += tally(refusedBy, c.bsp.refused);
    }
    const sorted = (m) => [...m].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
    const list = (m) => sorted(m).map(([w, n]) => `${w} ${n}`).join(', ');
    return { calls: alone + fallback, cases, alone, fallback, why: list(by), codes: Object.fromEntries(sorted(by)), refused, refusedWhy: list(refusedBy) };
}

/** The `bsp-count` line of one suite; `source` is `corpus` or `fuzz`. */
export function bspCountLine(source, suite, sha, b) {
    return `bsp-count ${JSON.stringify({ source, suite, sha, calls: b.calls, cases: b.cases, alone: b.alone, fallback: b.fallback, codes: b.codes })}`;
}

/** The `bsp-count-total` line of a night's suites. */
export function bspCountTotalLine(source, sha, counts) {
    const sum = (k) => counts.reduce((a, b) => a + b[k], 0);
    return `bsp-count-total ${JSON.stringify({ source, sha, suites: counts.length, calls: sum('calls'), cases: sum('cases'), alone: sum('alone'), fallback: sum('fallback') })}`;
}
