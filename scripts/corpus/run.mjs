#!/usr/bin/env node
// The model corpus: public models read or built with the kernel, the
// suite's edits run on each, and each step's outcome held to the record
// of the run before (test-models/corpus/README.md).
//
//   node scripts/corpus/run.mjs <suite> [<suite> …]   those suites (default: every suite)
//   CORPUS_ONLY=<id>[,<id>…]                          those cases
//   CORPUS_WRITE=1                                    write this run's outcomes as the record
//   CORPUS_MAX_BYTES=<n>                              only the cases whose model is no larger (the entries that give `bytes`)
//
// CORPUS_CACHE is the folder the models were fetched or made into, one
// folder a suite (default ~/.cache/kernel-corpus; scripts/corpus/fetch.mjs
// fills it). CORPUS_JOBS processes run at once (default: the machine's
// cores); each case is held to CORPUS_CASE_SECONDS (default 1800: a hosted runner takes up to twice as long as a desktop machine), and a
// case past it has its process stopped and its steps count as `timeout`.
// CORPUS_SHARD=<i>/<n> runs every n-th case of each suite from the i-th.
// CORPUS_SEMI_SPACE_MB sets each worker's young-generation semispace (default 64), and
// CORPUS_HEAP_MB its heap (default 4096).
//
// A suite's record (test-models/corpus/<suite>/record.json) holds each
// case's step outcomes on the last run that wrote it. The run fails when a
// step the record holds as `ok` comes out otherwise, when one it holds as
// refused comes out wrong, when a Boolean's
// exact result comes from the fallback engine or faceted, or when a step the
// record holds, whatever its outcome, is not run at all (an earlier step
// threw or timed out) and the suite's not-run-set-aside.json does not list
// the case ("<id>") or the step ("<id> <step>") with why; a step that does
// better is listed as improved. CORPUS_SUMMARY=<file> writes every outcome
// as JSON; with GITHUB_STEP_SUMMARY set, a report goes into the job's summary.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, totalmem } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SUITES = join(ROOT, 'test-models/corpus');
const env = process.env;
const cacheRoot = resolve(env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus'));
const jobs = Math.max(1, Number(env.CORPUS_JOBS) || availableParallelism());
// Each worker's heap (CORPUS_HEAP_MB), set rather than left to Node. Node derives its default from
// the machine, and two kinds of hosted runner with the same 16 GB gave different ones (December
// 2026: 4,144 MB on Azure, 2,096 MB on AWS), so on AWS cases ran out of heap and ran again alone
// at the end: an ABC shard took 107 minutes against about 70. 4 GB is what the Azure runners give,
// and four workers of 4 GB fit their 16 GB.
const heapMb = Number(env.CORPUS_HEAP_MB) || 4096;
// A worker whose heap holds more than this after a case ends there, and a new one goes on with the queue. What the cases before leave
// behind adds up (2.4 GB after nine cases of abc-0007), and a heavy case that comes after them spends its time collecting garbage until
// it is past its limit: ABC-0007 00071266, about 600 s in a new process, timed out in two runs of four in December 2026.
const freshMb = heapMb / 4;
const caseMs = 1000 * (Number(env.CORPUS_CASE_SECONDS) || 1800);
// A case the manifest marks `solo`, or whose process died under it, runs alone, after the rest, in its own process with this much heap.
const soloHeapMb = Number(env.CORPUS_SOLO_HEAP_MB) || 8192;
// Each worker's young generation: 64 MB semispaces in place of V8's 16 MB. The exact solves make
// short-lived numbers by the hundred gigabytes a heavy case, and a small young generation spends a
// third of such a case collecting them (ABC 00060838: 896 s → 692 s, the same outcomes).
const youngMb = Number(env.CORPUS_SEMI_SPACE_MB) || 64;
const only = env.CORPUS_ONLY ? new Set(env.CORPUS_ONLY.split(',').map((s) => s.trim())) : null;
const named = process.argv.slice(2);
const suites = named.length ? named : readdirSync(SUITES).filter((d) => existsSync(join(SUITES, d, 'manifest.json'))).sort();

/** One suite's run: its cases, run on `jobs` processes. */
async function runSuite(suite) {
    const manifestPath = join(SUITES, suite, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const cache = join(cacheRoot, suite);
    const maxBytes = Number(env.CORPUS_MAX_BYTES) || Infinity;
    let entries = manifest.entries.filter((e) => (!only || only.has(e.id)) && !(e.bytes > maxBytes));
    if (env.CORPUS_SHARD) {
        const [i, n] = env.CORPUS_SHARD.split('/').map(Number);
        entries = entries.filter((_, k) => k % n === i - 1);
    }
    // A case whose model is missing, or not the file the manifest pins, is not run.
    const missing = [];
    const todo = entries.filter((e) => {
        const p = join(cache, e.file);
        const ok = existsSync(p) && createHash('sha256').update(readFileSync(p)).digest('hex') === e.sha256;
        if (!ok) missing.push(e.id);
        return ok;
    });
    // Their source did not answer (fetch.mjs): left out as skipped, not failed.
    const marker = join(cache, '.source-down');
    const sourceDown = missing.length && existsSync(marker) ? readFileSync(marker, 'utf8').split('\n')[0] : null;
    if (missing.length) process.stderr.write(`${suite}: ${missing.length} cases left out, their models not in ${cache} as pinned${sourceDown ? ` (skipped, source down: ${sourceDown})` : ''}\n`);

    const outcomes = new Map();
    const queue = todo.filter((e) => !e.solo).map((e) => e.id);
    const solo = todo.filter((e) => e.solo).map((e) => e.id);
    const started = Date.now();
    let alone = false;
    const worker = (nodeArgs = []) => new Promise((done) => {
        let current = null;
        let timer = null;
        const child = spawn(process.execPath, [`--max-semi-space-size=${youngMb}`, ...nodeArgs, '--import', 'tsx', join(ROOT, 'scripts/corpus/worker.ts')], {
            cwd: ROOT,
            env: { ...env, TSX_TSCONFIG_PATH: join(ROOT, 'config/tsconfig.app.json'), CORPUS_SUITE_NAME: suite, CORPUS_MANIFEST: manifestPath, CORPUS_CACHE_DIR: cache },
            stdio: ['pipe', 'pipe', 'inherit'],
        });
        const next = () => {
            current = queue.shift() ?? null;
            if (current === null) { child.stdin.end(); return; }
            timer = setTimeout(() => {
                outcomes.set(current, { id: current, steps: { run: { status: 'timeout', detail: `past ${caseMs / 1000} s` } }, ms: caseMs });
                current = null;
                child.kill('SIGKILL');
            }, caseMs);
            child.stdin.write(`${current}\n`);
        };
        createInterface({ input: child.stdout }).on('line', (line) => {
            if (!line.startsWith('@@corpus ')) return;
            const msg = JSON.parse(line.slice(9));
            if (msg.ready) { next(); return; }
            clearTimeout(timer);
            outcomes.set(msg.id, msg);
            const n = outcomes.size;
            if (n % 50 === 0 || n === todo.length) process.stderr.write(`${suite}: ${n}/${todo.length} (${Math.round((Date.now() - started) / 1000)} s)\n`);
            current = null;
            if (msg.heap > freshMb * 2 ** 20) child.stdin.end(); // its exit starts the next worker
            else next();
        });
        child.on('exit', (code, signal) => {
            clearTimeout(timer);
            // A process that died under a case (most often out of heap, after earlier cases in the same process):
            // the case runs again alone, and counts as `threw` only if it dies there too. The rest go on in a new process.
            if (current !== null) {
                if (alone) outcomes.set(current, { id: current, steps: { run: { status: 'threw', detail: `process ended (${signal ?? code})` } }, ms: 0 });
                else { process.stderr.write(`${suite}: ${current} ended its process (${signal ?? code}); it runs again alone\n`); solo.push(current); }
            }
            done(queue.length > 0 ? worker(nodeArgs) : undefined);
        });
    });
    if (queue.length) {
        const mb = (b) => Math.round(b / 2 ** 20);
        process.stderr.write(`${suite}: ${Math.min(jobs, queue.length)} workers of ${heapMb} MB heap; memory ${mb(totalmem())} MB (Node's default heap here ${mb(getHeapStatistics().heap_size_limit)} MB)\n`);
        await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, () => worker([`--max-old-space-size=${heapMb}`])));
    }
    // Each solo case alone: no other case shares the machine's memory with it.
    alone = true;
    for (const id of solo) {
        queue.push(id);
        await worker([`--max-old-space-size=${soloHeapMb}`]);
    }
    return { suite, manifest, missing, sourceDown, outcomes, secs: Math.round((Date.now() - started) / 1000) };
}

