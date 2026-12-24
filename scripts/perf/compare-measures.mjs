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

/** Per run: case → { op → ms, peak → MB }. */
const table = (runs) => runs.map((run) => {
    const cases = new Map();
    for (const r of run.results ?? []) {
        const c = cases.get(`${r.suite} ${r.id}`) ?? {};
        for (const [op, t] of Object.entries(r.times ?? {})) c[op] = t;
        if (r.peakRss) c.peak = r.peakRss / 2 ** 20;
        cases.set(`${r.suite} ${r.id}`, c);
    }
    return cases;
});
const B = table(before), A = table(after);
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
        const separate = Math.min(...at) > Math.max(...bt);
        const slower = op === 'peak' ? ma > SLOWER * mb : ma > SLOWER * mb && ma - mb >= MIN_DELTA && separate;
        const faster = op !== 'peak' && ma * SLOWER < mb && mb - ma >= MIN_DELTA && Math.max(...at) < Math.min(...bt);
        if (!slower && !faster) continue;
        const show = op === 'peak' ? (x) => `${Math.round(x)} MB` : ms;
        rows.push(`| ${id} | ${op === 'peak' ? 'peak memory' : op} | ${show(mb)} | ${show(ma)} | ${slower ? '⚠ slower' : 'faster'} |`);
    }
}
const flagged = rows.filter((r) => r.includes('⚠')).length;
console.log(`${flagged === 0 ? 'No case is slower.' : `${flagged} flagged.`} ${before.length} runs before, ${after.length} after, taken in turn. Flagged: more than ${SLOWER}× and ${MIN_DELTA} ms slower in every run, or peak memory more than ${SLOWER}×.\n`);
console.log('| Operation (sum of case medians) | Before | After | After / before |\n|---|---:|---:|---:|');
for (const op of ops) if (totals[op].b > 0) console.log(`| ${op} | ${ms(totals[op].b)} | ${ms(totals[op].a)} | ${(totals[op].a / totals[op].b).toFixed(2)} |`);
if (rows.length > 0) console.log(['', '| Case | Operation | Before | After | |', '|---|---|---:|---:|---|', ...rows].join('\n'));
