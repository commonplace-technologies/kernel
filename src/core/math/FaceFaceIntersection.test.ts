/**
 * ADR-108 K3.2 — `faceFaceCurves`, a face against a face.
 *
 * Every pair in the plan's K3 table, in three frames (axis-aligned;
 * rotated about a skew axis and well off the origin; building scale):
 * flat × flat (crossing, and in one plane), flat × cylinder, flat × the
 * grid kinds, rail pair × rail pair (two cylinders, a trimmed-rail wall, a
 * decal, parallel rulings crossing and touching, one surface), grid kind ×
 * grid kind, grid kind × rail pair, a grid face with a hole, and two
 * patches touching at a point.
 *
 * Ground truth is never the solver: every returned point is checked
 * against both surfaces' implicit equations (plane, cylinder) or an
 * independent production evaluator at the reported `(u, v)` (the rail
 * samplers, the rational-patch evaluator, the NURBS decomposition, the
 * tangent-developable evaluator), to 1e-9 of scale; and against both
 * faces' trims in the fixture's own local coordinates (a rectangle, a
 * hole, a `(u, v)` rectangle, a developed disc).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { pointOnRationalBezierBicubic } from './RationalBezierSurfaceMath';
import { railPairPoint, type RailPairValue } from './RailPairSurface';
import {
    FRAMES, bicubicPatch, cylinder, handFace, handRing, hostPatch, liftedHostPatch, nurbs, planarSquare, tangentDevelopable,
    trimmedRail,
    type Fixture, type Frame,
} from './CurveSurfaceIntersection.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';
import { faceIntersectionSolverOrNull, faceFaceCurves, type FaceFaceCurve, type FaceFaceIntersection } from './FaceIntersection';

beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Helpers ─────────────────────────────────────────────────────────

/** What a face is checked against. */
interface Truth {
    face: Face;
    scale: number;
    /** Distance from the surface by its implicit equation. */
    implicit?: (p: Vector3) => number;
    /** The surface at a reported `(u, v)`, by an independent evaluator. */
    at?: (u: number, v: number) => Vector3;
}

const SAMPLES = 24;

/** Local coordinates of a world point in frame `f`. */
function toLocal(f: Frame, p: Vector3): Vector3 {
    const o = f.map(new Vector3());
    const q = p.clone().sub(o);
    return new Vector3(q.dot(f.dir(new Vector3(1, 0, 0))), q.dot(f.dir(new Vector3(0, 1, 0))), q.dot(f.dir(new Vector3(0, 0, 1)))).divideScalar(f.k);
}

function planeImplicit(f: Frame, pLocal: Vector3, nLocal: Vector3): (p: Vector3) => number {
    const o = f.map(pLocal), n = f.dir(nLocal.clone().normalize());
    return (p) => Math.abs(p.clone().sub(o).dot(n));
}

function cylImplicit(center: Vector3, axis: Vector3, R: number): (p: Vector3) => number {
    const a = axis.clone().normalize();
    return (p) => {
        const q = p.clone().sub(center);
        return Math.abs(q.addScaledVector(a, -q.dot(a)).length() - R);
    };
}

/** A monogon cylinder wall, local center / axis, radius `R`, height `H`. */
function cylinderAt(f: Frame, cLocal: Vector3, aLocal: Vector3, R: number, H: number): Truth & { wall: Face } {
    const center = f.map(cLocal), axis = f.dir(aLocal.clone().normalize());
    const { wall } = buildMonogonSolid({ center, axis, radius: R * f.k, height: H * f.k });
    return {
        face: wall, wall, scale: Math.max(2 * R, H) * f.k,
        implicit: cylImplicit(center, axis, R * f.k),
        at: (u, v) => surfaceAt(wall, u, v),
    };
}

/** A planar quad through local corners, with optional local holes. */
function planarQuad(f: Frame, corners: Vector3[], holes: Vector3[][] = []): Face {
    const mesh = new HalfEdgeMesh();
    return handFace(mesh, corners.map((c) => f.map(c)), () => ({ kind: 'planar' }), { holes: holes.map((h) => h.map((c) => f.map(c))) });
}

function truthOf(fx: Fixture): Truth {
    return { face: fx.face, scale: fx.scale, implicit: fx.implicit, at: fx.at };
}

function ok(res: FaceFaceIntersection): Extract<FaceFaceIntersection, { kind: 'intersection' }> {
    if (res.kind !== 'intersection') throw new Error(`refused: ${res.message}`);
    return res;
}

