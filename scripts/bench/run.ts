/**
 * Plain-word cases with answers no kernel chose, as a regression record.
 *
 * The cases are brep-bench's (github.com/bmander/brep-bench, `cases/`,
 * MIT OR Apache-2.0), read from the checkout `npm run step:measure` keeps at
 * its pinned commit: each describes a solid in words and gives its volume
 * and area in closed form, or as the value two independent kernels agree on.
 * Each case we build has one file, `scripts/bench/cases/<category>/<name>.ts`,
 * written as a caller of the kernel would write it. It builds the solid,
 * which is written as STEP with the kernel's writer and measured by the same
 * independent reader (`harness/mass`); it passes when the file holds a closed
 * solid, right side out, whose volume and area (and centroid, where the case
 * gives one) are within the case's tolerance (1e-6, relative) of its answer.
 *
 * Outcomes: `pass`, `refused` (the file throws {@link Refused}, or a verb
 * declines), `wrong` (built, but the file fails a condition), `crashed`.
 * Cases with no file are not run. Each run is compared with
 * `test-models/bench/record.json`: a case that passed and no longer does
 * turns the run red. `BENCH_WRITE=1` rewrites the record. Each case runs in
 * a process of its own with a `BENCH_HEAP_MB` (default 8192) heap.
 *
 *   npm run bench                     (after `npm run step:measure` has fetched the cases)
 *   BENCH_ONLY=primitives/box,boolean/tube npm run bench
 *
 * Nothing here compares kernels: the answers come from the cases.
 * @internal
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadKernel } from '@commonplace-technologies/kernel';
import { setMeshPostconditionGate } from '../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { writeStep } from '@commonplace-technologies/kernel-step';
import { BREP_BENCH_COMMIT } from '../step-measure.mjs';
import { Refused } from './refuse';
import { computeMassProperties } from '../../packages/kernel/src/core/kernelApi';
import { modelOf } from '../../packages/kernel/src/core/Model';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

const ROOT = resolve(import.meta.dirname, '../..');
const CACHE = process.env.STEP_MEASURE_CACHE ?? join(homedir(), '.cache', 'kernel-step-measure');
const BENCH = join(CACHE, BREP_BENCH_COMMIT);
const MASS = join(BENCH, 'harness', 'mass', 'target', 'release', 'mass');
const IMPLS = join(ROOT, 'scripts', 'bench', 'cases');
const RECORD = join(ROOT, 'test-models', 'bench', 'record.json');
/** `mass` answers in millimeters; a model written in meters reads a thousand times larger. */
const MM = 1000;

type Outcome = 'pass' | 'refused' | 'wrong' | 'crashed';
interface Result { outcome: Outcome; reason?: string; volume?: number; area?: number; seconds: number }

interface Case { id: string; volume?: number; area?: number; centroid?: [number, number, number]; tolerance: number; settled: boolean }

/** The few header keys grading reads, from a case's TOML header. */
function readCase(id: string): Case {
    const text = readFileSync(join(BENCH, 'cases', `${id}.md`), 'utf8');
    const header = text.split(/^\+\+\+$/m)[1] ?? '';
    const tables: Record<string, Record<string, string>> = { '': {} };
    let at = '';
    for (const line of header.split('\n')) {
        const t = line.match(/^\[([^\]]+)\]\s*$/);
        if (t) { at = t[1]; tables[at] = {}; continue; }
        const kv = line.match(/^(\w+)\s*=\s*(.+)$/);
        if (kv) tables[at][kv[1]] = kv[2].trim();
    }
    const num = (s?: string) => (s === undefined ? undefined : Number(s));
    const vec = (s?: string) => (s ? (JSON.parse(s) as [number, number, number]) : undefined);
    return {
        id,
        volume: num(tables.volume?.value),
        area: num(tables.area?.value),
        centroid: vec(tables.centroid?.value),
        tolerance: num(tables[''].tolerance) ?? 1e-6,
        settled: tables[''].settled !== 'false',
    };
}

interface Measured { volume?: number; area?: number; centroid?: [number, number, number]; solids?: number; invalid?: string; error?: string }

function measure(file: string): Measured {
    const p = spawnSync(MASS, [file], { encoding: 'utf8', timeout: 60_000 });
    const lines = (p.stdout ?? '').trim().split('\n').filter((l) => l.startsWith('{'));
    if (lines.length === 0) return { error: `not measured (${p.status ?? p.signal})` };
    return JSON.parse(lines[lines.length - 1]) as Measured;
}

const rel = (got: number, want: number) => Math.abs(got - want) / Math.max(Math.abs(want), 1e-300);

function grade(c: Case, m: Measured): Result['outcome'] | string {
    if (m.invalid) return `holds no solid: ${m.invalid}`;
    if (m.error) return m.error;
    if (!m.solids || m.volume === undefined || m.area === undefined) return 'no solid in the file';
    if (m.volume <= 0) return 'inside out';
    const v = m.volume / MM ** 3, a = m.area / MM ** 2;
    if (!c.settled || c.volume === undefined || c.area === undefined) return 'pass';
    if (rel(v, c.volume) > c.tolerance) return `volume ${v} (want ${c.volume})`;
    if (rel(a, c.area) > c.tolerance) return `area ${a} (want ${c.area})`;
    if (c.centroid && m.centroid) {
        const size = Math.cbrt(c.volume);
        const off = Math.hypot(...m.centroid.map((x, i) => x / MM - c.centroid![i]));
        if (off / size > c.tolerance) return `centroid ${m.centroid.map((x) => x / MM)} (want ${c.centroid})`;
    }
    return 'pass';
}

