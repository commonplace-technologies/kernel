#!/usr/bin/env node
// Fault seeding: a measure of the tests, not the kernel. Each entry of
// tests/core/tests/fuzz/fault-seeding/faults.json is a deliberate fault,
// one small change to the kernel's source of the kind a real bug makes (a
// selection rule with one case wrong, a tolerance a hundred times too
// coarse, a move that forgets an arc's center, a box drawn 1% too tall).
// Each is planted on its own, the same fixed sample of fuzz cases runs on
// the kernel with it (probe.test.ts beside faults.json), and the fault is
// caught when a case that ran clean without it now fails. The fraction
// caught is how likely the fuzzers, and the judges behind them (the
// validator, the volume checks, the frame checks, the second judge), are
// to catch a real fault of that kind.
//
// This is mutation testing (DeMillo, Lipton and Sayward, "Hints on test
// data selection", 1978) with the faults chosen by hand, not generated:
// generated mutants are mostly caught by unit tests or change nothing,
// while these aim at what the fuzzers must judge, a result that is wrong
// and still looks like a solid. A missed fault is a finding about the
// tests: the probe does not reach the code (a fuzzer to widen), or it does
// and no judge objects (a judge to add).
//
//   node scripts/fault-seeding/run.mjs [--only id,id] [--shard i/n] [--cases N] [--seed S]
//                                      [--targets a,b] --out <run output> | --check
//   node scripts/fault-seeding/report.mjs <run output>…        (merge shards into a table)
//
// `--check` only confirms that every fault still applies (its `find` text
// occurs exactly once in its file) and exits 1 when one does not: move a
// stale fault to where its code went, or retire it. A fault is
// `{ id, area, file, find, replace, what }`, `what` one sentence on what the
// planted kernel does wrong. Keep the set at fifty or more, spread over the
// areas, and aimed at wrong answers: a fault the kernel's own checks turn
// into a refusal or a fallback is not one a user sees.
//
// The kernel as it is runs first (the baseline); a fault is caught when a
// case that ran clean there fails with it planted (`caught`), when the
// kernel can no longer load (`load-failed`) or the probe stops part-way
// (`died`), or when a case hangs past the time limit (`hang`: three times
// the baseline's run, at least ten minutes). A fault no case caught is
// `missed` when it changed what some clean case made (a face count or a
// volume: a wrong answer nothing objected to), `fallback` when it changed
// only the engine a Boolean ran on (the exact engine refused and the BSP
// fallback answered alike), and `no-effect` when the cases saw no change
// at all (they do not reach the code, or the change is harmless there).
// Each fault's file is put back
// after its run, and on any exit. It edits the source tree it runs in, so
// two runs at once need two checkouts (`git worktree add`). The default
// probe, 40 cases of each of the fuzz hunt's `verbs/random`, `verbs/judge`
// and `verbs/frame` targets, takes about three minutes a fault on one core;
// the weekly workflow (.github/workflows/fault-seeding.yml) runs 100.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FAULTS = JSON.parse(readFileSync(join(ROOT, 'tests/core/tests/fuzz/fault-seeding/faults.json'), 'utf8')).faults;
const PROBE = 'tests/core/tests/fuzz/fault-seeding/probe.test.ts';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};
const only = opt('only', '') ? new Set(opt('only', '').split(',')) : null;
const [si, sn] = opt('shard', '1/1').split('/').map(Number);
const cases = Number(opt('cases', '40'));
const seed = Number(opt('seed', '1'));
const targets = opt('targets', 'verbs/random,verbs/judge,verbs/frame');
const outFile = opt('out', null) ? resolve(opt('out', null)) : null;

/** How many times `find` occurs in `text`. */
const occurrences = (text, find) => text.split(find).length - 1;

function stale() {
    const bad = [];
    for (const f of FAULTS) {
        const path = join(ROOT, f.file);
        const n = existsSync(path) ? occurrences(readFileSync(path, 'utf8'), f.find) : -1;
        if (n !== 1) bad.push(`${f.id}: ${f.file} holds its text ${n < 0 ? 'nowhere (no such file)' : `${n} times`}`);
    }
    return bad;
}

if (args.includes('--check')) {
    const bad = stale();
    console.log(bad.length ? `stale faults:\n  ${bad.join('\n  ')}` : `all ${FAULTS.length} faults apply`);
    process.exit(bad.length ? 1 : 0);
}

if (!outFile) {
    console.error('fault seeding: --out <file> names where the results go');
    process.exit(2);
}
const ids = new Set(FAULTS.map((f) => f.id));
if (ids.size !== FAULTS.length) throw new Error('fault ids repeat');

