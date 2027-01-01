#!/usr/bin/env node
// The weekly mutation run's report: the per-file results of
// scripts/mutation/run.mjs as one table, the surviving faults listed, and
// the ratchet that holds the share of faults the tests notice.
//
//   node scripts/mutation/summary.mjs --in <dir>            # the report
//   node scripts/mutation/summary.mjs --in <dir> --check    # fail if a file's share fell below its baseline
//   node scripts/mutation/summary.mjs --in <dir> --write    # set the baseline to these shares
//   node scripts/mutation/summary.mjs --in <dir> --out <dir> # also write summary.md and scores.json there
//   node scripts/mutation/summary.mjs --in <dir> --check --no-baseline --title "<words>"
//                                                           # a sample no baseline holds: every target must report, no share is checked
//
// `--in` is searched, at any depth, for the JSON reports `run.mjs --out`
// writes, one per file. Every file in targets.json beside this script
// must have one: a target whose run failed or wrote nothing fails
// `--check`, so a week cannot pass on part of the list. `--any` lifts
// that, for a run by hand on a file or two.
//
// The baseline (baseline.json beside this script) holds, per file, the
// share of planted faults noticed. A sample is a few dozen faults, and it
// is a different sample once the file changes, so a share may fall by
// ten points before `--check` fails. A listed file with no entry in the
// baseline fails `--check` too (`--any` lifts it), so a new target cannot
// go unheld; a file off the list with no entry is reported and not checked.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE_BESIDE = join(HERE, 'baseline.json');
const SLACK = 0.1;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
};
const inDir = value('--in');
// `--baseline <file>`: another baseline than the one beside this script (the script's own tests).
const BASELINE = value('--baseline') ?? BASELINE_BESIDE;
// `--no-baseline`: a sample the baseline does not hold (another seed): reported, and with `--check` only required to be whole.
const HELD = !flag('--no-baseline');
const TITLE = value('--title') ?? 'Mutation sample';
const outDir = value('--out');
if (!inDir) {
    console.error('usage: node scripts/mutation/summary.mjs --in <dir> [--out <dir>] [--check | --write]');
    process.exit(2);
}

function findReports(dir) {
    const found = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) found.push(...findReports(p));
        else if (entry.name.endsWith('.json')) found.push(p);
    }
    return found.sort();
}

const reports = findReports(inDir)
    .map((p) => JSON.parse(readFileSync(p, 'utf8')))
    .filter((r) => typeof r.file === 'string' && Array.isArray(r.results))
    .sort((a, b) => a.noticed / a.planted - b.noticed / b.planted);
if (reports.length === 0) {
    console.error(`no mutation report under ${inDir}`);
    process.exit(2);
}

const listed = JSON.parse(readFileSync(join(HERE, 'targets.json'), 'utf8')).targets.map((t) => t.file);
const missing = flag('--any') ? [] : listed.filter((file) => !reports.some((r) => r.file === file && r.planted > 0));

const share = (r) => (r.planted ? r.noticed / r.planted : 1);
const pct = (x) => `${(100 * x).toFixed(0)}%`;
const planted = reports.reduce((n, r) => n + r.planted, 0);
const noticed = reports.reduce((n, r) => n + r.noticed, 0);
const scores = Object.fromEntries(reports.map((r) => [r.file, Number(share(r).toFixed(3))]));

const md = [];
md.push(`## ${TITLE}`, '');
const seeds = [...new Set(reports.map((r) => r.seed).filter((x) => x !== undefined))];
if (seeds.length > 0) md.push(`Seed ${seeds.join(', ')}.`, '');
md.push(`${noticed} of ${planted} planted faults were noticed by a test (${pct(planted ? noticed / planted : 1)}), over ${reports.length} ${reports.length === 1 ? 'file' : 'files'}.`, '');
md.push('| File | Test files run | Faults planted | Noticed | Share |', '| --- | ---: | ---: | ---: | ---: |');
for (const r of reports) md.push(`| \`${r.file}\` | ${r.tests} | ${r.planted} | ${r.noticed} | ${pct(share(r))} |`);
md.push('', '### Faults no test noticed', '');
md.push('Each is a lead, not a verdict: some change nothing a caller could observe, and some only make a guard more cautious.', '');
for (const r of reports) {
    const survivors = r.results.filter((x) => x.verdict === 'survived');
    if (survivors.length === 0) continue;
    md.push(`**\`${r.file}\`**`, '');
    for (const s of survivors) md.push(`- line ${s.line}, ${s.kind}: \`${s.was.replaceAll('`', "'")}\``);
    md.push('');
}

if (missing.length > 0) {
    md.push('### Files with no result', '');
    for (const file of missing) md.push(`- \`${file}\``);
    md.push('');
}

const baseline = HELD && existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
const failures = missing.map((file) => `${file}: no result (its run failed, or planted no fault)`);
if (baseline) {
    for (const r of reports) {
        const held = baseline[r.file];
        if (held === undefined) {
            if (listed.includes(r.file) && !flag('--any')) failures.push(`${r.file}: no baseline entry (run with --write to set one)`);
            continue;
        }
        if (share(r) < held - SLACK) failures.push(`${r.file}: ${pct(share(r))} of faults noticed, below its baseline ${pct(held)} by more than ${pct(SLACK)}`);
    }
}

const summary = md.join('\n');
console.log(summary);
if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'summary.md'), summary);
    writeFileSync(join(outDir, 'scores.json'), `${JSON.stringify(scores, null, 2)}\n`);
}

if (flag('--write') && !HELD) {
    console.error('--write sets the baseline: it cannot go with --no-baseline');
    process.exit(2);
} else if (flag('--write')) {
    writeFileSync(BASELINE, `${JSON.stringify({ ...(baseline ?? {}), ...scores }, null, 2)}\n`);
    console.log(`baseline written: ${BASELINE}`);
} else if (flag('--check')) {
    if (failures.length > 0) {
        console.error('The mutation run fell short:');
        for (const f of failures) console.error(`  - ${f}`);
        process.exit(1);
    }
    if (!HELD) console.log('A sample the baseline does not hold: reported, no share checked.');
    else if (!baseline) console.log('No baseline yet (scripts/mutation/baseline.json): reported, no share checked.');
}
