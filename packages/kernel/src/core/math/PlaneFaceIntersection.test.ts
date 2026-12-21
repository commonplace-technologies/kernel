/**
 * ADR-108 K3.1 — `intersectPlaneFace`, a plane against a face.
 *
 * Every surface kind, in three frames (axis-aligned; rotated about a skew
 * axis and well off the origin; building scale), through planes whose
 * section is known in closed form in the fixture's local frame: the line
 * across a holed square, the cylinder's ellipse / circle / two rulings /
 * tangent ruling, the cone's ellipse / parabola / hyperbola, a ruling
 * lying in a twisted quad, the grid kinds' traces, holes in a grid face,
 * a trimmed-rail wall, a decal and a raised cap, the coplanar overlap, a
 * tangent contact, no-hit controls and the two refusals.
 *
 * Ground truth is never the solver: every returned point is checked
 * against the plane's equation, the surface's implicit equation where it
 * has one (distance from a cylinder's axis, a cone's half-angle), and an
 * independent production evaluator of the surface at the reported
 * `(u, v)` (the rail samplers, the tangent-developable and rational-patch
 * evaluators, the NURBS decomposition). Conic pieces are re-evaluated by
 * the production rational Bézier evaluator.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { TORSAL_HOSTS, surfaceOf } from '../half-edge/TorsalDecal.testutil';
import { pointOnRationalBezierGeneral } from './BezierGeneralMath';
import { intersectCurveFace } from './CurveSurfaceIntersection';
import { localBox, monogonHost, refit } from '../bsp/TrimmedRailRefit.testutil';
import {
    intersectPlaneFace, type PlaneFaceCurve, type PlaneFaceIntersection, type PlaneInput,
} from './PlaneFaceIntersection';
import {
    FRAMES, bicubicPatch, cone, cylinder, developableBezier, handFace, handRing, hostPatch, liftedHostPatch, nurbs, planarDisc,
    planarSquare, tangentDevelopable, trimmedRail, twistedQuad, type Fixture, type Frame,
} from './CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Helpers ─────────────────────────────────────────────────────────

/** A plane through the fixture's local point `p` with local normal `n`. */
function localPlane(f: Frame, p: Vector3, n: Vector3): PlaneInput {
    return { point: f.map(p), normal: f.dir(n.clone().normalize()) };
}

function curvesOf(res: PlaneFaceIntersection): PlaneFaceCurve[] {
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') throw new Error(`refused: ${res.message}`);
    return res.curves;
}

const SAMPLES = 24;

/**
 * Every returned point lies on the plane (its equation), on the surface
 * (implicit equation / independent evaluator at the reported `(u, v)`).
 */
function expectExact(res: PlaneFaceIntersection, fx: Fixture, pl: PlaneInput): PlaneFaceCurve[] {
    const curves = curvesOf(res);
    const tol = 1e-9 * fx.scale;
    const n = pl.normal.clone().normalize();
    for (const c of curves) {
        for (let i = 0; i <= SAMPLES; i++) {
            const s = i / SAMPLES;
            const P = c.point(s);
            expect(Math.abs(P.clone().sub(pl.point).dot(n))).toBeLessThan(tol);
            if (fx.implicit) expect(fx.implicit(P)).toBeLessThan(tol);
            if (fx.at) {
                const [u, v] = c.uv(s);
                expect(fx.at(u, v).distanceTo(P)).toBeLessThan(tol);
            }
        }
    }
    if (res.kind === 'intersection') {
        for (const k of res.contacts) {
            expect(Math.abs(k.point.clone().sub(pl.point).dot(n))).toBeLessThan(tol);
            if (fx.at) expect(fx.at(k.u, k.v).distanceTo(k.point)).toBeLessThan(tol);
        }
    }
    return curves;
}

/** The (semi-)axes of an ellipse from its conjugate pair: √eig of the Gram matrix. */
function semiAxes(U: Vector3, V: Vector3): [number, number] {
    const p = U.dot(U), q = V.dot(V), r = U.dot(V);
    const m = (p + q) / 2, d = Math.hypot((p - q) / 2, r);
    return [Math.sqrt(m + d), Math.sqrt(m - d)];
}

