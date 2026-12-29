#!/usr/bin/env node
/**
 * Compare runs of the quality measure (scripts/quality/measure.mjs: read,
 * import, subtract and push on the NIST parts and the OpenCASCADE-written
 * STEP files) of two commits, taken in turn on one machine. Prints a
 * markdown table of the cases that changed, and the totals per operation.
 *
 *   node scripts/perf/compare-measures.mjs --before <runs, comma-separated> --after <runs>
 *
 * A case's operation is flagged slower when its median after is more than
 * SLOWER times its median before, by at least MIN_DELTA, and every run
 * after is slower than every run before; its peak memory when it grows by
 * more than SLOWER. A case that finished before and not after is listed.
 *
 * A case's operation whose results changed (a push that was refused now
 * builds, say) is not compared for speed: building an answer takes longer
 * than refusing, and that is not a slowdown. It is listed with the change,
 * such as "2 refused → ok", and so is its peak memory.
 * It exits 0: the report is the result.
 */
import { readFileSync } from 'node:fs';

const SLOWER = 1.3;
/** Smaller changes (ms) are never flagged. */
const MIN_DELTA = 50;
const args = process.argv.slice(2);
const files = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1].split(',').filter(Boolean) : []; };
const load = (list) => list.map((f) => JSON.parse(readFileSync(f, 'utf8')));
const before = load(files('--before'));
const after = load(files('--after'));
if (before.length === 0 || after.length === 0) {
    console.error('usage: compare-measures.mjs --before <run files, comma-separated> --after <run files>');
    process.exit(2);
}
const median = (v) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
const ms = (x) => (x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);

/** Per run: case → { op → ms, peak → MB, statuses → { step → status } }. */
const table = (runs) => runs.map((run) => {
    const cases = new Map();
    for (const r of run.results ?? []) {
        const c = cases.get(`${r.suite} ${r.id}`) ?? {};
        for (const [op, t] of Object.entries(r.times ?? {})) c[op] = t;
        if (r.peakRss) c.peak = r.peakRss / 2 ** 20;
        c.statuses = { ...c.statuses, ...r.statuses };
        cases.set(`${r.suite} ${r.id}`, c);
    }
    return cases;
});
const B = table(before), A = table(after);

/** The steps (status keys) each operation's time covers. */
const STEP_OF = { import: (k) => k === 'import', 'subtract-box': (k) => k.startsWith('subtract-box'), 'push-faces': (k) => k.startsWith('push#') };
/**
 * How an operation's results changed between the first run before and
 * the first run after: "2 refused → ok, 1 ok → refused", or '' when none did.
 */
function resultChange(b, a, op) {
    const sb = b[0]?.statuses ?? {}, sa = a[0]?.statuses ?? {};
    const keys = [...new Set([...Object.keys(sb), ...Object.keys(sa)])].filter((k) => op === 'peak' ? Object.values(STEP_OF).some((f) => f(k)) : STEP_OF[op]?.(k));
    const counts = new Map();
    for (const k of keys) {
        if (sb[k] === sa[k]) continue;
        const t = `${sb[k] ?? 'not run'} → ${sa[k] ?? 'not run'}`;
        counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].sort((x, y) => y[1] - x[1]).map(([t, n]) => `${n} ${t}`).join(', ');
}
const ids = [...new Set([...B, ...A].flatMap((m) => [...m.keys()]))].sort();
const ops = ['read', 'import', 'subtract-box', 'push-faces'];
const rows = [];
const totals = Object.fromEntries(ops.map((op) => [op, { b: 0, a: 0 }]));
for (const id of ids) {
    const b = B.map((m) => m.get(id)).filter(Boolean);
    const a = A.map((m) => m.get(id)).filter(Boolean);
    if (a.length === 0 && b.length > 0) { rows.push(`| ${id} | | | | ⚠ did not finish after |`); continue; }
    for (const op of [...ops, 'peak']) {
        const bt = b.map((c) => c[op]).filter((x) => x !== undefined);
        const at = a.map((c) => c[op]).filter((x) => x !== undefined);
        if (bt.length === 0 || at.length === 0) continue;
        const mb = median(bt), ma = median(at);
        if (op !== 'peak') { totals[op].b += mb; totals[op].a += ma; }
        const changed = op === 'read' ? '' : resultChange(b, a, op);
        const show = op === 'peak' ? (x) => `${Math.round(x)} MB` : ms;
        if (changed) {
            // Not compared for speed: other answers, not a slower way to the same ones.
            if (op !== 'peak') rows.push(`| ${id} | ${op} | ${show(mb)} | ${show(ma)} | results changed: ${changed} |`);
            else if (Math.abs(ma - mb) > (SLOWER - 1) * mb) rows.push(`| ${id} | peak memory | ${show(mb)} | ${show(ma)} | results changed |`);
            continue;
        }
        const separate = Math.min(...at) > Math.max(...bt);
        const slower = op === 'peak' ? ma > SLOWER * mb : ma > SLOWER * mb && ma - mb >= MIN_DELTA && separate;
        const faster = op !== 'peak' && ma * SLOWER < mb && mb - ma >= MIN_DELTA && Math.max(...at) < Math.min(...bt);
        if (!slower && !faster) continue;
        rows.push(`| ${id} | ${op === 'peak' ? 'peak memory' : op} | ${show(mb)} | ${show(ma)} | ${slower ? '⚠ slower' : 'faster'} |`);
    }
}
const flagged = rows.filter((r) => r.includes('⚠')).length;
const changedRows = rows.filter((r) => r.includes('results changed')).length;
console.log(`${flagged === 0 ? 'No case is slower.' : `${flagged} flagged.`} ${before.length} runs before, ${after.length} after, taken in turn. Flagged: more than ${SLOWER}× and ${MIN_DELTA} ms slower in every run, or peak memory more than ${SLOWER}×.${changedRows ? ` ${changedRows} row(s) list an operation whose results changed (for example a refusal that now builds): those are not compared for speed.` : ''}\n`);
console.log('| Operation (sum of case medians) | Before | After | After / before |\n|---|---:|---:|---:|');
for (const op of ops) if (totals[op].b > 0) console.log(`| ${op} | ${ms(totals[op].b)} | ${ms(totals[op].a)} | ${(totals[op].a / totals[op].b).toFixed(2)} |`);
if (rows.length > 0) console.log(['', '| Case | Operation | Before | After | |', '|---|---|---:|---:|---|', ...rows].join('\n'));