function implementations(): string[] {
    const ids: string[] = [];
    for (const cat of readdirSync(IMPLS, { withFileTypes: true })) {
        if (!cat.isDirectory()) continue;
        for (const f of readdirSync(join(IMPLS, cat.name))) if (f.endsWith('.ts')) ids.push(`${cat.name}/${f.slice(0, -3)}`);
    }
    return ids.sort();
}

async function runCase(id: string, dir: string): Promise<Result> {
    const c = readCase(id);
    const t0 = performance.now();
    let mesh: HalfEdgeMesh;
    try {
        const mod = (await import(pathToFileURL(join(IMPLS, `${id}.ts`)).href)) as { default: () => Promise<HalfEdgeMesh> };
        mesh = await mod.default();
    } catch (e) {
        const seconds = (performance.now() - t0) / 1000;
        if (e instanceof Refused) return { outcome: 'refused', reason: e.message, seconds };
        return { outcome: 'crashed', reason: String((e as Error)?.stack ?? e).split('\n').slice(0, 3).join(' | '), seconds };
    }
    let text: string;
    try {
        text = writeStep([{ model: modelOf(mesh) }], { name: id, units: 'm', timestamp: new Date(0) }).text;
    } catch (e) {
        return { outcome: 'refused', reason: `STEP writer: ${(e as Error).message}`, seconds: (performance.now() - t0) / 1000 };
    }
    const seconds = (performance.now() - t0) / 1000;
    const file = join(dir, `${id.replace('/', '__')}.step`);
    writeFileSync(file, text);
    const m = measure(file);
    const g = grade(c, m);
    const own = computeMassProperties(mesh);
    const base = { volume: m.volume !== undefined ? m.volume / MM ** 3 : own.volume ?? undefined, area: m.area !== undefined ? m.area / MM ** 2 : own.area, seconds };
    return g === 'pass' ? { outcome: 'pass', ...base } : { outcome: 'wrong', reason: g, ...base };
}

/** The heap each case's own process may use, in MB: the largest cases (62 Booleans on a ball) need several GB. */
const CASE_HEAP_MB = Number(process.env.BENCH_HEAP_MB ?? 8192);

/**
 * `id` run in a process of its own, so one case's memory never carries
 * into the next and a case that runs out of memory is a crash, not the end
 * of the run.
 */
function runCaseApart(id: string, dir: string): Result {
    const t0 = performance.now();
    const child = spawnSync(
        process.execPath,
        [...process.execArgv, `--max-old-space-size=${CASE_HEAP_MB}`, process.argv[1]],
        { env: { ...process.env, BENCH_CASE: id, BENCH_DIR: dir }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    const line = child.stdout?.split('\n').find((l) => l.startsWith('@@case '));
    if (line) return JSON.parse(line.slice('@@case '.length)) as Result;
    const why = child.signal ? `killed by ${child.signal}` : `exited ${child.status}`;
    const tail = (child.stderr ?? '').split('\n').filter((l) => /error/i.test(l)).slice(0, 2).join(' | ');
    return { outcome: 'crashed', reason: `case process ${why}${tail ? `: ${tail}` : ''}`, seconds: (performance.now() - t0) / 1000 };
}

async function runOne(id: string, dir: string): Promise<void> {
    await loadKernel();
    setMeshPostconditionGate(true);
    console.log(`@@case ${JSON.stringify(await runCase(id, dir))}`);
}

async function main(): Promise<void> {
    if (!existsSync(MASS)) throw new Error(`no measurer at ${relative(ROOT, MASS)}: run \`npm run step:measure\` first`);
    const only = process.env.BENCH_ONLY?.split(',').filter(Boolean);
    const ids = implementations().filter((id) => !only || only.includes(id));
    const dir = mkdtempSync(join(tmpdir(), 'bench-'));
    const record: Record<string, Outcome> = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')) : {};
    const results: Record<string, Result> = {};
    const regressed: string[] = [], improved: string[] = [];
    for (const id of ids) {
        const r = runCaseApart(id, dir);
        results[id] = r;
        const was = record[id];
        if (was === 'pass' && r.outcome !== 'pass') regressed.push(id);
        if (was !== undefined && was !== 'pass' && r.outcome === 'pass') improved.push(id);
        console.log(`@@bench ${JSON.stringify({ id, ...r })}`);
    }
    const tally: Record<string, number> = {};
    for (const r of Object.values(results)) tally[r.outcome] = (tally[r.outcome] ?? 0) + 1;
    console.log(`\n${ids.length} cases: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    if (improved.length) console.log(`improved: ${improved.join(', ')}`);
    if (process.env.BENCH_WRITE) {
        const next = { ...record };
        for (const [id, r] of Object.entries(results)) next[id] = r.outcome;
        writeFileSync(RECORD, `${JSON.stringify(Object.fromEntries(Object.entries(next).sort()), null, 2)}\n`);
        console.log(`record written: ${relative(ROOT, RECORD)}`);
    } else if (regressed.length) {
        console.log(`REGRESSED (passed in the record): ${regressed.join(', ')}`);
        process.exitCode = 1;
    }
}

if (process.env.BENCH_CASE) await runOne(process.env.BENCH_CASE, process.env.BENCH_DIR ?? mkdtempSync(join(tmpdir(), 'bench-')));
else await main();
