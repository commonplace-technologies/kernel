/**
 * Time and memory budgets for the standard jobs (budgets-jobs.ts): every
 * public verb, query and file reader or writer on a fixed small input,
 * and growth jobs that run the same job at n and at 2n.
 *
 *   npm run bench:budgets                      # measure every job, compare with budgets.json
 *   npm run bench:budgets -- --check           # exit 1 when a job is over its budget
 *   npm run bench:budgets -- --write           # record today's numbers as the budgets
 *   npm run bench:budgets -- --only readStep,draw.line  # only the jobs whose key contains one of these
 *   OUT=<file> npm run bench:budgets           # the measurements as JSON
 *
 * Each job runs in a Node process of its own, so its memory is its own:
 * the kernel is loaded, the job's inputs are built, and the job runs
 * REPS times after one untimed run. Its time is the median, in ms.
 *
 * Times on a shared machine vary by about two to one from one day to the
 * next, so a time is also given in CALIBRATION units: the job's time over
 * the time, in the same process, of a fixed piece of kernel work (draw a
 * box and subtract a box from it). The budget holds the units, which move
 * far less with the machine than milliseconds do.
 *
 * What fails `--check`:
 * - time: more than TIME_SLACK times the recorded units, and more than
 *   TIME_FLOOR_MS slower than the recorded time;
 * - memory: while the job ran, the process's resident memory rose above
 *   what it held at the start by more than MEMORY_SLACK times the recorded
 *   amount plus MEMORY_FLOOR_MB (the larger of two runs, read every 2 ms
 *   by a worker thread);
 * - growth: twice the input took more than GROWTH_LIMIT times as long (the
 *   fastest of GROWTH_REPS runs at each size, and at least GROWTH_FLOOR_MS
 *   more), or
 *   raised peak memory by more than GROWTH_LIMIT times as much (when that
 *   is over MEMORY_FLOOR_MB), unless the job is listed in budgets.json's
 *   `knownGrowth` with the issue that owns it. A listed job that is clearly
 *   back under the limit (GROWTH_FIXED) fails too, until the entry is
 *   removed: the list only shrinks;
 * - a job that throws, refuses or runs past JOB_LIMIT_S;
 * - a job with no budget, or a budget with no job: run `--write`.
 *
 * `--write` records today's numbers for every job measured, so a real
 * slowdown can only be recorded by a change a reviewer sees. It keeps
 * `knownGrowth` as it is, except that it drops entries now clearly under the limit.
 */
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { loadKernel, Model, draw, subtract } from '../../packages/kernel/src/kernel/index';
import { GROWTH, JOBS, type Action } from './budgets-jobs';

const TIME_SLACK = 3;
const TIME_FLOOR_MS = 25;
const MEMORY_SLACK = 1.5;
const MEMORY_FLOOR_MB = 64;
const GROWTH_LIMIT = 3;
const JOB_LIMIT_S = 180;
const REPS = 5;
const GROWTH_REPS = 5;
/** A growth job fails only when twice the input also costs this much more, so a few ms of noise cannot fail it. */
const GROWTH_FLOOR_MS = 50;
const BUDGETS = 'scripts/perf/budgets.json';

interface Measure { ms: number; minMs: number; units: number; addedMB: number; peakMB: number; calMs: number; error?: string }
interface Budgets {
    about?: string;
    machine?: string;
    jobs: Record<string, { units: number; ms: number; addedMB: number }>;
    growth: Record<string, { ratio: number; memoryRatio: number; ms: [number, number] }>;
    knownGrowth: Record<string, string>;
}

/** Whether a growth job's record is past the limit: the one rule --check and --write both use. */
const overLimit = (g: { ratio: number; memoryRatio: number; ms: [number, number] }) =>
    (g.ratio > GROWTH_LIMIT && g.ms[1] - g.ms[0] > GROWTH_FLOOR_MS) || g.memoryRatio > GROWTH_LIMIT;
/**
 * Whether a known growth job is fixed: clearly under the limit, not just
 * under it on one run, so a job near the limit does not flip its entry in
 * and out of the list from run to run.
 */
