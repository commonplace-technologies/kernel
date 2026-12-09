/**
 * ADR-108 Layer 4 — a sweep kept past an arc turn tighter than its
 * profile is built in pieces, each tight turn a revolve across its axis
 * (`SweepTightTurn.ts`): separate closed shells, valid, with nothing left
 * crossing itself, whose union is the set of points the profile passes
 * through.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { faceFillTriangles } from './FaceFillTriangles';
import { findSolidShells } from './DisjointShells';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { FRAMES, P, type Frame } from './PlaneResolve.testutil';
import type { CommitImprintImpl } from './CommitImprintCore';

type V = [number, number, number];
type Step = { line: V } | { arc: { center: V; normal: V; turn: number } };

let impl: CommitImprintImpl;
beforeAll(async () => {
    const { loadCommitImprint } = await import('./CommitImprintCore');
    impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL;
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const dir = (f: Frame, v: V) => new Vector3(...v).transformDirection(f.m);

/** The rigid motion of one step, in local coordinates. */
function stepMotion(from: Vector3, s: Step, t: number): Matrix4 {
    if ('line' in s) {
        const d = new Vector3(...s.line).sub(from).multiplyScalar(t);
        return new Matrix4().makeTranslation(d.x, d.y, d.z);
    }
    const c = new Vector3(...s.arc.center);
    return new Matrix4().makeTranslation(c.x, c.y, c.z)
        .multiply(new Matrix4().makeRotationAxis(new Vector3(...s.arc.normal).normalize(), s.arc.turn * t))
        .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
}

/** Build the profile (in z = 0, local) and the path from the origin, and sweep it past its tight turns. */
function build(f: Frame, profile: 'circle' | 'square', steps: Step[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const directed = (he: HalfEdge, to: Vector3) => (he.vertex.position.distanceTo(to) < 1e-9 * f.s ? he : he.twin!);
    let from = new Vector3();
    let v = mesh.addVertex(P(f, 0, 0, 0));
    const path: HalfEdge[] = [];
    for (const s of steps) {
        const to = from.clone().applyMatrix4(stepMotion(from, s, 1));
        const w = mesh.addVertex(P(f, to.x, to.y, to.z));
        if ('line' in s) {
            path.push(directed(mesh.makeFaceEdge(v, w, true), w.position));
        } else {
            const c = new Vector3(...s.arc.center);
            const ref = from.clone().sub(c);
            const n = new Vector3(...s.arc.normal).normalize().multiplyScalar(Math.sign(s.arc.turn));
            path.push(directed(mesh.makeArcEdge(v, w, {
                type: 'arc', center: P(f, c.x, c.y, c.z), normal: dir(f, n.toArray() as V), radius: ref.length() * f.s,
                startAngle: 0, sweepAngle: Math.abs(s.arc.turn), refAxis: dir(f, ref.normalize().toArray() as V),
            }, true), w.position));
        }
        from = to;
        v = w;
    }
    let prof: Face;
    if (profile === 'circle') {
        prof = mesh.makeCircleEdge(P(f, 0, 0, 0), f.s, dir(f, [0, 0, 1])).face;
    } else {
        const vs = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([x, y]) => mesh.addVertex(P(f, x, y, 0)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4], i < 3);
        prof = [...mesh.faces.values()].at(-1)!;
    }
    sweepProfileAlongPath(mesh, prof, path, { tightPath: 'keep' });
    mesh.deleteEntities(new Set(path.flatMap((h) => [h.id, h.twin!.id])));
    const loose = new Set([...mesh.vertices.values()].filter((x) => !x.halfEdge).map((x) => x.id));
    if (loose.size > 0) mesh.deleteEntities(loose);
    return mesh;
}

/** Whether local `q` lies in the profile placed at some station of the path (stations every `h`). */
function inSwept(profile: 'circle' | 'square', steps: Step[], q: Vector3, h: number): boolean {
    let from = new Vector3();
    let at = new Matrix4();
    const inProfile = (p: Vector3) => (profile === 'circle' ? Math.hypot(p.x, p.y) <= 1 : Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1);
    for (const s of steps) {
        const to = from.clone().applyMatrix4(stepMotion(from, s, 1));
        const len = 'line' in s ? to.distanceTo(from) : Math.abs(s.arc.turn) * (from.distanceTo(new Vector3(...s.arc.center)) + 2); // the far edge of the profile
        const n = Math.max(1, Math.ceil(len / h));
        for (let k = 0; k <= n; k++) {
            const m = stepMotion(from, s, k / n).multiply(at);
            const p = q.clone().applyMatrix4(m.clone().invert());
            if (Math.abs(p.z) <= h && inProfile(p)) return true;
        }
        at = stepMotion(from, s, 1).multiply(at);
        from = to;
    }
    return false;
}