const describe = (o) => `${o.status}${o.detail ? `: ${o.detail}` : ''}`;
const better = (now, was) => {
    // `near` ranks between a pass and everything else; `wrong` ranks last.
    const rank = (o) => ({ ok: 3, near: 2, wrong: 0 })[o?.status] ?? 1;
    return rank(now) > rank(was) || (now.status === 'ok' && was.status === 'ok' && (was.engine === 'bsp' || was.engine === 'refitted') && now.engine === 'exact');
};

/** Each step against the record: what regressed, what improved, and what does not pass as recorded. */
function compare(run, record, notRun = {}) {
    const regressed = [], improved = [], held = [];
    for (const c of run.outcomes.values()) {
        const was = record[c.id];
        for (const [key, o] of Object.entries(c.steps)) {
            const w = was?.[key];
            const at = `${c.id} ${key}`;
            if (!w) { if (o.status !== 'ok') held.push([at, `${describe(o)} (new)`]); continue; }
            if (w.status === 'ok' && o.status !== 'ok') regressed.push([at, `was ok, now ${describe(o)}`]);
            else if (w.status === 'refused' && o.status === 'wrong') regressed.push([at, `was refused, now ${describe(o)}`]);
            else if (w.status === 'near' && o.status === 'wrong') regressed.push([at, `was near the reference, now ${describe(o)}`]);
            else if (w.status === 'ok' && w.engine === 'exact' && (o.engine === 'bsp' || o.engine === 'refitted')) regressed.push([at, 'was exact, now from the fallback engine']);
            else if (w.status === 'ok' && (o.faceted ?? 0) > (w.faceted ?? 0)) regressed.push([at, `faceted faces ${w.faceted ?? 0} → ${o.faceted}`]);
            else if ((o.lost ?? 0) > (w.lost ?? 0)) regressed.push([at, `faces left out by the reader ${w.lost ?? 0} → ${o.lost}`]);
            else if (w.agree !== undefined && (o.agree ?? 0) < w.agree) regressed.push([at, `elements agreeing with the reference ${w.agree} → ${o.agree ?? 0}: ${describe(o)}`]);
            else if (w.agree !== undefined && (o.agree ?? 0) > w.agree && o.status === w.status) improved.push([at, `elements agreeing with the reference ${w.agree} → ${o.agree}`]);
            else if (better(o, w)) improved.push([at, `was ${w.status}, now ${describe(o)}`]);
            else if (o.status !== 'ok') held.push([at, describe(o)]);
        }
        // A step the record has and this run did not reach: an earlier step threw or timed out, or the
        // worker stopped. It fails the run whatever the record held, unless the suite's
        // not-run-set-aside.json lists the case or the step with why.
        const stopped = Object.values(c.steps).find((o) => o.status === 'timeout' || o.status === 'threw');
        const cause = stopped ? describe(stopped) : 'not reached';
        for (const key of Object.keys(was ?? {})) {
            // `run` (a whole case that timed out or threw) and `read` (a model that did not read) stand
            // for a case that stopped before its steps: gone, the case got further.
            if (key in c.steps || key === 'run' || key === 'read') continue;
            const at = `${c.id} ${key}`;
            const why = notRun[at] ?? notRun[c.id];
            if (why) held.push([at, `was ${was[key].status}, now not run (${cause}); set aside: ${why}`]);
            else regressed.push([at, `was ${was[key].status}, now not run (${cause})`]);
        }
    }
    return { regressed, improved, held };
}

