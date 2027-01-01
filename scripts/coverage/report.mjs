#!/usr/bin/env node
// Which source no test runs: the coverage of the whole suite, merged from
// the shards of the nightly coverage workflow (.github/workflows/coverage.yml),
// and the ratchet that holds it.
//
//   node scripts/coverage/report.mjs --in <dir>            # the report
//   node scripts/coverage/report.mjs --in <dir> --check    # fail if coverage fell below the baseline
//   node scripts/coverage/report.mjs --in <dir> --write    # set the baseline to these numbers
//   node scripts/coverage/report.mjs --in <dir> --out <dir> # also write summary.md and files.json there
//
// `--in` is searched, at any depth, for the `coverage-final.json` files
// vitest's v8 provider writes (`--coverage.reporter=json`), one per shard.
// A statement, function or branch counts as run when any shard ran it.
//
// What is counted, over `packages/*/src/**/*.ts` less the tests and their
// helpers (`*.test.ts`, `*.testutil.ts`, declarations):
//
//   statementsNeverRun    statements no test runs
//   functionsNeverCalled  functions no test calls
//   branchesNeverTaken    sides of an `if`, `?:`, `??`, `switch` no test takes
//   throwsNeverRun        `throw` statements no test reaches: the error
//                         paths, which a suite of expected cases runs least
//   filesNeverRun         files with 20 statements or more and none run
//
// The baseline (baseline.json beside this script) holds those numbers and
// a slack for each. The counts are of a whole suite on a shared runner:
// a test that times out one night leaves its statements unrun, so a count
// may rise by its slack before `--check` fails. A file that joins
// `filesNeverRun` fails at once: new source with no test at all is the
// case this exists to catch. With no baseline, `--check` reports and
// passes.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const BASELINE_BESIDE = join(HERE, 'baseline.json');
const SLACK = { statementsNeverRun: 200, functionsNeverCalled: 20, branchesNeverTaken: 250, throwsNeverRun: 15 };
const WHOLE_FILE_MIN = 20;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
};
const inDir = value('--in');
// `--baseline <file>`: another baseline than the one beside this script (the script's own tests).
const BASELINE = value('--baseline') ?? BASELINE_BESIDE;
const outDir = value('--out');
if (!inDir) {
    console.error('usage: node scripts/coverage/report.mjs --in <dir> [--out <dir>] [--check | --write]');
    process.exit(2);
}

// --- read and merge ---------------------------------------------------------

function findReports(dir) {
    const found = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) found.push(...findReports(p));
        else if (entry.name === 'coverage-final.json') found.push(p);
    }
    return found.sort();
}

/** `packages/…` from a path recorded on whichever machine ran the shard. */
function repoPath(file) {
    const at = file.replaceAll('\\', '/').lastIndexOf('/packages/');
    return at < 0 ? null : file.replaceAll('\\', '/').slice(at + 1);
}

const counted = (file) => /^packages\/[^/]+\/src\/.*\.ts$/.test(file) && !/\.(test|testutil|d)\.ts$/.test(file);

const reports = findReports(inDir);
if (reports.length === 0) {
    console.error(`no coverage-final.json under ${inDir}`);
    process.exit(2);
}
const merged = new Map();
const emptyShards = [];
for (const report of reports) {
    let statements = 0;
    for (const [recorded, cov] of Object.entries(JSON.parse(readFileSync(report, 'utf8')))) {
        const file = repoPath(recorded);
        if (!file || !counted(file)) continue;
        statements += Object.keys(cov.s).length;
        const into = merged.get(file);
        if (!into) {
            merged.set(file, cov);
            continue;
        }
        for (const k of Object.keys(cov.s)) into.s[k] = (into.s[k] ?? 0) + cov.s[k];
        for (const k of Object.keys(cov.f)) into.f[k] = (into.f[k] ?? 0) + cov.f[k];
        for (const k of Object.keys(cov.b)) {
            const have = into.b[k] ?? cov.b[k].map(() => 0);
            into.b[k] = have.map((n, i) => n + (cov.b[k][i] ?? 0));
        }
    }
    if (statements === 0) emptyShards.push(report);
}

// --- count ------------------------------------------------------------------

const files = [];
for (const [file, cov] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
    const s = Object.values(cov.s);
    const f = Object.values(cov.f);
    const b = Object.values(cov.b).flat();
    const row = {
        file,
        statements: s.length,
        statementsRun: s.filter((n) => n > 0).length,
        functions: f.length,
        functionsRun: f.filter((n) => n > 0).length,
        branches: b.length,
        branchesRun: b.filter((n) => n > 0).length,
        throws: 0,
        throwsRun: 0,
    };
    const path = join(ROOT, file);
    if (existsSync(path)) {
        const lines = readFileSync(path, 'utf8').split('\n');
        for (const [id, loc] of Object.entries(cov.statementMap)) {
            const text = (lines[loc.start.line - 1] ?? '').slice(loc.start.column, loc.start.column + 6);
            if (!/^throw\b/.test(text)) continue;
            row.throws++;
            if (cov.s[id] > 0) row.throwsRun++;
        }
    }
    files.push(row);
}

// A shard report with no source statement in it is a broken run (the include
// pattern, the paths, a shard that died), not a suite that runs everything:
// the other shards would hide it, and every count would read as a fall.
if (emptyShards.length > 0) {
    console.error(`${emptyShards.length} of the ${reports.length} shard reports under ${inDir} hold no statement of packages/*/src: nothing to report`);
    for (const report of emptyShards) console.error(`  ${report}`);
    process.exit(2);
}