/** Every curve point and contact lies on both surfaces (implicit / independent evaluator at the reported (u, v)). */
function expectOnBoth(res: FaceFaceIntersection, A: Truth, B: Truth): FaceFaceCurve[] {
    const r = ok(res);
    const tol = 1e-9 * Math.max(A.scale, B.scale);
    const check = (P: Vector3, uvA: [number, number], uvB: [number, number]) => {
        if (A.implicit) expect(A.implicit(P)).toBeLessThan(tol);
        if (B.implicit) expect(B.implicit(P)).toBeLessThan(tol);
        if (A.at) expect(A.at(uvA[0], uvA[1]).distanceTo(P)).toBeLessThan(tol);
        if (B.at) expect(B.at(uvB[0], uvB[1]).distanceTo(P)).toBeLessThan(tol);
    };
    for (const c of r.curves) {
        for (let i = 0; i <= SAMPLES; i++) check(c.point(i / SAMPLES), c.uvA(i / SAMPLES), c.uvB(i / SAMPLES));
    }
    for (const k of r.contacts) check(k.point, k.uvA, k.uvB);
    return r.curves;
}

function samplesOf(c: FaceFaceCurve, n = SAMPLES): Vector3[] {
    return Array.from({ length: n + 1 }, (_, i) => c.point(i / n));
}

function lengthOf(pts: (s: number) => Vector3, n = 400): number {
    let L = 0;
    for (let i = 1; i <= n; i++) L += pts(i / n).distanceTo(pts((i - 1) / n));
    return L;
}

/** A trimmed-rail rectangle `[ua, ub] × [va, vb]` of a 270° band (R 2, H 4) about the local z axis. */
function trimmedRect(f: Frame, mesh: HalfEdgeMesh, ua: number, ub: number, va: number, vb: number): { face: Face; rails: RailPairValue } {
    const R = 2 * f.k, H = 4 * f.k;
    const c0 = f.map(new Vector3()), axis = f.dir(new Vector3(0, 0, 1)), ref = f.dir(new Vector3(1, 0, 0));
    const arc = (c: Vector3): ArcCurve => ({
        type: 'arc', center: c, normal: axis.clone(), refAxis: ref.clone(), radius: R, startAngle: 0, sweepAngle: 1.5 * Math.PI,
    });
    const rails: RailPairValue = { railA: arc(c0.clone()), railB: arc(c0.clone().addScaledVector(axis, H)) };
    const S = (u: number, v: number) => railPairPoint(rails, u, v);
    const section = (v: number, from: number, to: number): ArcCurve => ({
        type: 'arc', center: c0.clone().addScaledVector(axis, v * H), normal: axis.clone(), refAxis: ref.clone(),
        radius: R, startAngle: from * 1.5 * Math.PI, sweepAngle: (to - from) * 1.5 * Math.PI,
    });
    const face = handFace(
        mesh, [S(ua, va), S(ub, va), S(ub, vb), S(ua, vb)],
        () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }),
        { curves: [section(va, ua, ub), LINE_CURVE, section(vb, ub, ua), LINE_CURVE] },
    );
    return { face, rails };
}

// ─── The seam ────────────────────────────────────────────────────────

describe('ADR-108 K3.2 — the lazy seam', () => {
    it('registers the solver when its module evaluates; faceFaceCurves then answers', () => {
        expect(faceIntersectionSolverOrNull()).not.toBeNull();
        const f = FRAMES[0];
        const a = planarSquare(f).face;
        const b = planarQuad(f, [new Vector3(0, -4, -1), new Vector3(0, 4, -1), new Vector3(0, 4, 1), new Vector3(0, -4, 1)]);
        const res = faceFaceCurves(a, b);
        expect(res.kind).toBe('intersection');
    });
});

// ─── Flat × flat ─────────────────────────────────────────────────────