const GROWTH_FIXED = 2.5;
const fixed = (g: { ratio: number; memoryRatio: number }) => g.ratio <= GROWTH_FIXED && g.memoryRatio <= GROWTH_FIXED;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const gc = () => (globalThis as { gc?: () => void }).gc?.();
const rssMB = () => process.memoryUsage.rss() / 2 ** 20;

/**
 * The process's peak resident memory while `f` runs, read every 2 ms by a
 * worker thread (the job itself holds the main thread), in MB above what
 * was resident when it started.
 */
const peak = new Float64Array(new SharedArrayBuffer(8));
let sampler: Worker | null = null;
async function memoryOf(f: () => Promise<unknown> | unknown): Promise<number> {
    sampler ??= new Worker(`const { workerData: b } = require('node:worker_threads'); const p = new Float64Array(b);
        setInterval(() => { const r = process.memoryUsage.rss() / 2 ** 20; if (r > p[0]) p[0] = r; }, 2);`, { eval: true, workerData: peak.buffer });
    gc();
    const base = rssMB();
    peak[0] = base;
    await f();
    const top = Math.max(peak[0], rssMB());
    return Math.max(0, top - base);
}

/** The fixed piece of kernel work the units are counted in. */
async function calibration(): Promise<number> {
    const once = async () => {
        const m = new Model(), o = new Model();
        await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 1 });
        await draw.cuboid(o, { base: { kind: 'rectangle', corners: [[0.5, 0.5, -1], [1.5, 0.5, -1], [1.5, 1.5, -1], [0.5, 1.5, -1]] }, height: 3 });
        const t = performance.now();
        for (let i = 0; i < 4; i++) {
            const c = new Model();
            await draw.cuboid(c, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 1 });
            await subtract(c, { other: o });
        }
        return performance.now() - t;
    };
    await once();
    const xs: number[] = [];
    for (let i = 0; i < 5; i++) xs.push(await once());
    return median(xs);
}

/** In the child: run one job and print its measure. */
async function child(which: string, index: number, n: number): Promise<void> {
    if (!process.env.BUDGETS_VERBOSE) for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = () => {};
    await loadKernel();
    const calMs = await calibration();
    const make: () => Promise<Action> = which === 'job' ? JOBS[index].make : () => GROWTH[index].make(n);
    const reps = which === 'job' ? REPS : GROWTH_REPS;
    // The untimed first run: code loaded and compiled, caches filled.
    await (await make())();
    const times: number[] = [], added: number[] = [];
    for (let i = 0; i < reps; i++) {
        const act = await make();
        gc();
        const t = performance.now();
        await act();
        times.push(performance.now() - t);
    }
    // Memory on runs of their own, so the sampler's wake-ups are not in the times.
    for (let i = 0; i < 2; i++) { const act = await make(); added.push(await memoryOf(act)); }
    const ms = median(times);
    const out: Measure = { ms, minMs: Math.min(...times), units: ms / calMs, addedMB: Math.max(...added), peakMB: process.resourceUsage().maxRSS / 1024, calMs };
    process.stdout.write(`@@budget ${JSON.stringify(out)}\n`);
    process.exit(0);
}

/** In the parent: run one job in a process of its own. */
function measure(which: 'job' | 'growth', index: number, n = 0): Promise<Measure> {
    return new Promise((resolve) => {
        const p = spawn(process.execPath, ['--expose-gc', '--max-old-space-size=8000', process.argv[1], '--child', which, String(index), String(n)], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        const fail = (error: string): Measure => ({ ms: NaN, minMs: NaN, units: NaN, addedMB: NaN, peakMB: NaN, calMs: NaN, error });
        const timer = setTimeout(() => { p.kill('SIGKILL'); resolve(fail(`ran past ${JOB_LIMIT_S} s`)); }, JOB_LIMIT_S * 1000);
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { err += d; });
        p.on('close', (code) => {
            clearTimeout(timer);
            const line = out.split('\n').find((l) => l.startsWith('@@budget '));
            if (line) resolve(JSON.parse(line.slice(9)));
            else {
                const lines = err.split('\n');
                const why = lines.find((l) => /^\w*Error\b/.test(l)) ?? lines.find((l) => /refused/.test(l)) ?? err.slice(-300);
                resolve(fail(`exit ${code}: ${why.trim().slice(0, 300)}`));
            }
        });
    });
}

