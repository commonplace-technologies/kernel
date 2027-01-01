#!/usr/bin/env node
// Merge fault-seeding shards (run.mjs --out) into one table.
//
//   node scripts/fault-seeding/report.mjs <shard output>… [--expect N] [--summary <markdown file>] [--json <merged output>]
//
// Fewer shard files than `--expect` fails (exit 1): a partial run is not a result.
//
// A fault counts as caught when its verdict is `caught`, `hang`,
// `load-failed` or `died`; `stale` faults (their text no longer in the
// code) are left out of the fraction. Of the rest, `missed` changed an
// answer no judge objected to, `fallback` changed only the engine a
// Boolean ran on, and `no-effect` changed nothing the cases saw.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FAULTS = new Map(JSON.parse(readFileSync(join(ROOT, 'tests/core/tests/fuzz/fault-seeding/faults.json'), 'utf8')).faults.map((f) => [f.id, f]));
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
const files = args.filter((a, i) => !a.startsWith('--') && !['--summary', '--json', '--expect'].includes(args[i - 1]));
const expect = Number(opt('expect') ?? 0);
if (files.length < expect) { console.error(`fault seeding: ${files.length} of ${expect} shard files; a partial run is not a result`); process.exit(1); }
const shards = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
const results = shards.flatMap((s) => s.results).sort((a, b) => a.id.localeCompare(b.id));
const CAUGHT = new Set(['caught', 'hang', 'load-failed', 'died']);
const judged = results.filter((r) => r.verdict !== 'stale');
const caught = judged.filter((r) => CAUGHT.has(r.verdict));
const by = (t) => judged.filter((r) => (r.by ?? []).includes(t)).length;
const targets = [...new Set(shards.flatMap((s) => s.targets))];
// Caught by a target and by none of the others: what that judge adds.
const only = (t) => judged.filter((r) => (r.by ?? []).length === 1 && r.by[0] === t).length;
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '—');

const lines = [];
lines.push('## Fault seeding', '');
const n = (v) => judged.filter((r) => r.verdict === v).length;
lines.push(`${caught.length} of ${judged.length} planted faults caught (${pct(caught.length, judged.length)}), on ${shards[0]?.cases ?? '?'} cases a target, seed ${shards[0]?.seed ?? '?'}.${results.length > judged.length ? ` ${results.length - judged.length} stale.` : ''}`, '');
lines.push(`Of the faults not caught, ${n('missed')} changed an answer no judge objected to (missed), ${n('fallback')} changed only the engine a Boolean ran on (the exact engine refused and the BSP fallback answered alike), and ${n('no-effect')} changed nothing the cases saw. Of the faults that changed an answer, ${caught.length} of ${caught.length + n('missed')} were caught (${pct(caught.length, caught.length + n('missed'))}).`, '');
lines.push('| Target | Caught | Caught by it alone |', '|---|---|---|');
for (const t of targets) lines.push(`| ${t} | ${by(t)} | ${only(t)} |`);
const areas = [...new Set(judged.map((r) => FAULTS.get(r.id)?.area ?? '?'))].sort();
lines.push('', '| Area | Faults | Caught | Missed | Fallback only | No effect |', '|---|---|---|---|---|---|');
for (const a of areas) {
    const rs = judged.filter((r) => (FAULTS.get(r.id)?.area ?? '?') === a);
    const k = (v) => rs.filter((r) => r.verdict === v).length;
    lines.push(`| ${a} | ${rs.length} | ${rs.filter((r) => CAUGHT.has(r.verdict)).length} | ${k('missed')} | ${k('fallback')} | ${k('no-effect')} |`);
}
lines.push('', '| Fault | Verdict | By | What it plants | First failure |', '|---|---|---|---|---|');
for (const r of results) {
    const first = r.caught?.[0];
    const why = first ? `${first.target} #${first.case}: ${first.kind}${first.code ? ` ${first.code}` : ''}` : r.at ? `at ${r.at}` : '';
    lines.push(`| ${r.id} | ${r.verdict} | ${(r.by ?? []).join(', ')} | ${FAULTS.get(r.id)?.what ?? ''} | ${why.replaceAll('|', '\\|').slice(0, 160)} |`);
}
const text = lines.join('\n');
console.log(text);
const summary = opt('summary');
if (summary) appendFileSync(summary, `${text}\n`);
const json = opt('json');
if (json) writeFileSync(json, JSON.stringify({ cases: shards[0]?.cases, seed: shards[0]?.seed, targets, caught: caught.length, judged: judged.length, results }, null, 1));
