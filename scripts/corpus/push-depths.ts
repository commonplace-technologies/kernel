/**
 * Push depths: faces of corpus solids pushed in and out to several depths,
 * each push on a fresh copy, and the volumes held to what a right push
 * keeps between its own results, so no outside reference is needed:
 *
 *   V(t) is continuous    the volume a push moves changes at the rate of the moved face's area (dV/dt = ±A(t));
 *                         a face that changes shape (a push breaking through a wall takes part of it away at
 *                         once) bends the curve, but nothing makes it jump
 *
 * A step between two depths is suspect when its volume moves the wrong way
 * (a deeper push in that leaves more), when its slope misses both of its
 * neighbors' by more than SUSPECT, or, where the moved face's area is
 * known at both ends, when it misses the trapezoid of the two areas. A
 * suspect step is halved PD_HALVINGS times toward the half that moves more:
 * a bend shrinks with the step, a jump keeps its size. A step whose change
 * keeps more than 0.3 of its size, and more than twice the fastest rate
 * beside it could move over the last halving's width (a bend that sits
 * almost on a sampled depth keeps its change), is a `jump`: one of the two
 * volumes is wrong. The other flags (`rate`, `wrong-way` that shrinks) are leads only:
 * the moved face's area is often unknown, and a freeform face moves by a
 * rigid shift, whose rate is not its area.
 *
 *   node --import tsx scripts/corpus/push-depths.ts <suite>
 *   CORPUS_ONLY=<id>,…  PD_SHARD=<i>/<n> (every n-th part from the i-th)  PD_SKIP=<id>,…
 *   PD_SOLIDS=<solids a part, default 3>  PD_FACES=<faces a solid, default 4: curved and flat in turn>
 *   PD_FACE_OFFSET=<k: start each face list k faces in>  PD_FACE=<solid.face,… to replay only those>
 *   PD_FACE_INDEX=<n,…: faces by their index in faceIds() instead>  PD_SIGN=<1 or -1: one way only>
 *   PD_DEPTHS=<steps, default 10>  PD_REACH=<fraction of the box diagonal, default 0.1>  PD_T_MAX=<the reach itself>
 *   PD_HALVINGS=<default 7>  PD_CASE_SECONDS=<start no new face past this, default 900>
 *   PD_FIRST_ABOVE=<n: leave out a first solid of n faces or fewer>  PD_OUT=<file.jsonl>
 *
 * Prints one JSON line a face and sign (`@@pd {…}`) and one a part
 * (`case-done`). scripts/corpus/push-depths-run.mjs runs it a part a
 * process; push-depths-report.mjs reads the lines.
 * @internal
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Matrix4 } from 'three';
import { loadKernel, move, offset, validate } from '@commonplace-technologies/kernel';
import { setMeshPostconditionGate } from '../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { readStep } from '@commonplace-technologies/kernel-step';
import { readStl } from '@commonplace-technologies/kernel-stl';
import type { Entry, Manifest } from './measure';
import { replayDeepcad } from './deepcad';
import { computeMassProperties, kernelTessellation, meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../packages/kernel/src/core/half-edge/KernelQuery';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { computeFaceSurfaceArea } from '../../packages/kernel/src/core/half-edge/FaceArea';
import type { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

const env = process.env;
const ROOT = resolve(import.meta.dirname, '../..');
const suite = process.argv[2] ?? 'nist';
const manifest = JSON.parse(readFileSync(join(ROOT, 'test-models/corpus', suite, 'manifest.json'), 'utf8')) as Manifest;
const cache = join(resolve(env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus')), suite);
const FACES = Number(env.PD_FACES) || 4;
const SOLIDS = Number(env.PD_SOLIDS) || 3;
const DEPTHS = Number(env.PD_DEPTHS) || 10;
const REACH = Number(env.PD_REACH) || 0.1;
const HALVINGS = Number(env.PD_HALVINGS) || 7;
const CASE_MS = 1000 * (Number(env.PD_CASE_SECONDS) || 900);
const FACE_OFFSET = Number(env.PD_FACE_OFFSET) || 0;
const onlyFaces = env.PD_FACE ? new Set(env.PD_FACE.split(',')) : null;

async function solidsOf(entry: Entry): Promise<HalfEdgeMesh[] | string> {
    const path = join(cache, entry.file);
    if (entry.kind === 'deepcad') {
        const r = await replayDeepcad(JSON.parse(readFileSync(path, 'utf8')), entry.scale ?? 1);
        return r.failures.length && !r.solids.length ? `build: ${r.failures[0]}` : r.solids;
    }
    if (entry.kind === 'stl') {
        const read = await readStl(new Uint8Array(readFileSync(path)));
        if (!read.ok) return `read: ${read.error.code}`;
        return read.bodies.filter((b) => !b.open).map((b) => meshOf(b.model));
    }
    const read = await readStep(new Uint8Array(readFileSync(path)));
    if (!read.ok) return `read: ${read.error.code}`;
    const out: HalfEdgeMesh[] = [];
    for (const body of read.bodies.filter((x) => !x.open)) {
        const placed = read.placements.filter((p) => p.bodyId === body.id);
        for (const p of placed.length ? placed : [null]) {
            const mesh = placed.length > 1 ? meshOf(body.model).clone() : meshOf(body.model);
            const matrix = p ? new Matrix4().fromArray(p.matrix) : null;
            if (matrix && !matrix.equals(new Matrix4()) && !(await move(meshVerbContext(mesh), { matrix })).ok) return 'placing a body refused';
            out.push(mesh);
        }
    }
    return out;
}

function diagonalOf(mesh: HalfEdgeMesh): number {
    const q = kernelQuery(mesh);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const add = (x: number, y: number, z: number) => { [x, y, z].forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); }); };
    for (const id of q.vertexIds()) add(...(q.position(id)! as [number, number, number]));
    const tris = kernelTessellation(mesh).selectedFaceTriangles(new Set(q.faceIds()));
    if (tris) for (let i = 0; i + 2 < tris.length; i += 3) add(tris[i], tris[i + 1], tris[i + 2]);
    return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/** One push's outcome: the volume and the moved faces' area, or why there is none. */