/** Nearest distance from `q` to a record (dense sample, then a golden-section refine). */
function distanceTo(c: PlaneFaceCurve, q: Vector3): number {
    let best = 0, bestD = Infinity;
    const N = 400;
    for (let i = 0; i <= N; i++) {
        const d = c.point(i / N).distanceTo(q);
        if (d < bestD) { bestD = d; best = i / N; }
    }
    let a = Math.max(0, best - 1 / N), b = Math.min(1, best + 1 / N);
    for (let k = 0; k < 80; k++) {
        const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
        if (c.point(m1).distanceTo(q) < c.point(m2).distanceTo(q)) b = m2; else a = m1;
    }
    return Math.min(bestD, c.point((a + b) / 2).distanceTo(q));
}

/** A local (unit) vector perpendicular to `n`. */
function perp(n: Vector3): Vector3 {
    const t = Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    return t.cross(n).normalize();
}

// ─── Plane × flat face ───────────────────────────────────────────────

describe('ADR-108 K3.1 — plane × flat face: the line of the two planes, clipped', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a line across a square, through its hole: two segments, ends on the boundary`, () => {
            const fx = planarSquare(f);
            const pl = localPlane(f, new Vector3(0.5, 0, 0), new Vector3(1, 0, 0.3));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves.map((c) => c.kind)).toEqual(['segment', 'segment']);
            const ends = curves.map((c) => [c.point(0), c.point(1)]);
            const want = [[[0.5, -3], [0.5, -0.5]], [[0.5, 1.5], [0.5, 3]]].map((s) => s.map(([x, y]) => f.map(new Vector3(x, y, 0))));
            for (const w of want) {
                expect(ends.some((e) => (e[0].distanceTo(w[0]) < 1e-10 * fx.scale && e[1].distanceTo(w[1]) < 1e-10 * fx.scale)
                    || (e[0].distanceTo(w[1]) < 1e-10 * fx.scale && e[1].distanceTo(w[0]) < 1e-10 * fx.scale))).toBe(true);
            }
        });

        it(`[${f.name}] a line clear of the hole: one segment, wall to wall`, () => {
            const fx = planarSquare(f);
            const pl = localPlane(f, new Vector3(-2, 0, 0), new Vector3(1, 0.2, -0.4).normalize());
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            // x = −2 + 0.2·(−y)… the line 1·x + 0.2·y = −2 meets y = ±3 at x = −2 ∓ 0.6.
            const a = f.map(new Vector3(-2.6, 3, 0)), b = f.map(new Vector3(-1.4, -3, 0));
            const [p, q] = [curves[0].point(0), curves[0].point(1)];
            expect(Math.min(p.distanceTo(a) + q.distanceTo(b), p.distanceTo(b) + q.distanceTo(a))).toBeLessThan(1e-10 * fx.scale);
        });

        it(`[${f.name}] a flat ruled quad (ADR-003): a segment, reported in its rail-pair (u, v)`, () => {
            const mesh = new HalfEdgeMesh();
            const P = (x: number, y: number) => f.map(new Vector3(x, y, 0));
            const face = handFace(mesh, [P(-2, -1), P(3, -1), P(2, 2), P(-1, 2)], (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
            const o = f.map(new Vector3()), nz = f.dir(new Vector3(0, 0, 1));
            const fx: Fixture = {
                name: 'flat ruled quad', mesh, face, scale: 5 * f.k, target: { p: o, n: nz },
                implicit: (q) => Math.abs(q.clone().sub(o).dot(nz)), at: (u, v) => surfaceAt(face, u, v),
            };
            const pl = localPlane(f, new Vector3(0, 0.5, 0), new Vector3(0, 1, 0.4));
            const curves = expectExact(intersectPlaneFace(pl, face), fx, pl);
            expect(curves).toHaveLength(1);
            expect(curves[0].kind).toBe('segment');
            // y = 0.5 meets the slanted sides x = −2 + y/3·… : (−1.5, 0.5) and (2.5, 0.5).
            const a = P(-1.5, 0.5), b = P(2.5, 0.5);
            const [p0, p1] = [curves[0].point(0), curves[0].point(1)];
            expect(Math.min(p0.distanceTo(a) + p1.distanceTo(b), p0.distanceTo(b) + p1.distanceTo(a))).toBeLessThan(1e-10 * fx.scale);
        });

        it(`[${f.name}] a chord of a disc (arc boundary, closed form)`, () => {
            const fx = planarDisc(f);
            const pl = localPlane(f, new Vector3(1, 0, 0), new Vector3(1, 0, 0.5));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const h = Math.sqrt(6.25 - 1);
            expect(curves[0].point(0).distanceTo(curves[0].point(1))).toBeCloseTo(2 * h * f.k, 9);
        });
    }
});

// ─── Plane × cylinder ────────────────────────────────────────────────

describe('ADR-108 K3.1 — plane × right circular cylinder: ellipse, circle, rulings', () => {
    for (const f of FRAMES) {
        const R = 2 * f.k;
        it(`[${f.name}] oblique: one closed ellipse, semi-axes R and R / cos α`, () => {
            const fx = cylinder(f);
            const al = 0.3;
            const pl = localPlane(f, new Vector3(0, 0, 2), new Vector3(Math.sin(al), 0, Math.cos(al)));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'ellipse') throw new Error(`expected an ellipse, got ${c.kind}`);
            expect(c.closed).toBe(true);
            expect(c.tangent).toBe(false);
            expect(Math.abs(c.sweepAngle)).toBeCloseTo(2 * Math.PI, 12);
            expect(c.center.distanceTo(f.map(new Vector3(0, 0, 2)))).toBeLessThan(1e-10 * fx.scale);
            const [a1, a2] = semiAxes(c.axisU, c.axisV);
            expect(a1 / (R / Math.cos(al))).toBeCloseTo(1, 12);
            expect(a2 / R).toBeCloseTo(1, 12);
        });

        it(`[${f.name}] square to the axis: a circle of radius R`, () => {
            const fx = cylinder(f);
            const pl = localPlane(f, new Vector3(0.4, -0.3, 1.3), new Vector3(0, 0, 1));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'circle') throw new Error(`expected a circle, got ${c.kind}`);
            expect(c.closed).toBe(true);
            expect(c.radius / R).toBeCloseTo(1, 12);
            expect(c.center.distanceTo(f.map(new Vector3(0, 0, 1.3)))).toBeLessThan(1e-10 * fx.scale);
        });

        it(`[${f.name}] parallel to the axis: two whole rulings`, () => {
            const fx = cylinder(f);
            const pl = localPlane(f, new Vector3(0.7, 0, 0), new Vector3(1, 0, 0));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves.map((c) => c.kind)).toEqual(['ruling', 'ruling']);
            const y = Math.sqrt(4 - 0.49);
            for (const sy of [y, -y]) {
                const a = f.map(new Vector3(0.7, sy, 0)), b = f.map(new Vector3(0.7, sy, 4));
                expect(curves.some((c) => Math.min(
                    c.point(0).distanceTo(a) + c.point(1).distanceTo(b),
                    c.point(0).distanceTo(b) + c.point(1).distanceTo(a),
                ) < 1e-9 * fx.scale)).toBe(true);
            }
            expect(curves.every((c) => !c.tangent)).toBe(true);
        });

        it(`[${f.name}] tangent to the wall: one ruling, flagged tangent`, () => {
            const fx = cylinder(f);
            const pl = localPlane(f, new Vector3(2, 0, 0), new Vector3(1, 0, 0));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            expect(curves[0].kind).toBe('ruling');
            expect(curves[0].tangent).toBe(true);
            expect(curves[0].point(0).distanceTo(f.map(new Vector3(2, 0, 0))) + curves[0].point(1).distanceTo(f.map(new Vector3(2, 0, 4))))
                .toBeLessThan(1e-6 * fx.scale);
        });
    }
});

// ─── Plane × cone ────────────────────────────────────────────────────

describe('ADR-108 K3.1 — plane × cone (frustum R 2 → 1 over H 4): ellipse, parabola, hyperbola', () => {
    /** Each conic piece, read by the production rational Bézier evaluator, lies on plane and cone. */
    function expectPiecesExact(c: PlaneFaceCurve, fx: Fixture, pl: PlaneInput) {
        if (c.kind !== 'conic-rational-bezier') throw new Error(`expected a conic, got ${c.kind}`);
        const n = pl.normal.clone().normalize();
        for (const p of c.pieces) {
            expect(p.weights[0]).toBe(1);
            expect(p.weights[2]).toBe(1);
            for (let i = 0; i <= 10; i++) {
                const P = pointOnRationalBezierGeneral({ type: 'rational-bezier-general', controls: p.controls, weights: p.weights }, i / 10);
                expect(Math.abs(P.clone().sub(pl.point).dot(n))).toBeLessThan(1e-9 * fx.scale);
                expect(fx.implicit!(P)).toBeLessThan(1e-9 * fx.scale);
            }
        }
    }
    /** The record's ends lie on the frustum's two rims (z = 0 and z = 4, local). */
    function endsOnRims(c: PlaneFaceCurve, f: Frame) {
        const axis = f.dir(new Vector3(0, 0, 1)), o = f.map(new Vector3());
        const z = (P: Vector3) => P.clone().sub(o).dot(axis) / f.k;
        const zs = [z(c.point(0)), z(c.point(1))].sort((a, b) => a - b);
        expect(zs[0]).toBeCloseTo(0, 9);
        expect(zs[1]).toBeCloseTo(4, 9);
    }

    for (const f of FRAMES) {
        it(`[${f.name}] tilted 0.2 rad off square: one closed ellipse`, () => {
            const fx = cone(f);
            const pl = localPlane(f, new Vector3(0, 0, 2), new Vector3(Math.sin(0.2), 0, Math.cos(0.2)));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            expect(curves[0].kind).toBe('ellipse');
            expect(curves[0].closed).toBe(true);
        });

        it(`[${f.name}] square to the axis: a circle of the cone's radius there`, () => {
            const fx = cone(f);
            const pl = localPlane(f, new Vector3(0, 0, 2), new Vector3(0, 0, 1));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'circle') throw new Error(`expected a circle, got ${c.kind}`);
            expect(c.radius / (1.5 * f.k)).toBeCloseTo(1, 12);
        });

        it(`[${f.name}] parallel to a generator: two parabola arcs, rim to rim`, () => {
            const fx = cone(f);
            // 4x + z = 4: parallel to the generator (2, 0, 0) → (1, 0, 4).
            const pl = localPlane(f, new Vector3(1, 0, 0), new Vector3(4, 0, 1));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(2);
            for (const c of curves) {
                expect(c.kind === 'conic-rational-bezier' && c.conic).toBe('parabola');
                expectPiecesExact(c, fx, pl);
                endsOnRims(c, f);
            }
        });

        it(`[${f.name}] parallel to the axis: two hyperbola arcs, rim to rim`, () => {
            const fx = cone(f);
            const pl = localPlane(f, new Vector3(0.5, 0, 0), new Vector3(1, 0, 0));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(2);
            for (const c of curves) {
                expect(c.kind === 'conic-rational-bezier' && c.conic).toBe('hyperbola');
                expectPiecesExact(c, fx, pl);
                endsOnRims(c, f);
            }
        });
    }
});

