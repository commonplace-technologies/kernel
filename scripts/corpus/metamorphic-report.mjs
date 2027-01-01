#!/usr/bin/env node
// Merge the metamorphic check's shards (scripts/corpus/metamorphic.ts,
// `MM_OUT` JSON lines) and compare them with the relations known to break
// (test-models/corpus/<suite>/metamorphic-known.json).
//
//   node scripts/corpus/metamorphic-report.mjs <suite> <file.jsonl>… [--expect N] [--summary <file.md>] [--write]
//
// A break is a case id and a relation (`inclusion-exclusion: …`,
// `order: …`, `motion: …`). The run fails (exit 1) on a break the known
// list does not hold, and on a case that threw. A known break that no
// longer breaks is reported as fixed, and `--write` drops it (and adds
// every new break: for a first baseline, or after a reviewed change).
// A named file that is missing, or fewer files than `--expect` (a shard
// that died before writing), fails the run: a partial run is not a pass.
// Until a baseline is recorded (`breaks` is null), the run reports and
// does not fail.
import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const write = args.includes('--write');
const si = args.indexOf('--summary');
const summary = si >= 0 ? args[si + 1] : null;
const ei = args.indexOf('--expect');
const expect = ei >= 0 ? Number(args[ei + 1]) : 0;
const valued = new Set([si, si + 1, ei, ei + 1].filter((i, k) => (k < 2 ? si : ei) >= 0));
const rest = args.filter((a, i) => a !== '--write' && !valued.has(i));
const [suite, ...files] = rest;
if (!suite || files.length === 0) {
    console.error('usage: metamorphic-report.mjs <suite> <file.jsonl>… [--summary <file.md>] [--write]');
    process.exit(2);
}
const knownPath = join(ROOT, 'test-models/corpus', suite, 'metamorphic-known.json');
const listed = existsSync(knownPath) ? JSON.parse(readFileSync(knownPath, 'utf8')) : null;
const known = Array.isArray(listed?.breaks) ? listed : null;
const knownSet = new Set((known?.breaks ?? []).map((b) => `${b.id}\t${b.relation}`));

const cases = [];
const missing = files.filter((f) => !existsSync(f));
if (missing.length || files.length < expect) {
    console.error(`metamorphic report: ${missing.length ? `missing ${missing.join(', ')}` : ''}${files.length < expect ? ` ${files.length} of ${expect} shard files` : ''}; a partial run is not a pass`);
    process.exit(1);
}
for (const f of files) {
    for (const line of readFileSync(f, 'utf8').split('\n')) if (line.trim()) cases.push(JSON.parse(line));
}
const tally = {};
const seen = new Set();
const fresh = [];
const threw = [];
const all = [];
for (const c of cases) {
    tally[c.status] = (tally[c.status] ?? 0) + 1;
    seen.add(c.id);
    if (c.status === 'threw') threw.push(c);
    for (const b of c.breaks ?? []) {
        const key = `${c.id}\t${b.relation}`;
        all.push({ id: c.id, relation: b.relation, detail: b.detail });
        if (!knownSet.has(key)) fresh.push({ id: c.id, relation: b.relation, detail: b.detail });
    }
}
const breaking = new Set(all.map((b) => `${b.id}\t${b.relation}`));
// A known break counts as fixed only when its case ran in this run (a shard that died is not a fix).
const fixed = (known?.breaks ?? []).filter((b) => seen.has(b.id) && !breaking.has(`${b.id}\t${b.relation}`));

const lines = [];
lines.push(`## Metamorphic check, ${suite}`);
lines.push('');
lines.push(`${cases.length} cases: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ')}. ${all.length} relations broken, ${fresh.length} not on the known list, ${fixed.length} known ones fixed.`);
if (!known) lines.push('', 'No baseline recorded yet: this run reports and does not fail. `--write` records this run as the baseline.');
const show = (title, rows) => {
    if (rows.length === 0) return;
    lines.push('', `### ${title}`, '', '| Case | Relation | Detail |', '|---|---|---|');
    for (const r of rows.slice(0, 200)) lines.push(`| ${r.id} | ${r.relation} | ${String(r.detail ?? '').replaceAll('|', '\\|').slice(0, 300)} |`);
    if (rows.length > 200) lines.push(`| … | ${rows.length - 200} more | |`);
};
show('New breaks', fresh);
show('Threw', threw.map((c) => ({ id: c.id, relation: 'threw', detail: c.detail })));
show('Fixed', fixed.map((b) => ({ ...b, detail: 'no longer breaks' })));
const text = lines.join('\n');
console.log(text);
if (summary) appendFileSync(summary, `${text}\n`);

if (write) {
    const keep = (known?.breaks ?? []).filter((b) => !fixed.some((f) => f.id === b.id && f.relation === b.relation));
    const add = fresh.map(({ id, relation }) => ({ id, relation }));
    const breaks = [...keep, ...add].sort((a, b) => a.id.localeCompare(b.id) || a.relation.localeCompare(b.relation));
    writeFileSync(knownPath, `${JSON.stringify({ about: 'Metamorphic relations known to break on this suite (scripts/corpus/metamorphic.ts). Each is a finding to fix; the nightly run fails on any break not listed here.', breaks }, null, 1)}\n`);
    console.log(`wrote ${knownPath}: ${breaks.length} known breaks`);
}
process.exit(known && (fresh.length > 0 || threw.length > 0) ? 1 : 0);