describe('ADR-108 K3.2 — flat × flat: the line of the two planes, clipped to both', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a wall through a holed square: two segments, cut by the wall's ends and the hole`, () => {
            const sq = planarSquare(f);
            const wall = planarQuad(f, [new Vector3(0.5, -2, -1), new Vector3(0.5, 2.5, -1), new Vector3(0.5, 2.5, 1), new Vector3(0.5, -2, 1)]);
            const B: Truth = { face: wall, scale: 4.5 * f.k, implicit: planeImplicit(f, new Vector3(0.5, 0, 0), new Vector3(1, 0, 0)) };
            const res = faceFaceCurvesNow(sq.face, wall);
            const curves = expectOnBoth(res, truthOf(sq), B);
            expect(ok(res).method).toBe('plane-section');
            expect(curves.map((c) => c.form.kind)).toEqual(['plane-section', 'plane-section']);
            const ys = curves.map((c) => [toLocal(f, c.point(0)).y, toLocal(f, c.point(1)).y].sort((p, q) => p - q)).sort((p, q) => p[0] - q[0]);
            const want = [[-2, -0.5], [1.5, 2.5]];
            for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) expect(Math.abs(ys[i][j] - want[i][j])).toBeLessThan(1e-12 * f.k + 1e-12);
            // uvA is the square's plane frame; uvB the wall's.
            for (const c of curves) {
                for (let i = 0; i <= SAMPLES; i++) {
                    const L = toLocal(f, c.point(i / SAMPLES));
                    expect(Math.abs(L.x - 0.5)).toBeLessThan(1e-12 * 4);
                    expect(Math.abs(L.z)).toBeLessThan(1e-12 * 4);
                }
            }
        });

        it(`[${f.name}] two squares in one plane: the overlap region, its boundary from both faces`, () => {
            const sq = planarSquare(f);
            const other = planarQuad(f, [new Vector3(1, -1, 0), new Vector3(5, -1, 0), new Vector3(5, 2, 0), new Vector3(1, 2, 0)]);
            const res = ok(faceFaceCurvesNow(sq.face, other));
            expect(res.curves).toHaveLength(0);
            const ov = res.overlap;
            expect(ov).not.toBeNull();
            if (!ov) return;
            expect(ov.space).toBe('plane');
            // Region: [1, 3] × [−1, 2] minus the hole's notch [1, 1.5] × [−0.5, 1.5].
            const want = (x: number, y: number) => x > 1 && x < 3 && y > -1 && y < 2 && !(x < 1.5 && y > -0.5 && y < 1.5);
            const fr = ov.frame!;
            for (let i = 0; i <= 20; i++) {
                for (let j = 0; j <= 20; j++) {
                    const x = -0.53 + (5.6 * i) / 20, y = -1.97 + (4.5 * j) / 20;
                    const P = f.map(new Vector3(x, y, 0));
                    const q = P.clone().sub(fr.origin);
                    expect(ov.contains(q.dot(fr.e1), q.dot(fr.e2))).toBe(want(x, y));
                }
            }
            // The boundary: perimeter 11, every piece in the plane and on the region's edge.
            const total = ov.boundary.reduce((s, b) => s + b.point(0).distanceTo(b.point(1)), 0);
            expect(Math.abs(total - 11 * f.k)).toBeLessThan(1e-11 * f.k * 11);
            for (const b of ov.boundary) {
                for (const s of [0, 0.5, 1]) {
                    const L = toLocal(f, b.point(s));
                    expect(Math.abs(L.z)).toBeLessThan(1e-12 * 8);
                    const onEdge = [Math.abs(L.x - 1), Math.abs(L.x - 3), Math.abs(L.y + 1), Math.abs(L.y - 2), Math.abs(L.x - 1.5), Math.abs(L.y + 0.5), Math.abs(L.y - 1.5)];
                    expect(Math.min(...onEdge)).toBeLessThan(1e-11);
                }
            }
        });
    }
});

// ─── Flat × curved ───────────────────────────────────────────────────

describe('ADR-108 K3.2 — flat × cylinder: the ellipse, clipped to the flat face and its hole', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a tilted holed plate through a cylinder: two ellipse arcs, ends on the plate's edge and its hole`, () => {
            const cyl = cylinder(f);
            const z = (y: number) => 2 + 0.4 * y;
            const plate = planarQuad(
                f,
                [new Vector3(-3, -3, z(-3)), new Vector3(1, -3, z(-3)), new Vector3(1, 3, z(3)), new Vector3(-3, 3, z(3))],
                [[new Vector3(-2.5, -0.5, z(-0.5)), new Vector3(-1.5, -0.5, z(-0.5)), new Vector3(-1.5, 0.5, z(0.5)), new Vector3(-2.5, 0.5, z(0.5))]],
            );
            const P: Truth = { face: plate, scale: 7 * f.k, implicit: planeImplicit(f, new Vector3(0, 0, 2), new Vector3(0, -0.4, 1)) };
            const res = faceFaceCurvesNow(plate, cyl.face, { faces: cyl.mesh.faces });
            const curves = expectOnBoth(res, P, truthOf(cyl));
            expect(curves).toHaveLength(2);
            for (const c of curves) {
                expect(c.form.kind === 'plane-section' && c.form.record.kind).toBe('ellipse');
                for (const p of samplesOf(c)) {
                    const L = toLocal(f, p);
                    expect(L.x).toBeLessThan(1 + 1e-9);
                    expect(L.x > -2.5 && L.x < -1.5 && Math.abs(L.y) < 0.5 - 1e-9).toBe(false);
                }
                const ends = [toLocal(f, c.point(0)), toLocal(f, c.point(1))];
                // One end on the plate's edge x = 1, the other on the hole's edge |y| = 0.5.
                const onEdge = ends.filter((e) => Math.abs(e.x - 1) < 1e-10).length;
                const onHole = ends.filter((e) => Math.abs(Math.abs(e.y) - 0.5) < 1e-10).length;
                expect(onEdge).toBe(1);
                expect(onHole).toBe(1);
            }
        });
    }
});