// ─── Plane × general rail pairs (per-u, exact by construction) ───────

describe('ADR-108 K3.1 — plane × twisted quad and developable Bézier: traced per ruling', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] twisted quad, a plane across its rulings: one traced curve, side to side`, () => {
            const fx = twistedQuad(f);
            const pl = localPlane(f, new Vector3(0, 0.3, 0), new Vector3(0.2, 1, 0.15));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            expect(c.kind === 'traced' && c.method).toBe('per-u');
            expect(c.kind === 'traced' && c.certified).toBe(true);
            const us = [c.uv(0)[0], c.uv(1)[0]].sort((a, b) => a - b);
            expect(us[0]).toBe(0);
            expect(us[1]).toBe(1);
        });

        it(`[${f.name}] twisted quad, a plane holding one ruling: that ruling, whole`, () => {
            const fx = twistedQuad(f);
            const pl = localPlane(f, new Vector3(0.7, 0, 0), new Vector3(1, 0, 0));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'ruling') throw new Error(`expected a ruling, got ${c.kind}`);
            expect(c.v0).toBe(0);
            expect(c.v1).toBe(1);
            expect(c.tangent).toBe(false);
            // Ruling x = 0.7 runs y = −2 → 2 (local).
            const ys = [c.point(0), c.point(1)].map((P) => P.clone().sub(f.map(new Vector3())).dot(f.dir(new Vector3(0, 1, 0))) / f.k).sort((a, b) => a - b);
            expect(ys[0]).toBeCloseTo(-2, 9);
            expect(ys[1]).toBeCloseTo(2, 9);
        });

        it(`[${f.name}] developable Bézier, a plane across its rulings: one traced curve`, () => {
            const fx = developableBezier(f);
            const pl = localPlane(f, new Vector3(0, 0, 1.5), new Vector3(0.1, 0.05, 1));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            expect(curves[0].kind === 'traced' && curves[0].method).toBe('per-u');
        });
    }
});

// ─── Plane × grid kinds (the march) ──────────────────────────────────

describe('ADR-108 K3.1 — plane × grid kinds: traced, certified, exact to rounding', () => {
    for (const f of FRAMES) {
        // The tangent developable `c(t) + s·c′(t)` is ruled (linear in s), so
        // it is solved per ruling; the patch kinds are marched.
        for (const [make, method] of [[tangentDevelopable, 'per-u'], [bicubicPatch, 'march'], [nurbs, 'march']] as const) {
            it(`[${f.name}] ${make(f).name}: a plane through a point of it, holding its normal (${method})`, () => {
                const fx = make(f);
                const { p, n } = fx.target;
                const pl: PlaneInput = { point: p, normal: perp(n) };
                const res = intersectPlaneFace(pl, fx.face);
                const curves = expectExact(res, fx, pl);
                expect(res.kind === 'intersection' && res.method).toBe(method === 'march' ? 'march' : 'rail-pair');
                expect(res.kind === 'intersection' && res.certified).toBe(true);
                expect(curves.length).toBeGreaterThan(0);
                for (const c of curves) {
                    expect(c.kind === 'traced' && c.method).toBe(method);
                    expect(c.kind === 'traced' && c.certified).toBe(true);
                }
                expect(Math.min(...curves.map((c) => distanceTo(c, p)))).toBeLessThan(1e-8 * fx.scale);
            });
        }

        it(`[${f.name}] tangent developable, the tangent plane along a generator: that generator, flagged tangent`, () => {
            const fx = tangentDevelopable(f);
            const at = fx.at!;
            const t = 0.45, h = 1e-4;
            // Developable: one tangent plane along the whole generator t.
            const st = at(t + h, 0.7).sub(at(t - h, 0.7)), ss = at(t, 0.9).sub(at(t, 0.5));
            const pl: PlaneInput = { point: at(t, 0.7), normal: st.cross(ss).normalize() };
            const res = intersectPlaneFace(pl, fx.face);
            const curves = expectExact(res, fx, pl);
            const rulings = curves.filter((c) => c.kind === 'ruling');
            expect(rulings).toHaveLength(1);
            const r = rulings[0];
            if (r.kind !== 'ruling') throw new Error('not a ruling');
            expect(r.tangent).toBe(true);
            expect(r.u).toBeCloseTo(t, 4);
            // The whole generator, s 0.3 → 1.2.
            expect(r.v0).toBeCloseTo(0.3, 12);
            expect(r.v1).toBeCloseTo(1.2, 12);
        });

        for (const make of [bicubicPatch, nurbs]) {
            it(`[${f.name}] ${make(f).name} with a hole: the curve is cut at the hole's edges`, () => {
                const fx = make(f);
                const at = fx.at!;
                const [u0, u1, v0, v1] = make === nurbs ? [0.3, 0.7, 0.35, 0.65] : [0.35, 0.55, 0.4, 0.6];
                const ring = handRing(fx.mesh, [at(u0, v0), at(u0, v1), at(u1, v1), at(u1, v0)]);
                fx.mesh.punchHole(fx.face, ring[0]);
                const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, h = 1e-5;
                const su = at(um + h, vm).sub(at(um - h, vm)), sv = at(um, vm + h).sub(at(um, vm - h));
                const ns = su.clone().cross(sv).normalize();
                const pl: PlaneInput = { point: at(um, vm), normal: ns.clone().cross(su).normalize() };
                const res = intersectPlaneFace(pl, fx.face);
                const curves = expectExact(res, fx, pl);
                expect(res.kind === 'intersection' && res.unreadableLoops).toBe(0);
                expect(curves).toHaveLength(2);
                // Nothing inside the hole; each piece ends on one of its sides u = u0, u = u1.
                const sides: number[] = [];
                for (const c of curves) {
                    for (let i = 0; i <= SAMPLES; i++) {
                        const [u, v] = c.uv(i / SAMPLES);
                        const deep = u > u0 + 1e-9 && u < u1 - 1e-9 && v > v0 + 1e-9 && v < v1 - 1e-9;
                        expect(deep).toBe(false);
                    }
                    for (const s of [0, 1]) {
                        const u = c.uv(s)[0];
                        if (Math.abs(u - u0) < 1e-9) sides.push(0);
                        if (Math.abs(u - u1) < 1e-9) sides.push(1);
                    }
                }
                expect(sides.sort()).toEqual([0, 1]);
            });
        }

        it(`[${f.name}] rational bicubic dome, the tangent plane at a point: one contact, flagged`, () => {
            const fx = bicubicPatch(f);
            const { p, n } = fx.target;
            const pl: PlaneInput = { point: p, normal: n };
            const res = intersectPlaneFace(pl, fx.face);
            const curves = expectExact(res, fx, pl);
            if (res.kind !== 'intersection') throw new Error('refused');
            expect(curves).toHaveLength(0);
            expect(res.contacts).toHaveLength(1);
            expect(res.contacts[0].tangent).toBe(true);
            expect(res.contacts[0].point.distanceTo(p)).toBeLessThan(1e-6 * fx.scale);
        });
    }
});