/** Run the probe once; its outcomes, or how it died. */
function probe(timeoutMs) {
    const out = join(ROOT, `.fault-probe-${process.pid}.json`);
    rmSync(out, { force: true });
    const t0 = Date.now();
    const r = spawnSync('npx', ['vitest', 'run', PROBE, '--silent'], {
        cwd: ROOT,
        env: { ...process.env, FAULT_PROBE_OUT: out, FAULT_PROBE_TARGETS: targets, FAULT_PROBE_CASES: String(cases), FAULT_PROBE_SEED: String(seed) },
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });
    const ms = Date.now() - t0;
    // A stop (Ctrl-C, a cancelled job) reaches the probe first: spawnSync holds the event loop, so the handlers below wait for it.
    if (r.signal === 'SIGINT' || r.signal === 'SIGTERM') { restoreAll(); rmSync(out, { force: true }); process.exit(130); }
    const data = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
    rmSync(out, { force: true });
    const hung = r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGKILL';
    return { data, ms, hung, status: r.status, tail: `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').slice(-15).join('\n') };
}

const planted = new Map();
function restoreAll() {
    for (const [path, text] of planted) writeFileSync(path, text);
    planted.clear();
}
process.on('exit', restoreAll);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { restoreAll(); process.exit(130); });

const bad = stale();
const mine = FAULTS.filter((f, k) => (!only || only.has(f.id)) && k % sn === si - 1);
console.log(`fault seeding: ${mine.length} faults, ${cases} cases of ${targets}, seed ${seed}`);
console.log('baseline…');
const base = probe(6 * 3_600_000);
if (!base.data || base.data.running) {
    console.error(`the baseline did not finish:\n${base.tail}`);
    process.exit(2);
}
const limit = Math.max(3 * base.ms, 10 * 60_000);
console.log(`baseline: ${Math.round(base.ms / 1000)} s; ${Object.entries(base.data.targets).map(([t, o]) => `${t} ${o.filter(Boolean).length}/${o.length} failing`).join(', ')}`);

const results = [];
for (const f of mine) {
    if (bad.some((b) => b.startsWith(`${f.id}:`))) { results.push({ id: f.id, verdict: 'stale' }); console.log(`${f.id}: stale`); continue; }
    const path = join(ROOT, f.file);
    const text = readFileSync(path, 'utf8');
    planted.set(path, text);
    writeFileSync(path, text.replace(f.find, f.replace));
    let run;
    try { run = probe(limit); } finally { restoreAll(); }
    const caught = [];
    for (const [t, outcomes] of Object.entries(run.data?.targets ?? {})) {
        outcomes.forEach((o, i) => { if (o && !base.data.targets[t]?.[i]) caught.push({ target: t, case: i, ...o }); });
    }
    // Not caught: did it change what a clean case made, or only the engine a Boolean ran on, or nothing?
    const differs = (key) => Object.entries(run.data?.[key] ?? {}).some(([t, hs]) => hs.some((h, i) => !run.data.targets[t][i] && !base.data.targets[t]?.[i] && h !== base.data[key]?.[t]?.[i]));
    const quiet = differs('answers') ? 'missed' : differs('engines') ? 'fallback' : 'no-effect';
    const verdict = run.hung ? 'hang' : !run.data ? 'load-failed' : run.data.running ? 'died' : caught.length ? 'caught' : quiet;
    const by = [...new Set(caught.map((c) => c.target))];
    results.push({ id: f.id, area: f.area, verdict, by, ms: run.ms, caught: caught.slice(0, 5), ...(run.data?.running ? { at: run.data.running } : {}), ...(verdict === 'load-failed' || verdict === 'died' ? { tail: run.tail } : {}) });
    console.log(`${f.id}: ${verdict}${by.length ? ` (${by.join(', ')})` : ''}${run.data?.running ? ` at ${run.data.running}` : ''}, ${Math.round(run.ms / 1000)} s`);
    writeFileSync(outFile, JSON.stringify({ seed, cases, targets: targets.split(','), baseline: { ms: base.ms, failing: Object.fromEntries(Object.entries(base.data.targets).map(([t, o]) => [t, o.filter(Boolean).length])) }, results }, null, 1));
}
writeFileSync(outFile, JSON.stringify({ seed, cases, targets: targets.split(','), baseline: { ms: base.ms, failing: Object.fromEntries(Object.entries(base.data.targets).map(([t, o]) => [t, o.filter(Boolean).length])) }, results }, null, 1));
const n = (v) => results.filter((r) => r.verdict === v).length;
console.log(`caught ${n('caught') + n('hang') + n('load-failed') + n('died')} of ${results.length - n('stale')} (missed ${n('missed')}, fallback only ${n('fallback')}, no effect ${n('no-effect')}, stale ${n('stale')})`);
