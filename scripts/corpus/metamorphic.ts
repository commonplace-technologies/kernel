/**
 * Metamorphic checks on the corpus's two-solid Boolean cases: relations a
 * right kernel must keep between its own results, so they need no outside
 * reference (OpenCASCADE's volumes are not read here).
 *
 *   inclusion-exclusion  V(A∪B) + V(A∩B) = V(A) + V(B),  V(A−B) = V(A) − V(A∩B),  V(B−A) = V(B) − V(A∩B)
 *   order                A∪B and B∪A, A∩B and B∩A: the same outcome and volume
 *   motion               the four Booleans of A and B moved by one rigid motion (a random turn, then a shift of
 *                        `MM_SHIFT` × the pair's box diagonal): the same outcomes, volumes and areas
 *
 * An outcome is a volume, `empty`, a refusal code, `invalid` (the validator
 * refused the result), or `threw`. A relation breaks when the outcomes
 * differ in kind (one side refuses, the other answers), or when volumes
 * differ by more than `MM_REL` (default 1e-6) of the operands' volume; a
 * result made by the fallback engine or with faceted curved faces is held
 * to `MM_REL_FACETED` (default 1e-3).
 *
 *   node --import tsx scripts/corpus/metamorphic.ts [suite]     (default occt-boolean)
 *   CORPUS_ONLY=<id>,…  MM_SHARD=<i>/<n>  MM_SEED=<n>  MM_SHIFT=<k>  MM_OUT=<file.jsonl>
 *
 * Prints one JSON line a case (`@@mm {…}`), and a tally at the end.
 * @internal
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from 'three';
import {
    draw,
    intersect,
    loadKernel,
    move,
    subtract,
    unite,
    validate,
} from '@commonplace-technologies/kernel';
import { setMeshPostconditionGate } from '../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { readStep } from '@commonplace-technologies/kernel-step';
import type { Entry, Manifest } from './measure';
import { replayDeepcad } from './deepcad';
import { computeMassProperties, kernelTessellation, meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../packages/kernel/src/core/half-edge/KernelQuery';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

const env = process.env;
const ROOT = resolve(import.meta.dirname, '../..');
const suite = process.argv[2] ?? 'occt-boolean';
const manifest = JSON.parse(readFileSync(join(ROOT, 'test-models/corpus', suite, 'manifest.json'), 'utf8')) as Manifest;
const cache = join(resolve(env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus')), suite);
const REL = Number(env.MM_REL) || 1e-6;
const REL_FACETED = Number(env.MM_REL_FACETED) || 1e-3;
const SHIFT = env.MM_SHIFT !== undefined ? Number(env.MM_SHIFT) : 10;

/** A small seeded generator (mulberry32), so a run replays. */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Outcome =
    | { kind: 'solid'; volume: number; area: number; shells: number; engine?: string; faceted: number }
    | { kind: 'empty' }
    | { kind: 'refused'; code: string }
    | { kind: 'invalid'; rule: string }
    | { kind: 'threw'; message: string };

const OPS = { union: unite, ab: subtract, ba: subtract, common: intersect } as const;
type Op = keyof typeof OPS;

async function booleanOf(a: HalfEdgeMesh, b: HalfEdgeMesh, op: Op): Promise<Outcome> {
    const [x, y] = op === 'ba' ? [b.clone(), a] : [a.clone(), b];
    try {
        const r = await OPS[op](meshVerbContext(x), { other: y });
        if (!r.ok) return r.error?.code === 'disjoint' || r.error?.code === 'empty-result' ? { kind: 'empty' } : { kind: 'refused', code: r.error?.code ?? 'unknown' };
        if (x.faces.size === 0) return { kind: 'empty' };
        const problems = validate(x, { expectClosed: true }).problems;
        if (problems.length) return { kind: 'invalid', rule: problems[0].message.split(':')[0] };
        const m = computeMassProperties(x);
        const shells = m.shells.filter((s) => s.closed).length;
        return { kind: 'solid', volume: m.volume ?? NaN, area: m.shells.reduce((s, sh) => s + sh.area, 0), shells, engine: r.value?.engine, faceted: r.value?.faceted ?? 0 };
    } catch (error) {
        return { kind: 'threw', message: String(error instanceof Error ? error.message : error).split('\n')[0] };
    }
}