/**
 * The BSP engine's calls over a suite's cases (the worker's `bsp`), with
 * the exact engine's refusals that sent it there, most first.
 */
function bspCount(outcomes) {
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
        cases++;
        alone += c.bsp.alone;
        fallback += tally(by, c.bsp.fallback);
        refused += tally(refusedBy, c.bsp.refused);
    }
    const list = (m) => [...m].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([w, n]) => `${w} ${n}`).join(', ');
    return { calls: alone + fallback, cases, alone, fallback, why: list(by), refused, refusedWhy: list(refusedBy) };
}

function writeRecord(suite, run, record) {
    const cases = { ...record };
    for (const c of run.outcomes.values()) cases[c.id] = c.steps;
    // One line a case, so a change to the record reads as one line a case in a diff.
    const lines = Object.keys(cases).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(cases[k])}`);
    const comment = JSON.stringify('Written by `CORPUS_WRITE=1 node scripts/corpus/run.mjs`: each case\'s step outcomes on the run that wrote it.');
    writeFileSync(join(SUITES, suite, 'record.json'), `{\n "$comment": ${comment},\n "cases": {\n${lines.join(',\n')}\n }\n}\n`);
}

let failed = false;
const summary = [];
let md = '';
for (const suite of suites) {
    const run = await runSuite(suite);
    const recordPath = join(SUITES, suite, 'record.json');
    const record = existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8')).cases : {};
    const notRunPath = join(SUITES, suite, 'not-run-set-aside.json');
    const notRun = existsSync(notRunPath) ? JSON.parse(readFileSync(notRunPath, 'utf8')) : {};
    const { regressed, improved, held } = compare(run, record, notRun);
    const cases = run.outcomes.size;
    const passing = [...run.outcomes.values()].filter((c) => Object.values(c.steps).every((o) => o.status === 'ok')).length;
    const steps = [...run.outcomes.values()].flatMap((c) => Object.values(c.steps));
    const stepsOk = steps.filter((o) => o.status === 'ok').length;
    console.log(`${suite}: ${cases} cases in ${run.secs} s, ${passing} with every step ok; ${stepsOk} of ${steps.length} steps ok; ${regressed.length} regressed, ${improved.length} improved`);
    const bsp = bspCount(run.outcomes.values());
    if (bsp.calls) console.log(`  BSP engine: ${bsp.calls} calls in ${bsp.cases} cases, ${bsp.alone} on its own, ${bsp.fallback} after the exact engine refused${bsp.why ? ` (${bsp.why})` : ''}`);
    if (bsp.refused) console.log(`  Exact refusals returned (no facet-free answer): ${bsp.refused} (${bsp.refusedWhy})`);
    for (const [at, why] of regressed) console.log(`  REGRESSED ${at}: ${why}`);
    for (const [at, why] of improved) console.log(`  improved ${at}: ${why}`);
    // A case the record does not hold yet prints its outcomes, so a record can be written from a hosted run's log.
    for (const c of run.outcomes.values()) if (!(c.id in record)) console.log(`  unrecorded ${JSON.stringify(c.id)}: ${JSON.stringify(c.steps)}`);
    if (run.sourceDown) console.log(`${suite}: ${run.missing.length} cases skipped (source down: ${run.sourceDown})`);
    if (regressed.length || (run.outcomes.size === 0 && !only && !run.sourceDown)) failed = true;
    summary.push({ suite, cases, passing, steps: steps.length, stepsOk, missing: run.missing, ...(run.sourceDown ? { sourceDown: run.sourceDown } : {}), regressed, improved, outcomes: [...run.outcomes.values()] });
    if (env.CORPUS_WRITE === '1') {
        writeRecord(suite, run, record);
        console.log(`${suite}: record written (${cases} cases)`);
    }
    const rows = (list) => list.map(([at, why]) => `| \`${at}\` | ${why.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')} |`).join('\n');
    md += `## ${run.manifest.title ?? suite}\n\n${cases} cases in ${run.secs} s: ${passing} with every step passing; ${stepsOk} of ${steps.length} steps pass.`;
    if (run.missing.length) md += run.sourceDown ? ` ${run.missing.length} cases skipped (source down): ${run.sourceDown}.` : ` ${run.missing.length} cases were not run: their models were not in the cache.`;
    md += ` ${regressed.length} steps regressed against the record, ${improved.length} improved.\n`;
    if (bsp.calls) md += `\nThe BSP engine answered ${bsp.calls} Booleans in ${bsp.cases} cases: ${bsp.alone} on its own, ${bsp.fallback} after the exact engine refused${bsp.why ? ` (${bsp.why})` : ''}.\n`;
    if (regressed.length) md += `\n### Regressed\n\n| Step | |\n|---|---|\n${rows(regressed)}\n`;
    if (improved.length) md += `\n### Improved\n\n| Step | |\n|---|---|\n${rows(improved)}\n`;
    if (held.length) md += `\n<details><summary>${held.length} steps do not pass, as recorded</summary>\n\n| Step | |\n|---|---|\n${rows(held)}\n\n</details>\n`;
    md += '\n';
}
if (env.CORPUS_SUMMARY) writeFileSync(env.CORPUS_SUMMARY, `${JSON.stringify(summary)}\n`);
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, md);
process.exitCode = failed ? 1 : 0;