const fmtMs = (ms: number) => (Number.isNaN(ms) ? '–' : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(ms < 10 ? 1 : 0)} ms`);
const fmtMB = (mb: number) => (Number.isNaN(mb) ? '–' : `${mb.toFixed(0)} MB`);

async function parent(): Promise<void> {
    const args = process.argv.slice(2);
    const onlyArg = args.includes('--only') ? (args[args.indexOf('--only') + 1] ?? '').split(',').filter(Boolean) : null;
    const only = onlyArg ? { test: (key: string) => onlyArg.some((part) => key.includes(part)) } : null;
    const check = args.includes('--check'), write = args.includes('--write');
    const budgets: Budgets = JSON.parse(readFileSync(BUDGETS, 'utf8').trim() || '{}');
    budgets.jobs ??= {}; budgets.growth ??= {}; budgets.knownGrowth ??= {};
    const problems: string[] = [];
    const rows: string[] = ['| Job | Time | Units | Budget | Memory added | Budget | |', '|---|---:|---:|---:|---:|---:|---|'];
    const measured: Record<string, Measure> = {};

    for (let i = 0; i < JOBS.length; i++) {
        const { key } = JOBS[i];
        if (only && !only.test(key)) continue;
        const m = await measure('job', i);
        measured[key] = m;
        const b = budgets.jobs[key];
        let mark = '';
        if (m.error) { mark = `✗ ${m.error}`; problems.push(`${key}: ${m.error}`); }
        else if (!b) { mark = 'no budget'; if (!write) problems.push(`${key}: no budget yet (run --write)`); }
        else {
            if (m.units > b.units * TIME_SLACK && m.ms > b.ms + TIME_FLOOR_MS) { mark += `✗ time ${(m.units / b.units).toFixed(1)}× `; problems.push(`${key}: ${(m.units / b.units).toFixed(1)}× its time budget (${fmtMs(m.ms)})`); }
            if (m.addedMB > b.addedMB * MEMORY_SLACK + MEMORY_FLOOR_MB) { mark += `✗ memory ${fmtMB(m.addedMB)}`; problems.push(`${key}: ${fmtMB(m.addedMB)} of memory, budget ${fmtMB(b.addedMB * MEMORY_SLACK + MEMORY_FLOOR_MB)}`); }
        }
        const timeBudget = b ? (b.units * TIME_SLACK).toFixed(2) : '–';
        const memBudget = b ? fmtMB(b.addedMB * MEMORY_SLACK + MEMORY_FLOOR_MB) : '–';
        rows.push(`| ${key} | ${fmtMs(m.ms)} | ${Number.isNaN(m.units) ? '–' : m.units.toFixed(2)} | ${timeBudget} | ${fmtMB(m.addedMB)} | ${memBudget} | ${mark} |`);
        process.stderr.write(`${key}: ${fmtMs(m.ms)}, ${fmtMB(m.addedMB)} ${mark}\n`);
    }

    const growthRows: string[] = ['| Growth job | n | 2n | Time ratio | Memory ratio | |', '|---|---:|---:|---:|---:|---|'];
    const grown: Record<string, { ratio: number; memoryRatio: number; ms: [number, number] }> = {};
    for (let i = 0; i < GROWTH.length; i++) {
        const g = GROWTH[i];
        const key = g.key.replace('{n}', 'n');
        if (only && !only.test(key)) continue;
        const a = await measure('growth', i, g.n);
        const b = a.error ? a : await measure('growth', i, 2 * g.n);
        // The fastest run at each size: noise only ever adds time.
        const ratio = b.minMs / a.minMs;
        const memoryRatio = b.addedMB > MEMORY_FLOOR_MB ? b.addedMB / Math.max(a.addedMB, 1) : 1;
        const known = budgets.knownGrowth[key];
        let mark = '';
        if (a.error || b.error) { mark = `✗ ${a.error ?? b.error}`; problems.push(`${key}: ${a.error ?? b.error}`); }
        else {
            grown[key] = { ratio: +ratio.toFixed(2), memoryRatio: +memoryRatio.toFixed(2), ms: [Math.round(a.minMs), Math.round(b.minMs)] };
            // overLimit reads the rounded record, so --check and --write judge the same numbers.
            const over = overLimit(grown[key]);
            if (over && known) mark = `known: ${known}`;
            else if (over) { mark = `✗ grows faster than the input`; problems.push(`${key}: twice the input takes ${ratio.toFixed(1)}× as long, ${memoryRatio.toFixed(1)}× the memory`); }
            else if (known && !fixed(grown[key])) mark = `known: ${known} (under the limit on this run)`;
            else if (known) { mark = '✗ back under the limit: remove it from knownGrowth'; if (!write) problems.push(`${key}: listed in knownGrowth but now ${ratio.toFixed(1)}×; remove the entry (--write does)`); }
        }
        growthRows.push(`| ${g.key.replace('{n}', 'n')} | ${g.n}: ${fmtMs(a.minMs)} | ${2 * g.n}: ${fmtMs(b.minMs)} | ${Number.isNaN(ratio) ? '–' : ratio.toFixed(2)} | ${memoryRatio.toFixed(2)} | ${mark} |`);
        process.stderr.write(`${key}: ${fmtMs(a.minMs)} -> ${fmtMs(b.minMs)} (${ratio.toFixed(2)}x) ${mark}\n`);
    }

    if (!only) {
        for (const key of Object.keys(budgets.jobs)) if (!JOBS.some((j) => j.key === key)) problems.push(`${key}: a budget with no job (run --write)`);
    }

    const cal = Object.values(measured).map((m) => m.calMs).filter((x) => !Number.isNaN(x));
    const report = [
        `## Time and memory budgets`,
        '',
        `${problems.length ? `${problems.length} problem(s).` : 'Every job is within its budget.'} Time is the median of ${REPS} runs (growth: the fastest of ${GROWTH_REPS}); a unit is ${cal.length ? fmtMs(median(cal)) : '–'} on this machine, the time of a fixed box-and-subtract. Memory is how far resident memory rose above its level at the start while the job ran.`,
        '',
        ...rows,
        '',
        `Growth: twice the input may take at most ${GROWTH_LIMIT}× as long.`,
        '',
        ...growthRows,
        '',
        ...(problems.length ? ['### Problems', '', ...problems.map((p) => `- ${p}`), ''] : []),
    ].join('\n');
    process.stdout.write(report + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n');
    if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ jobs: measured, growth: grown }, null, 2));

    if (write) {
        const jobs: Budgets['jobs'] = only ? { ...budgets.jobs } : {};
        for (const [key, m] of Object.entries(measured)) {
            if (!m.error) jobs[key] = { units: +m.units.toFixed(3), ms: +m.ms.toFixed(1), addedMB: Math.round(m.addedMB) };
            else if (budgets.jobs[key]) jobs[key] = budgets.jobs[key];
        }
        const growth: Budgets['growth'] = only ? { ...budgets.growth, ...grown } : grown;
        const knownGrowth: Budgets['knownGrowth'] = {};
        for (const [key, issue] of Object.entries(budgets.knownGrowth)) {
            const g = grown[key];
            if (!g || !fixed(g)) knownGrowth[key] = issue;
        }
        const out: Budgets = {
            about: 'Budgets for scripts/perf/budgets.ts: each job\'s time in calibration units and in ms, and how much it raised peak memory, as last recorded with --write. growth is for reading only; knownGrowth lists the growth jobs allowed past the limit, each with the issue that owns it, and only shrinks.',
            machine: `${process.platform}, ${(await import('node:os')).cpus()[0]?.model ?? ''}, Node ${process.version}`,
            jobs, growth, knownGrowth,
        };
        writeFileSync(BUDGETS, JSON.stringify(out, null, 4) + '\n');
        process.stderr.write(`wrote ${BUDGETS}\n`);
    }
    if (check && problems.length) process.exit(1);
}

const argv = process.argv.slice(2);
if (argv[0] === '--child') await child(argv[1], Number(argv[2]), Number(argv[3]));
else await parent();
