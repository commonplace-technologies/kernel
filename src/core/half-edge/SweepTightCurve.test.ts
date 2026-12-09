/**
 * ADR-108 Layer 4 — a sweep kept past a turn tighter than its profile
 * along a Bézier or an ellipse is followed along arcs within `1e-4` of the
 * curve (`SweepArcSpline.ts`), each arc a piece of its own and each tight
 * one a revolve across its axis (`SweepTightTurn.ts`): separate closed
 * shells, valid, crossing nothing, whose union is the set of points the
 * profile passes through as it is carried along the curve without
 * rolling.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { faceFillTriangles } from './FaceFillTriangles';
import { findSolidShells } from './DisjointShells';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { FRAMES, P, type Frame } from './PlaneResolve.testutil';
import type { CommitImprintImpl } from './CommitImprintCore';
import { arcSplineOf } from './SweepArcSpline';
import { nearestPointOnArc } from '../math/ArcMath';

type V = [number, number, number];
/** A unit circle, a square of side 2, or half an oval (`y ≥ 0`, semi-axes 1 and 0.6). */
type Profile = 'circle' | 'square' | 'half-oval';
type Step = { line: V } | { arc: { center: V; normal: V; turn: number } } | { bezier: [V, V, V] } | { ellipse: { center: V; u: V; v: V; sweep: number } };

