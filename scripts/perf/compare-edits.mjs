#!/usr/bin/env node
/**
 * Compare edit-bench runs of two commits, taken in turn on one machine
 * (the nightly perf workflow runs them alternately, so the machine's drift
 * falls on both). Prints a markdown table.
 *
 *   node scripts/perf/compare-edits.mjs --before <before runs> --after <after runs>   (comma-separated OUT files)
 *
 * An edit is flagged slower when its median over every run of "after" is
 * more than SLOWER over the median of "before", by at least MIN_DELTA, AND every "after" run's
 * median is above every "before" run's median: a shift a noisy machine
 * (±30% between runs on a cloud runner) does not make by chance in three
 * alternating rounds. --slower sets the ratio (default 1.3). An edit is also
 * flagged when it starts reloading the whole model (a counter that read 0
 * before reads more after). --flagged-out writes the keys flagged slower as
 * a JSON array. --targets (scripts/perf/targets.json) adds a column: each
 * edit's agreed target and whether the "after" median meets it. It exits 0:
 * the report is the result.
 */
import { readFileSync, writeFileSync } from 'node:fs';

/** A change smaller than this (ms) is never flagged: a few-millisecond edit jitters by more than 30%. */
const MIN_DELTA = 2;
const args = process.argv.slice(2);
const option = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
/** Flag an edit whose median is more than this many times the median before (--slower). */
const SLOWER = Number(option('--slower') ?? 1.3);
const files = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1].split(',').filter(Boolean) : []; };
const load = (list) => list.map((f) => JSON.parse(readFileSync(f, 'utf8')).edits);
const before = load(files('--before'));
const after = load(files('--after'));
if (before.length === 0 || after.length === 0) {
    console.error('usage: compare-edits.mjs --before <run files, comma-separated> --after <run files>');
    process.exit(2);
}
const median = (v) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
const ms = (x) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${x.toFixed(1)} ms`);

const targetFile = option('--targets');
const rules = targetFile ? JSON.parse(readFileSync(targetFile, 'utf8')).rules.map((r) => ({ ...r, re: new RegExp(r.pattern) })) : [];
const targetOf = (key) => rules.find((r) => r.re.test(key))?.ms;
let met = 0, judged = 0;
const keys = [...new Set([...before, ...after].flatMap((runs) => Object.keys(runs)))];
const rows = rules.length
    ? ['| Edit | Before | After | After / before | Reloads before → after | | Target |', '|---|---:|---:|---:|---:|---|---|']
    : ['| Edit | Before | After | After / before | Reloads before → after | |', '|---|---:|---:|---:|---:|---|'];
let flagged = 0;
const slower = [];
for (const key of keys) {
    const b = before.map((r) => r[key]).filter(Boolean);
    const a = after.map((r) => r[key]).filter(Boolean);
    if (b.length === 0 || a.length === 0) { rows.push(`| ${key} | ${b.length ? 'ran' : 'did not run'} | ${a.length ? 'ran' : 'did not run'} | | | |`); continue; }
    const mb = median(b.flatMap((r) => r.times)), ma = median(a.flatMap((r) => r.times));
    const ratio = ma / mb;
    const separate = Math.min(...a.map((r) => r.median)) > Math.max(...b.map((r) => r.median));
    const rb = Math.max(...b.map((r) => r.reloads)), ra = Math.max(...a.map((r) => r.reloads));
    const why = [];
    if (ratio > SLOWER && ma - mb >= MIN_DELTA && separate) { why.push('slower'); slower.push(key); }
    if (rb === 0 && ra > 0) why.push('now reloads the model');
    if (why.length) flagged++;
    const faster = ratio < 1 / SLOWER && mb - ma >= MIN_DELTA && Math.max(...a.map((r) => r.median)) < Math.min(...b.map((r) => r.median));
    const target = targetOf(key);
    let targetCell = '';
    if (target !== undefined) { judged++; if (ma <= target) met++; targetCell = ` ≤ ${target >= 1000 ? `${target / 1000} s` : `${target} ms`} ${ma <= target ? '✓' : '✗'} |`; } else if (rules.length) targetCell = ' |';
    rows.push(`| ${key} | ${ms(mb)} | ${ms(ma)} | ${ratio.toFixed(2)} | ${rb} → ${ra} | ${why.length ? `⚠ ${why.join('; ')}` : faster ? 'faster' : ''} |${targetCell}`);
}
console.log(`${flagged === 0 ? 'No edit is slower.' : `${flagged} edit(s) flagged.`} ${before.length} runs before, ${after.length} after, taken in turn. Flagged slower: median more than ${SLOWER}× and every run slower.${judged ? ` Within the agreed target: ${met} of ${judged} edits.` : ''}\n`);
console.log(rows.join('\n'));
const flaggedOut = option('--flagged-out');
if (flaggedOut) writeFileSync(flaggedOut, JSON.stringify(slower));