describe('ADR-108 K3.2 — flat × grid kinds: K3.1\'s section, clipped to the flat face', () => {
    for (const f of FRAMES) {
        for (const make of [bicubicPatch, nurbs, tangentDevelopable]) {
            it(`[${f.name}] ${make(f).name} × a plate through it: on both, inside the plate`, () => {
                const fx = make(f);
                const { p, n } = fx.target;
                const t = Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
                const pn = t.cross(n).normalize(); // the plate's normal: holds the surface normal
                const e1 = n.clone(), e2 = pn.clone().cross(e1).normalize();
                const a = 1.2 * f.k, b = 1.5 * f.k;
                const corner = (x: number, y: number) => p.clone().addScaledVector(e1, x).addScaledVector(e2, y);
                const plate = handFace(new HalfEdgeMesh(), [corner(-a, -b), corner(a, -b), corner(a, b), corner(-a, b)], () => ({ kind: 'planar' }));
                const P: Truth = { face: plate, scale: 2 * b, implicit: (q) => Math.abs(q.clone().sub(p).dot(pn)) };
                const res = faceFaceCurvesNow(fx.face, plate);
                const curves = expectOnBoth(res, truthOf(fx), P);
                expect(ok(res).certified).toBe(true);
                expect(curves.length).toBeGreaterThan(0);
                let nearTarget = Infinity;
                for (const c of curves) {
                    for (const q of samplesOf(c, 200)) {
                        const d = q.clone().sub(p);
                        expect(Math.abs(d.dot(e1))).toBeLessThan(a * (1 + 1e-9));
                        expect(Math.abs(d.dot(e2))).toBeLessThan(b * (1 + 1e-9));
                        nearTarget = Math.min(nearTarget, d.length());
                    }
                }
                expect(nearTarget).toBeLessThan(0.05 * fx.scale);
                // At least one end is cut by the plate's edge.
                const cut = curves.flatMap((c) => [c.point(0), c.point(1)]).filter((q) => {
                    const d = q.clone().sub(p);
                    return Math.abs(Math.abs(d.dot(e1)) - a) < 1e-9 * a || Math.abs(Math.abs(d.dot(e2)) - b) < 1e-9 * b;
                });
                expect(cut.length).toBeGreaterThan(0);
            });
        }
    }
});

// ─── Rail pair × rail pair ───────────────────────────────────────────