let impl: CommitImprintImpl;
beforeAll(async () => {
    const { loadCommitImprint } = await import('./CommitImprintCore');
    impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL;
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const vec = (v: V) => new Vector3(...v);

/** The point and unit tangent of a step at `t ∈ [0, 1]`, from `from` (local coordinates). */
function stepAt(from: Vector3, s: Step, t: number): { p: Vector3; d: Vector3 } {
    if ('line' in s) return { p: from.clone().lerp(vec(s.line), t), d: vec(s.line).sub(from).normalize() };
    if ('arc' in s) {
        const c = vec(s.arc.center), n = vec(s.arc.normal).normalize();
        const p = from.clone().sub(c).applyAxisAngle(n, s.arc.turn * t).add(c);
        return { p, d: n.clone().cross(p.clone().sub(c)).multiplyScalar(Math.sign(s.arc.turn)).normalize() };
    }
    if ('bezier' in s) {
        const [b, c, e] = s.bezier.map(vec);
        const a = from, m = 1 - t;
        const p = a.clone().multiplyScalar(m * m * m).addScaledVector(b, 3 * m * m * t).addScaledVector(c, 3 * m * t * t).addScaledVector(e, t * t * t);
        const d = b.clone().sub(a).multiplyScalar(3 * m * m).addScaledVector(c.clone().sub(b), 6 * m * t).addScaledVector(e.clone().sub(c), 3 * t * t);
        return { p, d: d.normalize() };
    }
    const { center, u, v, sweep } = s.ellipse;
    const th = sweep * t;
    return {
        p: vec(center).addScaledVector(vec(u), Math.cos(th)).addScaledVector(vec(v), Math.sin(th)),
        d: vec(u).multiplyScalar(-Math.sin(th) * Math.sign(sweep)).addScaledVector(vec(v), Math.cos(th) * Math.sign(sweep)).normalize(),
    };
}

/** The end of a step. */
const stepEnd = (from: Vector3, s: Step) => stepAt(from, s, 1).p;

/** Build the profile (in z = 0, local) and the path from the origin, and sweep it past its tight turns. */
function build(f: Frame, profile: Profile, steps: Step[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const directed = (he: HalfEdge, to: Vector3) => (he.vertex.position.distanceTo(to) < 1e-9 * f.s ? he : he.twin!);
    const L = (x: Vector3) => P(f, x.x, x.y, x.z);
    let from = new Vector3();
    let v = mesh.addVertex(L(from));
    const path: HalfEdge[] = [];
    for (const s of steps) {
        const to = stepEnd(from, s);
        const w = mesh.addVertex(L(to));
        if ('line' in s) {
            path.push(directed(mesh.makeFaceEdge(v, w, true), w.position));
        } else if ('arc' in s) {
            const c = vec(s.arc.center);
            const ref = from.clone().sub(c);
            const o = L(new Vector3());
            const n = L(vec(s.arc.normal).normalize().multiplyScalar(Math.sign(s.arc.turn))).sub(o).normalize();
            path.push(directed(mesh.makeArcEdge(v, w, {
                type: 'arc', center: L(c), normal: n, radius: ref.length() * f.s,
                startAngle: 0, sweepAngle: Math.abs(s.arc.turn), refAxis: L(ref.clone().normalize()).sub(o).normalize(),
            }, true), w.position));
        } else if ('bezier' in s) {
            path.push(directed(mesh.makeBezierEdge(v, w, { type: 'bezier-cubic', controls: [L(from), L(vec(s.bezier[0])), L(vec(s.bezier[1])), L(vec(s.bezier[2]))] }, true), w.position));
        } else {
            const o = L(new Vector3());
            const { center, u, v: vv, sweep } = s.ellipse;
            path.push(directed(mesh.makeArcEdge(v, w, {
                type: 'ellipse', center: L(vec(center)), axisU: L(vec(u)).sub(o), axisV: L(vec(vv)).sub(o), startAngle: 0, sweepAngle: sweep,
            }), w.position));
        }
        from = to;
        v = w;
    }
    let prof: Face;
    if (profile === 'circle') {
        prof = mesh.makeCircleEdge(P(f, 0, 0, 0), f.s, L(new Vector3(0, 0, 1)).sub(L(new Vector3())).normalize()).face;
    } else if (profile === 'half-oval') {
        const p0 = mesh.addVertex(P(f, -1, 0, 0)), p1 = mesh.addVertex(P(f, 1, 0, 0));
        mesh.makeFaceEdge(p0, p1, true);
        const before = new Set(mesh.faces.keys());
        const o = L(new Vector3());
        mesh.makeArcEdge(p1, p0, { type: 'ellipse', center: o.clone(), axisU: L(new Vector3(1, 0, 0)).sub(o), axisV: L(new Vector3(0, 0.6, 0)).sub(o), startAngle: 0, sweepAngle: Math.PI }, false, true);
        prof = [...mesh.faces.values()].find((x) => !before.has(x.id))!;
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

/**
 * The profile's stations along the path, about `h` apart: each point, and
 * the frame carried to it without rolling (double reflection), starting
 * from the profile's own x and y with the path along z.
 */
function stations(steps: Step[], h: number): Array<{ p: Vector3; t: Vector3; x: Vector3; y: Vector3 }> {
    const out: Array<{ p: Vector3; t: Vector3; x: Vector3; y: Vector3 }> = [];
    let from = new Vector3();
    let x = new Vector3(1, 0, 0);
    let prev: { p: Vector3; d: Vector3 } | null = null;
    for (const s of steps) {
        // Close enough that the profile's far corner (√2 out) moves under `h` from one to the next.
        let len = 0, turn = 0;
        for (let k = 1; k <= 200; k++) {
            const a = stepAt(from, s, (k - 1) / 200), b = stepAt(from, s, k / 200);
            len += b.p.distanceTo(a.p);
            turn += Math.acos(Math.min(1, a.d.dot(b.d)));
        }
        const n = Math.max(1, Math.ceil((len + Math.SQRT2 * turn) / h));
        for (let k = 0; k <= n; k++) {
            const cur = stepAt(from, s, k / n);
            if (prev) {
                const v1 = cur.p.clone().sub(prev.p);
                const c1 = v1.lengthSq();
                if (c1 > 0) {
                    const xl = x.clone().addScaledVector(v1, -2 * v1.dot(x) / c1);
                    const tl = prev.d.clone().addScaledVector(v1, -2 * v1.dot(prev.d) / c1);
                    const v2 = cur.d.clone().sub(tl);
                    const c2 = v2.lengthSq();
                    x = c2 > 0 ? xl.addScaledVector(v2, -2 * v2.dot(xl) / c2) : xl;
                }
            }
            x.addScaledVector(cur.d, -x.dot(cur.d)).normalize();
            out.push({ p: cur.p, t: cur.d, x: x.clone(), y: cur.d.clone().cross(x) });
            prev = cur;
        }
        from = stepEnd(from, s);
    }
    return out;
}

/** Whether local `q` lies in the profile placed at some station. */
function inSwept(profile: Profile, st: ReturnType<typeof stations>, q: Vector3, h: number): boolean {
    for (const s of st) {
        const r = q.clone().sub(s.p);
        if (Math.abs(r.dot(s.t)) > h) continue;
        const px = r.dot(s.x), py = r.dot(s.y);
        const inside = profile === 'circle' ? Math.hypot(px, py) <= 1
            : profile === 'square' ? Math.abs(px) <= 1 && Math.abs(py) <= 1
                : py >= 0 && Math.hypot(px, py / 0.6) <= 1;
        if (inside) return true;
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
const BEZIER_HALF: Step = { bezier: [[0, 0, 10.7], [1, 0, 10.7], [1, 0, 10]] };
const ELLIPSE_HALF: Step = { ellipse: { center: [0.5, 0, 10], u: [-0.5, 0, 0], v: [0, 0, 0.3], sweep: Math.PI } };
/** Off its own plane: it starts up z and ends heading down and across. */
const BEZIER_TWISTED: Step = { bezier: [[0, 0, 10.6], [0.6, 0.6, 10.6], [0.8, 0.4, 10]] };
const twistedOut = (() => {
    const end = new Vector3(0.8, 0.4, 10), d = new Vector3(0.2, -0.2, -0.6).normalize();
    return end.addScaledVector(d, 5).toArray() as V;
})();
/** `all`: checked in every frame; the rest in the first (each check takes tens of seconds). */
const CASES: Array<{ name: string; profile: Profile; steps: Step[]; all?: true }> = [
    { name: 'a pipe bent round a cubic Bézier half turn', profile: 'circle', steps: [UP, BEZIER_HALF, { line: [1, 0, 0] }], all: true },
    { name: 'a square bar bent round the same Bézier', profile: 'square', steps: [UP, BEZIER_HALF, { line: [1, 0, 0] }] },
    { name: 'a pipe bent round half an ellipse', profile: 'circle', steps: [UP, ELLIPSE_HALF, { line: [1, 0, 0] }], all: true },
    { name: 'a half-oval bar bent round the Bézier', profile: 'half-oval', steps: [UP, BEZIER_HALF, { line: [1, 0, 0] }] },
    { name: 'a half-oval bar bent round an arc of radius 0.3', profile: 'half-oval', steps: [UP, { arc: { center: [0.3, 0, 10], normal: [0, -1, 0], turn: -Math.PI } }, { line: [0.6, 0, 0] }] },
    { name: 'a pipe turned a tight Bézier quarter, then run on', profile: 'circle', steps: [UP, { bezier: [[0, 0, 10.4], [0.1, 0, 10.5], [0.5, 0, 10.5]] }, { line: [6, 0, 10.5] }] },
    { name: 'a pipe round a Bézier turn off its own plane', profile: 'circle', steps: [UP, BEZIER_TWISTED, { line: twistedOut }] },
];

describe('the arcs an ellipse or Bézier path edge is followed along', () => {
    it('stand within the fit of the curve, tangent to one another, from its start to its end', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 10)), b = mesh.addVertex(new Vector3(1, 0, 10));
        const ctl: [Vector3, Vector3, Vector3, Vector3] = [new Vector3(0, 0, 10), new Vector3(0, 0, 10.7), new Vector3(1, 0, 10.7), new Vector3(1, 0, 10)];
        let he = mesh.makeBezierEdge(a, b, { type: 'bezier-cubic', controls: ctl }, true);
        if (he.vertex !== b) he = he.twin!;
        const legs = arcSplineOf(he, 1e-4)!;
        expect(legs.length).toBeGreaterThan(1);
        expect(legs[0].from.distanceTo(a.position)).toBe(0);
        expect(legs.at(-1)!.to.distanceTo(b.position)).toBe(0);
        for (let i = 1; i < legs.length; i++) expect(legs[i].from.distanceTo(legs[i - 1].to)).toBeLessThan(1e-9);
        for (let k = 0; k <= 400; k++) {
            const t = k / 400, m = 1 - t;
            const p = ctl[0].clone().multiplyScalar(m * m * m).addScaledVector(ctl[1], 3 * m * m * t).addScaledVector(ctl[2], 3 * m * t * t).addScaledVector(ctl[3], t * t * t);
            const d = Math.min(...legs.map((l) => (l.arc ? nearestPointOnArc(l.arc, p).distance : p.distanceTo(l.from))));
            expect(d).toBeLessThanOrEqual(1e-4);
        }
    });
});

describe.each(FRAMES)('a sweep past a tight Bézier or ellipse turn — $name', (f: Frame) => {
    it.each(CASES.filter((c) => c.all || f === FRAMES[0]))('$name: closed shells, valid, crossing nothing, holding what the profile sweeps', ({ profile, steps }) => {
        const mesh = build(f, profile, steps);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(impl.findSelfCrossings(mesh, [...mesh.faces.keys()])).toEqual([]);
        const shells = findSolidShells(mesh).solids.map((ids) => [...ids].map((id) => mesh.faces.get(id)!));
        expect(shells.length).toBeGreaterThan(2);

        // At points through the box round it (half of them round the turn),
        // the shells hold a point exactly when the profile passes through it
        // (its far corner under 0.02 from one station to the next; points
        // that close to the surface may read either way).
        const inv = f.m.clone().invert();
        const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const v of mesh.vertices.values()) { const p = v.position.clone().applyMatrix4(inv); lo.min(p); hi.max(p); }
        lo.subScalar(0.5); hi.addScalar(0.5);
        const st = stations(steps, 0.02);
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
            // Half of them round the turn, above z = 8.5.
            const z0 = i % 2 === 0 ? lo.z : Math.max(lo.z, 8.5);
            const q = new Vector3(lo.x + (hi.x - lo.x) * rnd(), lo.y + (hi.y - lo.y) * rnd(), z0 + (hi.z - z0) * rnd());
            if (inSwept(profile, st, q, 0.02) !== inMesh(mesh, shells, q.clone().applyMatrix4(f.m))) misses++;
        }
        expect(misses).toBeLessThanOrEqual(N * 0.01);
    }, 300_000);
});