// ─── Rail pairs with their own trims ─────────────────────────────────

describe('ADR-108 K3.1 — trimmed-rail walls, decals and raised caps', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] trimmed-rail (u 0.15–0.75 of a 270° band): a circle arc, cut at its sides`, () => {
            const fx = trimmedRail(f);
            const pl = localPlane(f, new Vector3(0, 0, 2), new Vector3(0, 0, 1));
            const curves = expectExact(intersectPlaneFace(pl, fx.face), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'circle') throw new Error(`expected a circle, got ${c.kind}`);
            expect(c.closed).toBe(false);
            expect(Math.abs(c.sweepAngle)).toBeCloseTo(0.6 * 1.5 * Math.PI, 9);
            const us = [c.uv(0)[0], c.uv(1)[0]].sort((a, b) => a - b);
            expect(us[0]).toBeCloseTo(0.15, 9);
            expect(us[1]).toBeCloseTo(0.75, 9);
        });

        it(`[${f.name}] trimmed-rail, a plane below its trim: nothing`, () => {
            const fx = trimmedRail(f);
            const pl = localPlane(f, new Vector3(0, 0, 0.4), new Vector3(0, 0, 1));
            expect(curvesOf(intersectPlaneFace(pl, fx.face))).toHaveLength(0);
        });

        it(`[${f.name}] a developed-circle decal (r = 0.6): the arc through its center spans 2r on the wall`, () => {
            const fx = hostPatch(f);
            const axis = f.dir(new Vector3(0, 0, 1));
            const pl: PlaneInput = { point: fx.target.p, normal: axis };
            const res = intersectPlaneFace(pl, fx.face, { faces: fx.mesh.faces });
            const curves = expectExact(res, fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'circle') throw new Error(`expected a circle, got ${c.kind}`);
            expect(Math.abs(c.sweepAngle) * c.radius).toBeCloseTo(2 * 0.6 * f.k, 8);

            // The wall around it: the rest of the circle, one arc across the seam.
            const wall = intersectPlaneFace(pl, fx.wall, { faces: fx.mesh.faces });
            const wc = expectExact(wall, { ...fx, face: fx.wall }, pl);
            expect(wc).toHaveLength(1);
            const w = wc[0];
            if (w.kind !== 'circle') throw new Error(`expected a circle, got ${w.kind}`);
            expect(w.closed).toBe(false);
            expect(Math.abs(w.sweepAngle) * w.radius).toBeCloseTo(2 * Math.PI * 2 * f.k - 2 * 0.6 * f.k, 8);
        });

        it(`[${f.name}] a raised cap (offset 0.5 off R = 2): a circle of radius R + d over the decal's angle`, () => {
            const fx = liftedHostPatch(f);
            const axis = f.dir(new Vector3(0, 0, 1));
            const pl: PlaneInput = { point: fx.target.p, normal: axis };
            const curves = expectExact(intersectPlaneFace(pl, fx.face, { faces: fx.mesh.faces }), fx, pl);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            if (c.kind !== 'circle') throw new Error(`expected a circle, got ${c.kind}`);
            expect(c.radius / (2.5 * f.k)).toBeCloseTo(1, 12);
            expect(Math.abs(c.sweepAngle)).toBeCloseTo((2 * 0.6) / 2, 8);
        });
    }
});