/** Whether `q` is inside some closed shell of `mesh` (winding number over each shell's fill). */
function inMesh(mesh: HalfEdgeMesh, shells: Face[][], q: Vector3): boolean {
    for (const shell of shells) {
        let w = 0;
        for (const face of shell) {
            const t = faceFillTriangles(mesh, face) ?? [];
            for (let i = 0; i + 8 < t.length; i += 9) {
                const x = new Vector3(t[i], t[i + 1], t[i + 2]).sub(q);
                const y = new Vector3(t[i + 3], t[i + 4], t[i + 5]).sub(q);
                const z = new Vector3(t[i + 6], t[i + 7], t[i + 8]).sub(q);
                const lx = x.length(), ly = y.length(), lz = z.length();
                w += 2 * Math.atan2(x.dot(y.clone().cross(z)), lx * ly * lz + x.dot(y) * lz + y.dot(z) * lx + z.dot(x) * ly);
            }
        }
        if (Math.round(w / (4 * Math.PI)) !== 0) return true;
    }
    return false;
}

const UP: Step = { line: [0, 0, 10] };
const turn = (r: number): Step => ({ arc: { center: [r, 0, 10], normal: [0, -1, 0], turn: -Math.PI } });
const CASES: Array<{ name: string; profile: 'circle' | 'square'; steps: Step[] }> = [
    { name: 'a pipe bent round a turn of radius 0.5', profile: 'circle', steps: [UP, turn(0.5), { line: [1, 0, 0] }] },
    { name: 'a pipe bent round a turn of radius 0.25', profile: 'circle', steps: [UP, turn(0.25), { line: [0.5, 0, 0] }] },
    { name: 'a pipe bent round a turn of radius 0.8', profile: 'circle', steps: [UP, turn(0.8), { line: [1.6, 0, 2] }] },
    { name: 'a square bar bent round a turn of radius 0.5', profile: 'square', steps: [UP, turn(0.5), { line: [1, 0, 0] }] },
    { name: 'a pipe turned a quarter, tight, then run on', profile: 'circle', steps: [UP, { arc: { center: [0.5, 0, 10], normal: [0, -1, 0], turn: -Math.PI / 2 } }, { line: [6, 0, 10.5] }] },
];

describe.each(FRAMES)('a sweep past a tight arc turn — $name', (f: Frame) => {
    it.each(CASES)('$name: closed shells, valid, crossing nothing, holding what the profile sweeps', ({ profile, steps }) => {
        const mesh = build(f, profile, steps);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(impl.findSelfCrossings(mesh, [...mesh.faces.keys()])).toEqual([]);
        const shells = findSolidShells(mesh).solids.map((ids) => [...ids].map((id) => mesh.faces.get(id)!));
        expect(shells.length).toBeGreaterThan(2);

        // At points through the box round it, the shells hold a point
        // exactly when the profile passes through it (stations 0.02 apart;
        // points that close to the surface may read either way).
        const inv = f.m.clone().invert();
        const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const v of mesh.vertices.values()) { const p = v.position.clone().applyMatrix4(inv); lo.min(p); hi.max(p); }
        lo.subScalar(0.5); hi.addScalar(0.5);
        let seed = 7;
        const rnd = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        let misses = 0;
        const N = 400;
        for (let i = 0; i < N; i++) {
            const q = new Vector3(lo.x + (hi.x - lo.x) * rnd(), lo.y + (hi.y - lo.y) * rnd(), lo.z + (hi.z - lo.z) * rnd());
            if (inSwept(profile, steps, q, 0.02) !== inMesh(mesh, shells, q.clone().applyMatrix4(f.m))) misses++;
        }
        expect(misses).toBeLessThanOrEqual(N * 0.01);
    }, 120_000);
});