type Point = { t: number; v: number; a: number; ms: number } | { t: number; refused: string; ms: number };

async function pushTo(mesh: HalfEdgeMesh, faceId: string, t: number): Promise<Point> {
    const start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    if (t === 0) {
        const f = mesh.faces.get(faceId)!;
        return { t, v: computeMassProperties(mesh).volume ?? NaN, a: computeFaceSurfaceArea(mesh, f), ms: ms() };
    }
    const host = mesh.clone();
    try {
        const r = await offset(meshVerbContext(host), { mode: 'push', faceIds: [faceId], distance: t });
        if (!r.ok) return { t, refused: r.error?.code ?? 'unknown', ms: ms() };
        const problems = validate(host, { expectClosed: true }).problems;
        if (problems.length) return { t, refused: `invalid ${problems[0].message.split(':')[0]}`, ms: ms() };
        let a = 0;
        for (const id of r.value?.ids ?? []) { const f = host.faces.get(id); if (f) a += computeFaceSurfaceArea(host, f); }
        return { t, v: computeMassProperties(host).volume ?? NaN, a, ms: ms() };
    } catch (error) {
        return { t, refused: `threw ${String(error instanceof Error ? error.message : error).split('\n')[0]}`, ms: ms() };
    }
}

const answered = (p: Point): p is Extract<Point, { v: number }> => 'v' in p;

interface Flag { kind: 'jump' | 'wrong-way' | 'rate'; from: number; to: number; detail: string }