// The lifted surface of a torsal wall is now a rail pair (the
// wall's rows lifted, `offsetRailPair`), so the section is read off it
// ruling by ruling instead of marched.
describe('ADR-108 K3.1 — a raised cap on an oblique (torsal) cylinder: the section on the lifted surface', () => {
    /** Distance from `q` to a polyline. */
    function toPolyline(q: Vector3, pts: readonly Vector3[]): number {
        let best = Infinity;
        for (let i = 0; i + 1 < pts.length; i++) {
            const a = pts[i], ab = pts[i + 1].clone().sub(a);
            const t = Math.min(1, Math.max(0, q.clone().sub(a).dot(ab) / ab.lengthSq()));
            best = Math.min(best, a.clone().addScaledVector(ab, t).distanceTo(q));
        }
        return best;
    }

    // The torsal hosts at the origin and tilted, off-origin, at building scale.
    for (const make of [TORSAL_HOSTS[0], TORSAL_HOSTS[2]]) {
        it(`${make().name}: traced, certified, exact, ending on the cap's rim`, () => {
            const h = make();
            const { disc } = imprintDevelopedCircle(h.mesh, h.wall, h.center, h.r);
            const out: { topFace?: Face } = {};
            h.mesh.extrudeFace(disc, 0.1 * h.r, out);
            const cap = out.topFace!;
            if (cap.surface.kind !== 'host-patch' || cap.surface.offset === 0) throw new Error('no lifted cap');
            const off = cap.surface.offset;
            const hd = developedArcImplOrNull()!.developHost(h.wall);
            if (!hd.ok) throw new Error('the wall does not develop');
            const S = surfaceOf(h.wall);
            const at = (u: number, v: number) => S(u, v).addScaledVector(hd.frontNormal(u, v), off);
            const [uc, vc] = h.center;
            const e = 1e-5;
            const n = at(uc + e, vc).sub(at(uc - e, vc)).cross(at(uc, vc + e).sub(at(uc, vc - e))).normalize();
            const p = at(uc, vc);
            const pl: PlaneInput = { point: p, normal: perp(n) };
            const fx: Fixture = { name: h.name, mesh: h.mesh, face: cap, scale: h.scale, target: { p, n }, at };
            const res = intersectPlaneFace(pl, cap, { faces: h.mesh.faces });
            const curves = expectExact(res, fx, pl);
            expect(res.kind === 'intersection' && res.method).toBe('rail-pair');
            expect(res.kind === 'intersection' && res.certified).toBe(true);
            expect(curves).toHaveLength(1);
            const c = curves[0];
            expect(distanceTo(c, p)).toBeLessThan(1e-8 * h.scale);
            const rim = tessellateHalfEdge(cap.outerLoop!, 1e-7 * h.scale, h.mesh);
            for (const s of [0, 1]) expect(toPolyline(c.point(s), rim)).toBeLessThan(1e-5 * h.scale);
        });
    }
});