const vol = (o: Outcome) => (o.kind === 'solid' ? o.volume : o.kind === 'empty' ? 0 : null);
const loose = (...os: Outcome[]) => os.some((o) => o.kind === 'solid' && (o.engine === 'bsp' || o.engine === 'refitted' || o.faceted > 0));
const show = (o: Outcome) => (o.kind === 'solid' ? `${o.volume.toPrecision(9)}${o.engine === 'bsp' || o.engine === 'refitted' ? ` (${o.engine})` : ''}${o.faceted ? ` (${o.faceted} faceted)` : ''}` : o.kind === 'empty' ? 'empty' : o.kind === 'refused' ? `refused ${o.code}` : o.kind === 'invalid' ? `invalid ${o.rule}` : `threw ${o.message}`);
const kindOf = (o: Outcome) => (o.kind === 'refused' ? `refused ${o.code}` : o.kind === 'invalid' ? 'invalid' : o.kind === 'threw' ? 'threw' : 'answered');

interface Break { relation: string; detail: string }

/**
 * The case's tolerance band: the volume a surface moved by the linear
 * tolerance (1e-6 of the pair's box diagonal) sweeps over both operands'
 * area. A break inside it is a measure-level disagreement; past it, the
 * result's geometry differs by more than the kernel's tolerance.
 */
let band = 0;
const graded = (diff: number) => (Math.abs(diff) <= band ? ' [inside the tolerance band]' : ' [past the tolerance band]');

/** Two outcomes that should be the same (`scale` = expected ratio of volumes, 1 for none). */
function same(relation: string, p: Outcome, q: Outcome, size: number, out: Break[]): void {
    const kp = kindOf(p), kq = kindOf(q);
    if (kp !== kq) { out.push({ relation, detail: `${show(p)} vs ${show(q)}` }); return; }
    const vp = vol(p), vq = vol(q);
    if (vp === null || vq === null) return;
    const tol = (loose(p, q) ? REL_FACETED : REL) * size;
    if (Math.abs(vp - vq) > tol) out.push({ relation, detail: `volume ${show(p)} vs ${show(q)}${graded(vp - vq)}` });
    if (p.kind === 'solid' && q.kind === 'solid' && p.shells !== q.shells) out.push({ relation, detail: `${p.shells} shells vs ${q.shells}` });
}

/** A sum that should be zero: `terms` as [sign, outcome]. */
function sums(relation: string, terms: [number, Outcome | number][], size: number, out: Break[]): void {
    let s = 0;
    const os: Outcome[] = [];
    for (const [sign, t] of terms) {
        if (typeof t === 'number') { s += sign * t; continue; }
        const v = vol(t);
        if (v === null) return; // a refusal is not a volume; the kind checks report it
        os.push(t);
        s += sign * v;
    }
    const tol = (loose(...os) ? REL_FACETED : REL) * size;
    if (Math.abs(s) > tol) out.push({ relation, detail: `off by ${s.toPrecision(3)} (${(Math.abs(s) / size).toExponential(2)} of the operands' volume): ${terms.map(([g, t]) => `${g > 0 ? '+' : '−'}${typeof t === 'number' ? t.toPrecision(9) : show(t)}`).join(' ')}${graded(s)}` });
}


/**
 * The two solids a case's Booleans run on: a file's two solids, or its
 * first solid and the box the corpus's `subtract-box` step cuts it with
 * (0.4 of its extent, a little off its center). A string says why a case
 * is left out.
 */