describe('ADR-108 K3.2 — rail pair × rail pair: ADR-106\'s trace, clipped to both trims', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] two cylinders, one through the other: two closed loops`, () => {
            const big = cylinder(f);
            const bar = cylinderAt(f, new Vector3(-4, 0.5, 2), new Vector3(1, 0, 0), 1, 8);
            const res = faceFaceCurvesNow(big.face, bar.face);
            const curves = expectOnBoth(res, truthOf(big), bar);
            expect(ok(res).method).toBe('ruled-trace');
            expect(curves).toHaveLength(2);
            expect(curves.every((c) => c.closed && c.form.kind === 'ruled-branch' && !c.tangent)).toBe(true);
            const xs = curves.map((c) => Math.sign(toLocal(f, c.point(0.3)).x)).sort();
            expect(xs).toEqual([-1, 1]);
        });

        it(`[${f.name}] a trimmed-rail wall (u 0.15–0.75, v 0.2–0.85 of a 270° band) × the bar: a whole loop and one cut arc`, () => {
            const tr = trimmedRail(f);
            const bar = cylinderAt(f, new Vector3(-4, 0.5, 2), new Vector3(1, 0, 0), 1, 8);
            const res = faceFaceCurvesNow(tr.face, bar.face);
            const curves = expectOnBoth(res, truthOf(tr), bar);
            expect(curves.filter((c) => c.closed)).toHaveLength(1);
            const open = curves.filter((c) => !c.closed);
            expect(open).toHaveLength(1);
            for (const c of curves) {
                for (let i = 0; i <= SAMPLES; i++) {
                    const [u, v] = c.uvA(i / SAMPLES);
                    expect(u).toBeGreaterThan(0.15 - 1e-9);
                    expect(u).toBeLessThan(0.75 + 1e-9);
                    expect(v).toBeGreaterThan(0.2 - 1e-9);
                    expect(v).toBeLessThan(0.85 + 1e-9);
                }
            }
            // The cut arc ends on the wall's side u = 0.15 (θ = 40.5°).
            for (const s of [0, 1]) {
                const L = toLocal(f, open[0].point(s));
                expect(Math.abs(Math.atan2(L.y, L.x) - 0.225 * Math.PI)).toBeLessThan(1e-9);
            }
        });

        it(`[${f.name}] a decal on a cylinder × a radial post: a loop inside the disc; an offset post, an arc cut at the disc's rim`, () => {
            const fx = hostPatch(f);
            const R = 2 * f.k, r = 0.6 * f.k;
            const Pc = fx.at!(0.3, 0.45);
            const Lc = toLocal(f, Pc);
            const thc = Math.atan2(Lc.y, Lc.x);
            const developed = (q: Vector3) => {
                const L = toLocal(f, q);
                let dth = Math.atan2(L.y, L.x) - thc;
                dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
                return Math.hypot(R * dth, (L.z - Lc.z) * f.k);
            };
            const radial = new Vector3(Math.cos(thc), Math.sin(thc), 0);
            for (const [dz, rr, closed] of [[0, 0.45, true], [0.35, 0.45, false]] as const) {
                const c0 = new Vector3(Lc.x, Lc.y, Lc.z + dz).addScaledVector(radial, -1);
                const post = cylinderAt(f, c0, radial, rr, 2);
                const res = faceFaceCurvesNow(fx.face, post.face, { faces: fx.mesh.faces });
                const curves = expectOnBoth(res, truthOf(fx), post);
                expect(curves).toHaveLength(1);
                expect(curves[0].closed).toBe(closed);
                for (const q of samplesOf(curves[0], 100)) expect(developed(q)).toBeLessThan(r * (1 + 1e-9));
                if (!closed) for (const s of [0, 1]) expect(Math.abs(developed(curves[0].point(s)) - r)).toBeLessThan(1e-8 * r);
            }
        });

        it(`[${f.name}] parallel rulings: a crossing post gives two rulings; a touching post one ruling, flagged tangent`, () => {
            const big = cylinder(f);
            const cross = cylinderAt(f, new Vector3(2.5, 0, -1), new Vector3(0, 0, 1), 1, 6);
            const rc = faceFaceCurvesNow(big.face, cross.face);
            const cc = expectOnBoth(rc, truthOf(big), cross);
            expect(ok(rc).method).toBe('ruled-parallel');
            expect(cc).toHaveLength(2);
            expect(cc.every((c) => c.form.kind === 'ruling' && !c.tangent)).toBe(true);
            // Where x² + y² = 4 meets (x − 2.5)² + y² = 1: x = 1.85.
            for (const c of cc) expect(Math.abs(toLocal(f, c.point(0.5)).x - 1.85)).toBeLessThan(1e-9);
            const touch = cylinderAt(f, new Vector3(3, 0, -1), new Vector3(0, 0, 1), 1, 6);
            const rt = faceFaceCurvesNow(big.face, touch.face);
            const ct = expectOnBoth(rt, truthOf(big), touch);
            expect(ok(rt).method).toBe('ruled-parallel');
            expect(ct).toHaveLength(1);
            expect(ct[0].tangent).toBe(true);
            // The whole height of the first wall, at local (2, 0): a touch is
            // placed along the walls to √ε (its gap grows with the square of
            // the offset), and lies on both to rounding (checked above).
            const ends = [toLocal(f, ct[0].point(0)), toLocal(f, ct[0].point(1))].sort((p, q) => p.z - q.z);
            for (const e of ends) { expect(Math.abs(e.x - 2)).toBeLessThan(1e-6); expect(Math.abs(e.y)).toBeLessThan(1e-6); }
            expect(Math.abs(ends[0].z)).toBeLessThan(1e-9);
            expect(Math.abs(ends[1].z - 4)).toBeLessThan(1e-9);
        });

        it(`[${f.name}] two trimmed-rail faces on one cylinder: the overlap [0.5, 0.75] × [0.4, 0.85], its boundary from both`, () => {
            const mesh = new HalfEdgeMesh();
            const a = trimmedRect(f, mesh, 0.15, 0.75, 0.2, 0.85);
            const b = trimmedRect(f, mesh, 0.5, 0.9, 0.4, 1);
            const res = ok(faceFaceCurvesNow(a.face, b.face));
            expect(res.curves).toHaveLength(0);
            const ov = res.overlap;
            expect(ov).not.toBeNull();
            if (!ov) return;
            expect(ov.space).toBe('uv');
            for (let i = 0; i <= 16; i++) {
                for (let j = 0; j <= 16; j++) {
                    const u = 0.13 + (0.8 * i) / 16, v = 0.17 + (0.8 * j) / 16;
                    expect(ov.contains(u, v)).toBe(u > 0.5 && u < 0.75 && v > 0.4 && v < 0.85);
                }
            }
            // Two section arcs R·Δθ and two rulings Δv·H.
            const want = 2 * 2 * f.k * 0.25 * 1.5 * Math.PI + 2 * 0.45 * 4 * f.k;
            const total = ov.boundary.reduce((s, p) => s + lengthOf(p.point), 0);
            expect(Math.abs(total - want) / want).toBeLessThan(1e-5);
            const R = 2 * f.k;
            for (const p of ov.boundary) for (let i = 0; i <= 8; i++) {
                const L = toLocal(f, p.point(i / 8));
                expect(Math.abs(Math.hypot(L.x, L.y) * f.k - R)).toBeLessThan(1e-9 * R);
            }
        });
    }
});