const KEYS = ['statements', 'statementsRun', 'functions', 'functionsRun', 'branches', 'branchesRun', 'throws', 'throwsRun'];
const sum = (rows) => {
    const t = Object.fromEntries(KEYS.map((k) => [k, 0]));
    for (const r of rows) for (const k of KEYS) t[k] += r[k];
    return t;
};
const total = sum(files);
const neverRun = files
    .filter((r) => r.statements >= WHOLE_FILE_MIN && r.statementsRun === 0)
    .map((r) => r.file)
    .sort();
const now = {
    statementsNeverRun: total.statements - total.statementsRun,
    functionsNeverCalled: total.functions - total.functionsRun,
    branchesNeverTaken: total.branches - total.branchesRun,
    throwsNeverRun: total.throws - total.throwsRun,
    filesNeverRun: neverRun,
};

/** `kernel/src/core/half-edge` for the kernel's own areas, the package name beside it. */
function areaOf(file) {
    const parts = file.split('/');
    if (parts[1] !== 'kernel') return parts[1];
    if (parts[3] === 'core' && parts.length > 5) return `kernel: ${parts[4]}`;
    return 'kernel: entries';
}
const areas = new Map();
for (const r of files) {
    const a = areaOf(r.file);
    areas.set(a, [...(areas.get(a) ?? []), r]);
}

// --- report -----------------------------------------------------------------

const pct = (run, of) => (of ? `${((100 * run) / of).toFixed(1)}%` : '–');
const n = (x) => x.toLocaleString('en-US');
const md = [];
md.push('## Coverage of the whole suite', '');
md.push(`${reports.length} shard reports, ${n(files.length)} source files.`, '');
md.push('| Measure | Run by a test | Never run |', '| --- | ---: | ---: |');
md.push(`| Statements | ${pct(total.statementsRun, total.statements)} | ${n(now.statementsNeverRun)} of ${n(total.statements)} |`);
md.push(`| Functions | ${pct(total.functionsRun, total.functions)} | ${n(now.functionsNeverCalled)} of ${n(total.functions)} |`);
md.push(`| Branches | ${pct(total.branchesRun, total.branches)} | ${n(now.branchesNeverTaken)} of ${n(total.branches)} |`);
md.push(`| \`throw\` statements | ${pct(total.throwsRun, total.throws)} | ${n(now.throwsNeverRun)} of ${n(total.throws)} |`);
md.push('', '### By area', '', '| Area | Files | Statements | Functions | Branches | `throw` | Statements never run |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
const areaRows = [...areas].map(([name, rows]) => ({ name, count: rows.length, ...sum(rows) }));
areaRows.sort((a, b) => b.statements - b.statementsRun - (a.statements - a.statementsRun));
for (const a of areaRows) {
    md.push(
        `| ${a.name} | ${a.count} | ${pct(a.statementsRun, a.statements)} | ${pct(a.functionsRun, a.functions)} | ${pct(a.branchesRun, a.branches)} | ${pct(a.throwsRun, a.throws)} | ${n(a.statements - a.statementsRun)} |`,
    );
}
md.push('', `### Files no test runs (${neverRun.length})`, '');
for (const file of neverRun) md.push(`- \`${file}\` (${files.find((r) => r.file === file).statements} statements)`);
if (neverRun.length === 0) md.push('None.');
md.push('', '### The 40 files with the most statements never run', '', '| File | Statements run | Never run |', '| --- | ---: | ---: |');
const worst = [...files].sort((a, b) => b.statements - b.statementsRun - (a.statements - a.statementsRun)).slice(0, 40);
for (const r of worst) md.push(`| \`${r.file}\` | ${pct(r.statementsRun, r.statements)} | ${n(r.statements - r.statementsRun)} |`);

// --- ratchet ----------------------------------------------------------------

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : null;
const failures = [];
const gains = [];
if (baseline) {
    md.push('', '### Against the baseline', '', '| Count | Baseline | Now | Allowed |', '| --- | ---: | ---: | ---: |');
    for (const key of Object.keys(SLACK)) {
        const allowed = baseline[key] + SLACK[key];
        md.push(`| ${key} | ${n(baseline[key])} | ${n(now[key])} | ${n(allowed)} |`);
        if (now[key] > allowed) failures.push(`${key} is ${n(now[key])}, above the baseline ${n(baseline[key])} by more than its slack of ${SLACK[key]}`);
        if (now[key] < baseline[key] - SLACK[key]) gains.push(key);
    }
    const known = new Set(baseline.filesNeverRun);
    for (const file of neverRun) if (!known.has(file)) failures.push(`${file} is new to the files no test runs`);
    if (baseline.filesNeverRun.some((file) => !neverRun.includes(file))) gains.push('filesNeverRun');
}
md.push('');

const summary = md.join('\n');
console.log(summary);
if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'summary.md'), summary);
    writeFileSync(join(outDir, 'files.json'), JSON.stringify(files));
    writeFileSync(join(outDir, 'counts.json'), `${JSON.stringify(now, null, 2)}\n`);
}

if (flag('--write')) {
    writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
    console.log(`baseline written: ${BASELINE}`);
} else if (flag('--check')) {
    if (!baseline) {
        console.log('No baseline yet (scripts/coverage/baseline.json): reported, nothing checked.');
    } else if (failures.length > 0) {
        console.error('Coverage fell:');
        for (const f of failures) console.error(`  - ${f}`);
        console.error('Add the tests, or, where the fall is meant, write the baseline again with --write.');
        process.exit(1);
    } else if (gains.length > 0) {
        console.log(`Coverage rose (${gains.join(', ')}): lower the baseline with --write so the gain is held.`);
    }
}