async function pairOf(entry: Entry): Promise<[HalfEdgeMesh, HalfEdgeMesh] | string> {
    let solids: HalfEdgeMesh[];
    if (entry.kind === 'deepcad') {
        const r = await replayDeepcad(JSON.parse(readFileSync(join(cache, entry.file), 'utf8')), entry.scale ?? 1);
        if (r.failures.length) return `build: ${r.failures[0]}`;
        solids = r.solids;
    } else {
        const read = await readStep(new Uint8Array(readFileSync(join(cache, entry.file))));
        if (!read.ok) return `read: ${read.error.code}`;
        solids = [];
        for (const body of read.bodies.filter((x) => !x.open)) {
            const placed = read.placements.filter((p) => p.bodyId === body.id);
            for (const p of placed.length ? placed : [null]) {
                const mesh = placed.length > 1 ? meshOf(body.model).clone() : meshOf(body.model);
                const matrix = p ? new Matrix4().fromArray(p.matrix) : null;
                if (matrix && !matrix.equals(new Matrix4()) && !(await move(meshVerbContext(mesh), { matrix })).ok) return 'placing a body refused';
                solids.push(mesh);
            }
        }
    }
    const steps = entry.steps ?? manifest.steps;
    if (steps.some((s) => s.op === 'boolean')) return solids.length === 2 ? [solids[0], solids[1]] : `${solids.length} solids`;
    if (solids.length === 0) return 'no solid';
    const host = solids[0];
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of host.vertices.values()) { lo.min(v.position as Vector3); hi.max(v.position as Vector3); }
    // A curved face bulges past its vertices (a cylinder's seam is one line): its triangles hold the box too.
    const tris = kernelTessellation(host).selectedFaceTriangles(new Set(kernelQuery(host).faceIds()));
    if (tris) for (let i = 0; i + 2 < tris.length; i += 3) { const p = new Vector3(tris[i], tris[i + 1], tris[i + 2]); lo.min(p); hi.max(p); }
    const ext = hi.clone().sub(lo), c = lo.clone().add(hi).multiplyScalar(0.5).addScaledVector(ext, 0.0137);
    const a = c.clone().addScaledVector(ext, -0.2), b = c.clone().addScaledVector(ext, 0.2);
    const cutter = new HalfEdgeMesh();
    const drawn = await draw.cuboid(meshVerbContext(cutter), {
        base: { kind: 'rectangle', corners: [[a.x, a.y, a.z], [b.x, a.y, a.z], [b.x, b.y, a.z], [a.x, b.y, a.z]] },
        height: b.z - a.z,
    });
    return drawn.ok ? [host, cutter] : `cutter: ${drawn.error?.code}`;
}