// ─── Grid kinds ──────────────────────────────────────────────────────

/** A non-rational bicubic dome `z = c − κ(x² + y²)` over `[−2.4, 2.4]²`, optionally mirrored about `z = mirror`. */
function dome(f: Frame, kappa: number, mirror: number | null): { face: Face; at: (u: number, v: number) => Vector3 } {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const x = (i - 1.5) * 1.6, y = (j - 1.5) * 1.6;
            const z = 1 - kappa * (x * x + y * y);
            controls.push(f.map(new Vector3(x, y, mirror === null ? z : 2 * mirror - z)));
            weights.push(1);
        }
    }
    const face = new HalfEdgeMesh().makeRationalBezierBicubicPatchFace(controls, weights);
    if (!face) throw new Error('dome: no face');
    const patch = { type: 'rational-bezier-bicubic' as const, controls, weights };
    return { face, at: (u, v) => pointOnRationalBezierBicubic(patch, Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v))) };
}

describe('ADR-108 K3.2 — grid kinds: the march, on both surfaces to rounding', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] rational bicubic patch × NURBS surface: certified, every end on a domain edge`, () => {
            const a = bicubicPatch(f), b = nurbs(f);
            const res = faceFaceCurvesNow(a.face, b.face);
            const curves = expectOnBoth(res, truthOf(a), truthOf(b));
            expect(ok(res).method).toBe('march');
            expect(ok(res).certified).toBe(true);
            expect(curves.length).toBeGreaterThan(0);
            const onEdge = (uv: [number, number]) => Math.min(...uv.map((x) => Math.min(Math.abs(x), Math.abs(1 - x)))) < 1e-9;
            for (const c of curves) {
                expect(c.form.kind).toBe('marched');
                if (c.closed) continue;
                for (const s of [0, 1]) expect(onEdge(c.uvA(s)) || onEdge(c.uvB(s))).toBe(true);
            }
        });

        it(`[${f.name}] a dome over a cylinder: one closed loop round the wall`, () => {
            const d = dome(f, 0.1, null);
            const cyl = cylinder(f);
            const res = faceFaceCurvesNow(d.face, cyl.face);
            const curves = expectOnBoth(res, { face: d.face, scale: 6 * f.k, at: d.at }, truthOf(cyl));
            expect(ok(res).certified).toBe(true);
            expect(curves).toHaveLength(1);
            expect(curves[0].closed).toBe(true);
            // All the way round the wall: no gap in angle wider than a sample step allows.
            const th = samplesOf(curves[0], 60).map((q) => { const L = toLocal(f, q); return Math.atan2(L.y, L.x); }).sort((p, q) => p - q);
            let gap = th[0] + 2 * Math.PI - th[th.length - 1];
            for (let i = 1; i < th.length; i++) gap = Math.max(gap, th[i] - th[i - 1]);
            expect(gap).toBeLessThan(0.3);
        });

        it(`[${f.name}] the same dome with a hole across the loop: one arc, ends on the hole's sides`, () => {
            const [u0, u1, v0, v1] = [0.02, 0.2, 0.4, 0.6];
            const fx2 = holedDome(f, [u0, u1, v0, v1]);
            const cyl = cylinder(f);
            const res = faceFaceCurvesNow(fx2.face, cyl.face);
            const curves = expectOnBoth(res, { face: fx2.face, scale: 6 * f.k, at: fx2.at }, truthOf(cyl));
            expect(ok(res).unreadableLoops).toBe(0);
            expect(curves).toHaveLength(1);
            expect(curves[0].closed).toBe(false);
            for (let i = 0; i <= 100; i++) {
                const [u, v] = curves[0].uvA(i / 100);
                expect(u > u0 + 1e-9 && u < u1 - 1e-9 && v > v0 + 1e-9 && v < v1 - 1e-9).toBe(false);
            }
            const sides = [0, 1].map((s) => curves[0].uvA(s)[1]).map((v) => Math.min(Math.abs(v - v0), Math.abs(v - v1)));
            for (const sd of sides) expect(sd).toBeLessThan(1e-9);
        });

        it(`[${f.name}] tangent developable × rational bicubic patch: exact on both`, () => {
            const a = tangentDevelopable(f), b = bicubicPatch(f);
            const res = faceFaceCurvesNow(a.face, b.face);
            expectOnBoth(res, truthOf(a), truthOf(b));
            expect(ok(res).method).toBe('march');
        });

        it(`[${f.name}] a patch against the same patch with a hole: the overlap is the patch less the hole`, () => {
            const whole = dome(f, 0.1, null);
            const [u0, u1, v0, v1] = [0.3, 0.55, 0.35, 0.6];
            const holed = holedDome(f, [u0, u1, v0, v1]);
            const res = ok(faceFaceCurvesNow(whole.face, holed.face));
            expect(res.curves).toHaveLength(0);
            const ov = res.overlap;
            expect(ov).not.toBeNull();
            if (!ov) return;
            expect(ov.space).toBe('uv');
            for (let i = 0; i <= 12; i++) {
                for (let j = 0; j <= 12; j++) {
                    const u = 0.031 + (0.94 * i) / 12, v = 0.043 + (0.93 * j) / 12;
                    expect(ov.contains(u, v)).toBe(!(u > u0 && u < u1 && v > v0 && v < v1));
                }
            }
            // The hole's rim is part of the boundary, on both patches.
            const rim = ov.boundary.filter((b) => b.of === 'B' && b.uvA(0.5)[0] > u0 - 1e-6 && b.uvA(0.5)[0] < u1 + 1e-6
                && b.uvA(0.5)[1] > v0 - 1e-6 && b.uvA(0.5)[1] < v1 + 1e-6);
            expect(rim.length).toBe(4);
            for (const b of ov.boundary) {
                for (const s of [0, 0.5, 1]) {
                    const P = b.point(s);
                    expect(whole.at(...b.uvA(s)).distanceTo(P)).toBeLessThan(1e-9 * 6 * f.k);
                    expect(holed.at(...b.uvB(s)).distanceTo(P)).toBeLessThan(1e-9 * 6 * f.k);
                }
            }
        });

        it(`[${f.name}] a strip narrower than a 64th of the patch it lies on: the overlap, not touches`, () => {
            // ABC 00069438: a carve's wall swept on a rim of the host patch it lies on.
            const whole = dome(f, 0.1, null);
            const [u0, u1, v0, v1] = [0.403, 0.411, 0.3, 0.7];
            const strip = domePiece(f, [u0, u1, v0, v1]);
            const res = ok(faceFaceCurvesNow(whole.face, strip));
            expect(res.curves).toHaveLength(0);
            expect(res.contacts).toHaveLength(0);
            const ov = res.overlap;
            expect(ov).not.toBeNull();
            if (!ov) return;
            for (let j = 1; j < 8; j++) {
                const v = v0 + ((v1 - v0) * j) / 8;
                expect(ov.contains((u0 + u1) / 2, v)).toBe(true);
                expect(ov.contains(u0 - 0.01, v)).toBe(false);
                expect(ov.contains(u1 + 0.01, v)).toBe(false);
            }
        });

        it(`[${f.name}] a raised cap (lifted host patch) × a radial post: on both, inside the cap's rim`, () => {
            const fx = liftedHostPatch(f);
            const R = 2.5 * f.k, r = 0.6 * f.k * (2.5 / 2);
            const Pc = fx.at!(0.3, 0.45);
            const Lc = toLocal(f, Pc);
            const thc = Math.atan2(Lc.y, Lc.x);
            const radial = new Vector3(Math.cos(thc), Math.sin(thc), 0);
            const post = cylinderAt(f, new Vector3(Lc.x, Lc.y, Lc.z).addScaledVector(radial, -1), radial, 0.4, 2);
            const res = faceFaceCurvesNow(fx.face, post.face, { faces: fx.mesh.faces });
            const curves = expectOnBoth(res, truthOf(fx), post);
            expect(curves).toHaveLength(1);
            expect(curves[0].closed).toBe(true);
            for (const q of samplesOf(curves[0], 60)) {
                const L = toLocal(f, q);
                let dth = Math.atan2(L.y, L.x) - thc;
                dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
                expect(Math.hypot(R * dth, (L.z - Lc.z) * f.k)).toBeLessThan(r);
            }
        });

        it(`[${f.name}] two domes touching at their apex: one contact, flagged tangent, no curve`, () => {
            const lower = dome(f, 0.1, null);
            const apex = lower.at(0.5, 0.5);
            const upper = dome(f, 0.1, toLocal(f, apex).z);
            const res = ok(faceFaceCurvesNow(lower.face, upper.face));
            expectOnBoth(res, { face: lower.face, scale: 6 * f.k, at: lower.at }, { face: upper.face, scale: 6 * f.k, at: upper.at });
            expect(res.curves).toHaveLength(0);
            expect(res.contacts).toHaveLength(1);
            expect(res.contacts[0].tangent).toBe(true);
            expect(res.contacts[0].point.distanceTo(apex)).toBeLessThan(1e-6 * f.k);
            expect(res.overlap).toBeNull();
        });
    }
});