/**
 * Hold one face's pushes to a volume that is continuous in the depth, with
 * slope ±A. `pts` are sorted by |t|, the unpushed solid first. A step is
 * suspect when its volume moves the wrong way, when its slope misses both
 * neighbors' slopes by more than SUSPECT, or (where the moved face's area
 * is known at both ends) when its volume misses the trapezoid of the areas.
 * A suspect step is halved toward the half that moves more: a jump in the
 * volume keeps its size as the step shrinks, a kink (a face that changes
 * shape at once) shrinks with it.
 */
const SUSPECT = 0.25;
async function check(mesh: HalfEdgeMesh, faceId: string, sign: number, pts: Point[], size: number, v0: number, flags: Flag[]): Promise<void> {
    const tol = Math.max(1e-6 * Math.abs(v0), 1e-9 * size ** 3);
    const slope = (p: Point | undefined, q: Point | undefined) => (p && q && answered(p) && answered(q) ? sign * (q.v - p.v) / Math.abs(q.t - p.t) : null);
    for (let k = 1; k < pts.length; k++) {
        const p = pts[k - 1], q = pts[k];
        if (!answered(p) || !answered(q)) continue;
        const dt = Math.abs(q.t - p.t);
        const dv = sign * (q.v - p.v);
        const why: string[] = [];
        if (dv < -Math.max(tol, 1e-4 * Math.abs(v0))) why.push('wrong way');
        const s = dv / dt;
        const near = [slope(pts[k - 2], p), slope(q, pts[k + 1])].filter((x): x is number => x !== null);
        if (near.length && near.every((n) => Math.abs(s - n) > SUSPECT * Math.max(Math.abs(n), Math.abs(s)) && Math.abs(s - n) * dt > tol)) why.push('slope');
        if (p.a > 0 && q.a > 0) {
            const est = ((p.a + q.a) / 2) * dt;
            if (Math.abs(dv - est) > Math.max(tol, SUSPECT * Math.max(Math.abs(est), Math.abs(dv)))) why.push(`area (∫A ${est.toPrecision(4)})`);
        }
        if (!why.length) continue;
        let lo: Extract<Point, { v: number }> = p, hi: Extract<Point, { v: number }> = q;
        const trail: string[] = [`${dv.toPrecision(3)}@${dt.toPrecision(3)}`];
        let refused = '';
        for (let h = 0; h < HALVINGS; h++) {
            const mid = await pushTo(mesh, faceId, (lo.t + hi.t) / 2);
            if (!answered(mid)) { refused = mid.refused; break; }
            if (Math.abs(mid.v - lo.v) >= Math.abs(hi.v - mid.v)) hi = mid; else lo = mid;
            trail.push(`${(sign * (hi.v - lo.v)).toPrecision(3)}@${Math.abs(hi.t - lo.t).toPrecision(3)}`);
        }
        const kept = Math.abs(hi.v - lo.v) / Math.max(Math.abs(dv), tol);
        // A kink that sits closer to one end than the last halving's width keeps its change: twice the
        // fastest rate beside the step, over that width, is the most a continuous volume can move there.
        const rate = Math.max(p.a, q.a, ...near.map(Math.abs));
        const jump = !refused && kept > 0.3 && Math.abs(hi.v - lo.v) > Math.max(tol, 1e-4 * Math.abs(v0), 2 * rate * Math.abs(hi.t - lo.t));
        flags.push({
            kind: jump ? 'jump' : why[0] === 'wrong way' ? 'wrong-way' : 'rate',
            from: lo.t, to: hi.t,
            detail: `${why.join(', ')}: ΔV ${dv.toPrecision(6)} over [${p.t.toPrecision(4)}, ${q.t.toPrecision(4)}] (V0 ${v0.toPrecision(6)}); halved: ${trail.join(' ')}${refused ? `; mid refused ${refused}` : ''}; kept ${kept.toFixed(2)}`,
        });
    }
}