async function runCase(entry: Entry, seed: number): Promise<{ id: string; status: string; breaks?: Break[]; detail?: string; ms: number }> {
    const id = entry.id;
    const start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    const pair = await pairOf(entry);
    if (typeof pair === 'string') return { id, status: 'skipped', detail: pair, ms: ms() };
    const solids = pair;
    const [a, b] = solids;
    const va = computeMassProperties(a).volume ?? 0, vb = computeMassProperties(b).volume ?? 0;
    const size = Math.max(Math.abs(va) + Math.abs(vb), Number.MIN_VALUE);
    const breaks: Break[] = [];
    const areaOf = (m: HalfEdgeMesh) => computeMassProperties(m).shells.reduce((t, sh) => t + sh.area, 0);
    const blo = new Vector3(Infinity, Infinity, Infinity), bhi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const m of [a, b]) for (const v of m.vertices.values()) { blo.min(v.position as Vector3); bhi.max(v.position as Vector3); }
    band = 1e-6 * bhi.distanceTo(blo) * (areaOf(a) + areaOf(b));

    const base = {} as Record<Op, Outcome>;
    for (const op of Object.keys(OPS) as Op[]) base[op] = await booleanOf(a, b, op);

    sums('inclusion-exclusion: A∪B + A∩B = A + B', [[1, base.union], [1, base.common], [-1, va], [-1, vb]], size, breaks);
    sums('inclusion-exclusion: A−B = A − A∩B', [[1, base.ab], [-1, va], [1, base.common]], size, breaks);
    sums('inclusion-exclusion: B−A = B − A∩B', [[1, base.ba], [-1, vb], [1, base.common]], size, breaks);
    sums('inclusion-exclusion: A∪B = (A−B) + (B−A) + A∩B', [[1, base.union], [-1, base.ab], [-1, base.ba], [-1, base.common]], size, breaks);

    same('order: A∪B vs B∪A', base.union, await booleanOf(b, a, 'union'), size, breaks);
    same('order: A∩B vs B∩A', base.common, await booleanOf(b, a, 'common'), size, breaks);

    // One rigid motion of the pair: a random turn about the pair's center, then a shift.
    const r = rng(seed);
    const q = new Quaternion(r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    const box = [a, b].flatMap((m) => [...m.vertices.values()].map((v) => v.position));
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of box) { lo.min(p as Vector3); hi.max(p as Vector3); }
    const center = lo.clone().add(hi).multiplyScalar(0.5);
    const diag = hi.distanceTo(lo);
    const dir = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    const matrix = new Matrix4().makeTranslation(center.x, center.y, center.z)
        .multiply(new Matrix4().makeTranslation(dir.x * SHIFT * diag, dir.y * SHIFT * diag, dir.z * SHIFT * diag))
        .multiply(new Matrix4().makeRotationFromQuaternion(q))
        .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
    const [ma, mb] = [a.clone(), b.clone()];
    for (const m of [ma, mb]) {
        const moved = await move(meshVerbContext(m), { matrix });
        if (!moved.ok) { breaks.push({ relation: 'motion', detail: `move refused: ${moved.error?.code}` }); return { id, status: 'broken', breaks, ms: ms() }; }
    }
    for (const op of Object.keys(OPS) as Op[]) same(`motion: ${op}`, base[op], await booleanOf(ma, mb, op), size, breaks);

    return { id, status: breaks.length ? 'broken' : 'kept', ...(breaks.length ? { breaks } : {}), ms: ms() };
}

/** A case's motion seed: from its id and the run's seed, so `CORPUS_ONLY` replays the same motion. */
function seedOf(id: string, seed: number): number {
    let h = 2166136261 ^ seed;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    return h >>> 0;
}

async function main(): Promise<void> {
    for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = () => {};
    setMeshPostconditionGate(true);
    await loadKernel();
    const only = env.CORPUS_ONLY ? new Set(env.CORPUS_ONLY.split(',')) : null;
    let entries = manifest.entries.filter((e) => (!only || only.has(e.id)) && (e.steps ?? manifest.steps).some((s) => s.op === 'boolean' || s.op === 'subtract-box'));
    if (env.MM_SHARD) {
        const [i, n] = env.MM_SHARD.split('/').map(Number);
        entries = entries.filter((_, k) => k % n === i - 1);
    }
    const seed = Number(env.MM_SEED) || 1;
    const tally: Record<string, number> = {};
    for (const e of entries) {
        if (!existsSync(join(cache, e.file))) { tally.missing = (tally.missing ?? 0) + 1; continue; }
        let out;
        try {
            out = await runCase(e, seedOf(e.id, seed));
        } catch (error) {
            out = { id: e.id, status: 'threw', detail: String(error instanceof Error ? error.message : error).split('\n')[0], ms: 0 };
        }
        tally[out.status] = (tally[out.status] ?? 0) + 1;
        const line = JSON.stringify(out);
        process.stdout.write(`@@mm ${line}\n`);
        if (env.MM_OUT) appendFileSync(env.MM_OUT, `${line}\n`);
    }
    process.stdout.write(`@@mm-tally ${JSON.stringify(tally)}\n`);
}

void main();