/** The piece `[u0, u1] × [v0, v1]` of `dome(f, 0.1)` as its own patch (de Casteljau in each direction). */
function domePiece(f: Frame, [u0, u1, v0, v1]: number[]): Face {
    const net: Vector3[][] = [];
    for (let i = 0; i < 4; i++) {
        const row: Vector3[] = [];
        for (let j = 0; j < 4; j++) {
            const x = (i - 1.5) * 1.6, y = (j - 1.5) * 1.6;
            row.push(new Vector3(x, y, 1 - 0.1 * (x * x + y * y)));
        }
        net.push(row);
    }
    // A cubic's part [a, b]: split at b, then the left part at a / b.
    const cut = (c: Vector3[], a: number, b: number): Vector3[] => {
        const split = (q: Vector3[], t: number): [Vector3[], Vector3[]] => {
            let r = q.map((p) => p.clone());
            const L = [r[0]], R = [r[3]];
            for (let k = 1; k <= 3; k++) {
                r = r.slice(1).map((p, i) => r[i].clone().lerp(p, t));
                L.push(r[0]); R.unshift(r[r.length - 1]);
            }
            return [L, R];
        };
        return split(split(c, b)[0], a / b)[1];
    };
    const rows = net.map((row) => cut(row, v0, v1));
    const cols = [0, 1, 2, 3].map((j) => cut(rows.map((r) => r[j]), u0, u1));
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(f.map(cols[j][i]));
    const face = new HalfEdgeMesh().makeRationalBezierBicubicPatchFace(controls, new Array(16).fill(1));
    if (!face) throw new Error('domePiece: no face');
    return face;
}