async function runCase(entry: Entry): Promise<void> {
    const caseStart = performance.now();
    const solids = await solidsOf(entry);
    if (typeof solids === 'string') { emit({ id: entry.id, status: 'skipped', detail: solids }); return; }
    for (const [i, mesh] of solids.slice(0, SOLIDS).entries()) {
        const q = kernelQuery(mesh);
        const ids = q.faceIds();
        if (i === 0 && env.PD_FIRST_ABOVE && ids.length <= Number(env.PD_FIRST_ABOVE)) continue;
        // PD_FACE_OFFSET turns each list round, so a check that runs every week can reach other faces each time.
        const turn = <T>(xs: T[]) => (xs.length ? [...xs.slice(FACE_OFFSET % xs.length), ...xs.slice(0, FACE_OFFSET % xs.length)] : xs);
        const flat = turn(ids.filter((id) => q.face(id)!.flat)), curved = turn(ids.filter((id) => !q.face(id)!.flat));
        const pick: string[] = [];
        for (let k = 0; pick.length < FACES && (k < flat.length || k < curved.length); k++) {
            if (k < curved.length) pick.push(curved[k]);
            if (pick.length < FACES && k < flat.length) pick.push(flat[k]);
        }
        if (env.PD_FACE_INDEX) pick.splice(0, pick.length, ...env.PD_FACE_INDEX.split(',').map((n) => ids[Number(n)]));
        const size = diagonalOf(mesh);
        const reach = Number(env.PD_T_MAX) || size * REACH;
        for (const [j, faceId] of pick.entries()) {
            if (onlyFaces && !onlyFaces.has(`${i}.${j}`)) continue;
            if (performance.now() - caseStart > CASE_MS) { emit({ id: entry.id, key: `${i}.${j}`, status: 'out-of-time' }); return; }
            const base = await pushTo(mesh, faceId, 0);
            if (!answered(base)) continue;
            for (const sign of (env.PD_SIGN ? [Number(env.PD_SIGN)] : [1, -1])) {
                const start = performance.now();
                const pts: Point[] = [base];
                for (let k = 1; k <= DEPTHS; k++) pts.push(await pushTo(mesh, faceId, sign * reach * k / DEPTHS));
                const flags: Flag[] = [];
                await check(mesh, faceId, sign, pts, size, base.v, flags);
                emit({
                    id: entry.id, key: `${i}.${j}${sign > 0 ? '+' : '-'}`, face: ids.indexOf(faceId), curved: !q.face(faceId)!.flat, size,
                    status: flags.length ? 'flagged' : 'kept', flags,
                    pts: pts.map((p) => (answered(p) ? [p.t, p.v, p.a] : [p.t, p.refused])),
                    ms: Math.round(performance.now() - start),
                });
            }
        }
    }
}

function emit(o: object): void {
    const line = JSON.stringify({ suite, ...o });
    process.stdout.write(`@@pd ${line}\n`);
    if (env.PD_OUT) appendFileSync(env.PD_OUT, `${line}\n`);
}

async function main(): Promise<void> {
    for (const k of ['log', 'info', 'warn', 'debug', 'error'] as const) console[k] = () => {};
    setMeshPostconditionGate(true);
    await loadKernel();
    const only = env.CORPUS_ONLY ? new Set(env.CORPUS_ONLY.split(',')) : null;
    let entries = manifest.entries.filter((e) => !only || only.has(e.id));
    if (env.PD_SHARD) {
        const [i, n] = env.PD_SHARD.split('/').map(Number);
        entries = entries.filter((_, k) => k % n === i - 1);
    }
    const skip = new Set((env.PD_SKIP ?? '').split(',').filter(Boolean));
    for (const e of entries) {
        if (skip.has(e.id)) continue;
        if (!existsSync(join(cache, e.file))) { emit({ id: e.id, status: 'missing' }); continue; }
        const start = performance.now();
        try { await runCase(e); } catch (error) { emit({ id: e.id, status: 'threw', detail: String(error instanceof Error ? error.message : error).split('\n')[0] }); }
        emit({ id: e.id, status: 'case-done', ms: Math.round(performance.now() - start) });
    }
}

void main();