// ─── Overlap, no-hit, refusals ───────────────────────────────────────

describe('ADR-108 K3.1 — the face in the plane, no-hit controls, refusals', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a face lying in the plane returns its region, flagged coplanar`, () => {
            const fx = planarSquare(f);
            const pl = localPlane(f, new Vector3(1.7, -0.4, 0), new Vector3(0, 0, -1));
            const res = intersectPlaneFace(pl, fx.face);
            if (res.kind !== 'intersection') throw new Error('refused');
            expect(res.curves).toHaveLength(0);
            expect(res.coplanar?.coplanar).toBe(true);
            expect(res.coplanar?.space).toBe('plane');
            expect(res.coplanar?.region.holes).toHaveLength(1);
            expect(Math.abs(res.coplanar!.frame!.normal.dot(pl.normal))).toBeCloseTo(1, 12);
        });

        it(`[${f.name}] no hit: a plane parallel to a face, a plane clear of a cylinder, a plane over a patch`, () => {
            const sq = planarSquare(f);
            const r1 = intersectPlaneFace(localPlane(f, new Vector3(0, 0, 0.5), new Vector3(0, 0, 1)), sq.face);
            expect(r1).toMatchObject({ kind: 'intersection', curves: [], contacts: [], coplanar: null });
            const cy = cylinder(f);
            const r2 = intersectPlaneFace(localPlane(f, new Vector3(2.3, 0, 0), new Vector3(1, 0, 0)), cy.face);
            expect(r2).toMatchObject({ kind: 'intersection', curves: [], contacts: [], coplanar: null });
            const bp = bicubicPatch(f);
            const r3 = intersectPlaneFace(localPlane(f, new Vector3(0, 0, 6), new Vector3(0, 0, 1)), bp.face);
            expect(r3).toMatchObject({ kind: 'intersection', curves: [], contacts: [], coplanar: null });
        });
    }

    it('a zero normal is `degenerate-plane`', () => {
        const fx = planarSquare(FRAMES[0]);
        expect(intersectPlaneFace({ point: new Vector3(), normal: new Vector3() }, fx.face)).toMatchObject({ kind: 'refused', reason: 'degenerate-plane' });
    });

    it('a host-patch whose host cannot be found is `surface-unresolved`', () => {
        const fx = hostPatch(FRAMES[0]);
        const orphan: Face = Object.assign(Object.create(Object.getPrototypeOf(fx.face)) as Face, fx.face, { surface: { kind: 'host-patch' as const, hostFaceId: 'missing', offset: 0 } });
        expect(intersectPlaneFace({ point: fx.target.p, normal: new Vector3(0, 0, 1) }, orphan)).toMatchObject({ kind: 'refused', reason: 'surface-unresolved' });
    });
});

// ─── A closed band whose rim runs more than half way round ───────────

describe('ADR-108 K5 — a re-fitted wall with a slot: its rim arcs are read the long way round', () => {
    // A cylinder (R 2, H 4) with a slot cut through its side (x ≥ 1.2,
    // |y| ≤ 0.8), re-fitted: the wall is ONE closed-band `trimmed-rail`
    // face whose rim arcs run 312° round the band. Reading each vertex's
    // `u` nearest the one before read those arcs the short way, so the
    // face was taken to be the slot: a plane cut the slot's arc, and a ray
    // through the slot hit the wall.
    for (const f of FRAMES) {
        it(`[${f.name}] the plane z = 1.7 meets the wall on the long arc; a ray through the slot meets only the far wall`, () => {
            const R = 2 * f.k, H = 4 * f.k;
            const center = f.map(new Vector3()), axis = f.dir(new Vector3(0, 0, 1));
            const host = monogonHost('cyl', { radius: R, height: H, center, axis });
            const { mesh } = refit(host, localBox(host, new Vector3(1.2 * f.k, -0.8 * f.k, -f.k), new Vector3(3 * f.k, 0.8 * f.k, H + f.k)));
            const wall = [...mesh.faces.values()].find((fc) => fc.surface.kind === 'trimmed-rail');
            if (!wall) throw new Error('no trimmed-rail wall');
            const local = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(host.frame);
            const pl: PlaneInput = { point: local(0, 0, 1.7 * f.k), normal: f.dir(new Vector3(0, 0, 1)) };
            const res = intersectPlaneFace(pl, wall, { faces: mesh.faces });
            const curves = curvesOf(res);
            expect(curves).toHaveLength(1);
            // Its middle is on the far side from the slot, and it is the
            // arc between the slot's two edges the long way: 2π − 2·asin(0.4).
            const inv = host.frame.clone().invert();
            const mid = curves[0].point(0.5).applyMatrix4(inv);
            expect(mid.x).toBeLessThan(-0.99 * R);
            const c = curves[0];
            if (c.kind !== 'circle') throw new Error(`expected a circle arc, got ${c.kind}`);
            expect(Math.abs(c.sweepAngle)).toBeCloseTo(2 * Math.PI - 2 * Math.asin(0.4), 9);
            // A ray through the slot (along −x from outside, at y = 0)
            // meets the wall only on the far side.
            const through = intersectCurveFace({ type: 'ray', origin: local(5 * f.k, 0, 2 * f.k), direction: new Vector3(-1, 0, 0).transformDirection(host.frame) }, wall, { faces: mesh.faces });
            if (through.kind !== 'intersection') throw new Error('refused');
            const hits = through.points.filter((p) => p.inside).map((p) => p.point.clone().applyMatrix4(inv));
            expect(hits).toHaveLength(1);
            expect(hits[0].x).toBeCloseTo(-R, 6);
        });
    }
});