/** The dome of `dome(f, 0.1)` in its own mesh with a `(u, v)` rectangle punched out. */
function holedDome(f: Frame, [u0, u1, v0, v1]: number[]): { face: Face; at: (u: number, v: number) => Vector3 } {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const x = (i - 1.5) * 1.6, y = (j - 1.5) * 1.6;
            controls.push(f.map(new Vector3(x, y, 1 - 0.1 * (x * x + y * y))));
            weights.push(1);
        }
    }
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
    if (!face) throw new Error('holedDome: no face');
    const patch = { type: 'rational-bezier-bicubic' as const, controls, weights };
    const at = (u: number, v: number) => pointOnRationalBezierBicubic(patch, Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)));
    const ring = handRing(mesh, [at(u0, v0), at(u0, v1), at(u1, v1), at(u1, v0)]);
    mesh.punchHole(face, ring[0]);
    return { face, at };
}

// ─── Refusals and cost ───────────────────────────────────────────────

describe('ADR-108 K3.2 — the refusal, and the cost per pair kind', () => {
    it('a host patch whose host cannot be found is refused (surface-unresolved), naming the face', () => {
        const fx = hostPatch(FRAMES[0]);
        const other = planarSquare(FRAMES[0]).face;
        // No faces map, and the decal's trim cache is cleared by moving it to a fresh object.
        const orphan: Face = Object.assign(Object.create(Object.getPrototypeOf(fx.face)) as Face, fx.face, { surface: { ...fx.face.surface, hostFaceId: 'missing' } as Face['surface'] });
        const res = faceFaceCurvesNow(other, orphan);
        expect(res.kind).toBe('refused');
        if (res.kind === 'refused') { expect(res.reason).toBe('surface-unresolved'); expect(res.face).toBe('B'); }
    });

    it('evaluations per pair kind (axis-aligned frame)', () => {
        const f = FRAMES[0];
        const rows: Array<[string, FaceFaceIntersection]> = [];
        const sq = planarSquare(f);
        const wall = planarQuad(f, [new Vector3(0.5, -2, -1), new Vector3(0.5, 2.5, -1), new Vector3(0.5, 2.5, 1), new Vector3(0.5, -2, 1)]);
        rows.push(['flat × flat', faceFaceCurvesNow(sq.face, wall)]);
        const cyl = cylinder(f);
        const z = (y: number) => 2 + 0.4 * y;
        const plate = planarQuad(f, [new Vector3(-3, -3, z(-3)), new Vector3(1, -3, z(-3)), new Vector3(1, 3, z(3)), new Vector3(-3, 3, z(3))]);
        rows.push(['flat × cylinder', faceFaceCurvesNow(plate, cyl.face)]);
        const bar = cylinderAt(f, new Vector3(-4, 0.5, 2), new Vector3(1, 0, 0), 1, 8);
        rows.push(['cylinder × cylinder', faceFaceCurvesNow(cyl.face, bar.face)]);
        rows.push(['bicubic × NURBS', faceFaceCurvesNow(bicubicPatch(f).face, nurbs(f).face)]);
        rows.push(['dome × cylinder', faceFaceCurvesNow(dome(f, 0.1, null).face, cyl.face)]);
        const lines: string[] = [];
        for (const [name, r] of rows) {
            const res = ok(r);
            lines.push(`${name}: ${res.evaluations} surface evaluations, ${res.ruledResiduals} ADR-106 residuals`);
            // Generous ceilings: the march is the most expensive.
            expect(res.evaluations).toBeLessThan(2_000_000);
        }
        console.log(lines.join('\n'));
    });
});
