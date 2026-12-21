// The counting the release quality report does on the corpus records
// (scripts/quality/report.mjs, scripts/quality/README.md), kept apart so a
// test can hold it: tests/core/tests/quality/qualityReport.test.ts.

/** `n` per million of `d`, to one decimal; null when nothing was counted. */
export const perMillion = (n, d) => (d > 0 ? Math.round((n / d) * 1e6 * 10) / 10 : null);
/** `n` as a percentage of `d`, to one decimal; null when nothing was counted. */
export const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

const BOOLEAN_STEP = /^(boolean|subtract-box#)/;
const WRITE_STEP = /^(write|stl-roundtrip)$/;
/** The code a refused step names (the detail's first word, when it is a code), else what kind of step it is. */
export function codeOf(o, key) {
    const word = (o.detail ?? '').split(/[\s:(,;]/)[0];
    return /^[a-z][a-z0-9.\/-]*[a-z0-9]$/.test(word) && /[-.]/.test(word) ? word : `(${key.replace(/#.*$/, '')}, no code)`;
}

/** The share of Boolean steps that passed with the exact engine's answer, of those that needed an engine to build one. */
export const exactShare = (b) => pct(b.exact, b.steps - b.empty);

/** What the record of one suite says, counted. */
export function corpusTally(cases) {
    const t = { cases: 0, steps: 0, status: {}, booleans: { steps: 0, exact: 0, empty: 0, fallback: 0, faceted: 0, refused: 0, wrong: 0 }, refusedBy: {}, invalidOperands: 0, reader: { reads: 0, withLoss: 0, lost: 0 }, writes: { steps: 0, ok: 0 } };
    for (const steps of Object.values(cases)) {
        t.cases++;
        for (const [key, o] of Object.entries(steps)) {
            t.steps++;
            t.status[o.status] = (t.status[o.status] ?? 0) + 1;
            if (o.status === 'refused') {
                const c = codeOf(o, key);
                t.refusedBy[c] = (t.refusedBy[c] ?? 0) + 1;
                if (c === 'invalid-operands') t.invalidOperands++;
            }
            if (BOOLEAN_STEP.test(key)) {
                const b = t.booleans;
                b.steps++;
                if (o.status === 'ok' && o.engine === 'exact') b.exact++;
                // Passed with no engine named: the result was empty (nothing in common, or the box missed), so no engine built it.
                if (o.status === 'ok' && !o.engine) b.empty++;
                if (o.engine === 'bsp' || o.engine === 'refitted') b.fallback++;
                if ((o.faceted ?? 0) > 0) b.faceted++;
                if (o.status === 'refused') b.refused++;
                if (o.status === 'wrong') b.wrong++;
            }
            if (key === 'import' || key === 'read') {
                t.reader.reads++;
                if ((o.lost ?? 0) > 0) { t.reader.withLoss++; t.reader.lost += o.lost; }
            }
            if (WRITE_STEP.test(key)) { t.writes.steps++; if (o.status === 'ok') t.writes.ok++; }
        }
    }
    return t;
}

