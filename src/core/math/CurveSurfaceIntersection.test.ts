/**
 * ADR-108 K2 — `intersectCurveFace`, the curve × face pierce.
 *
 * Every curve kind against every surface kind, in three frames, through a
 * known point of the face's material; then the cases that decide the
 * answer's shape: holes (inside / just outside), tangential contact,
 * curves lying in the face (overlap intervals, split by the trim), a line
 * through a cylinder and through a hole straddling a closed band's seam,
 * and no-hit controls.
 *
 * Ground truth is never the solver: each hit is checked against the
 * curve's production evaluator at the reported `t`, the surface's implicit
 * equation where it has one (plane, cylinder, cone), and an independent
 * production evaluator of the surface at the reported `(u, v)` (the rail
 * samplers, the tangent-developable and rational-patch evaluators, the
 * NURBS decomposition).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve, BezierCurve, BezierGeneralEdgeCurve, RationalBezierCubic, RationalBezierGeneralEdgeCurve } from '../half-edge/EdgeCurve';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { pointOnArc } from './ArcMath';
import { pointOnBezier } from './BezierMath';
import { pointOnRationalBezier } from './RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from './BezierGeneralMath';
import {
    intersectCurveFace, type CurveFaceInput, type CurveFaceIntersection, type CurveFacePierce,
} from './CurveSurfaceIntersection';
import {
    FRAMES, SURFACES, bicubicPatch, cylinder, handRing, hostPatch, nurbs, planarSquare, trimmedRail, type Fixture,
} from './CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Curves through a point ──────────────────────────────────────────

/** A unit vector perpendicular to `n`. */
function perp(n: Vector3): Vector3 {
    const t = Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    return t.cross(n).normalize();
}

interface CurveCase {
    name: string;
    /** A curve through `p`, crossing along `dir` there; `w ⟂ dir`, `L` a length. */
    make(p: Vector3, dir: Vector3, w: Vector3, L: number): CurveFaceInput;
    /** The curve's production evaluator at the reported `t`. */
    at(c: CurveFaceInput, t: number): Vector3;
}

/** Shift every control so the curve passes through `p` at `t`. */
function through<T extends { controls: readonly Vector3[] }>(c: T, p: Vector3, eval0: (c: T) => Vector3): T {
    const d = p.clone().sub(eval0(c));
    for (const q of c.controls) q.add(d);
    return c;
}

const CURVES: CurveCase[] = [
    {
        name: 'line',
        make: (p, dir, _w, L) => ({ type: 'line', start: p.clone().addScaledVector(dir, -1.3 * L), end: p.clone().addScaledVector(dir, 1.1 * L) }),
        at: (c, t) => { const l = c as { start: Vector3; end: Vector3 }; return l.start.clone().lerp(l.end, t); },
    },
    {
        name: 'ray',
        make: (p, dir, _w, L) => ({ type: 'ray', origin: p.clone().addScaledVector(dir, 1.4 * L), direction: dir.clone().multiplyScalar(-3) }),
        at: (c, t) => { const r = c as { origin: Vector3; direction: Vector3 }; return r.origin.clone().addScaledVector(r.direction.clone().normalize(), t); },
    },
    {
        name: 'arc',
        make: (p, dir, w, L) => {
            const R = 0.8 * L;
            const ref = w.clone().negate();
            return {
                type: 'arc', center: p.clone().addScaledVector(w, R), refAxis: ref,
                normal: ref.clone().cross(dir).normalize(), radius: R, startAngle: -0.48, sweepAngle: 1.2,
            } satisfies ArcCurve;
        },
        at: (c, t) => pointOnArc(c as ArcCurve, t),
    },
    {
        name: 'bezier-cubic',
        make: (p, dir, w, L) => through<BezierCurve>({
            type: 'bezier-cubic',
            controls: [-1.2, -0.4, 0.4, 1.2].map((k, i) => p.clone().addScaledVector(dir, k * L).addScaledVector(w, [0.3, -0.25, 0.2, -0.1][i] * L)) as BezierCurve['controls'],
        }, p, (c) => pointOnBezier(c, 0.5)),
        at: (c, t) => pointOnBezier(c as BezierCurve, t),
    },
    {
        name: 'rational-bezier-cubic',
        make: (p, dir, w, L) => through<RationalBezierCubic>({
            type: 'rational-bezier-cubic',
            controls: [-1.2, -0.4, 0.4, 1.2].map((k, i) => p.clone().addScaledVector(dir, k * L).addScaledVector(w, [-0.2, 0.3, 0.15, -0.25][i] * L)) as unknown as RationalBezierCubic['controls'],
            weights: [1, 2.5, 0.6, 1.3],
        }, p, (c) => pointOnRationalBezier(c, 0.5)),
        at: (c, t) => pointOnRationalBezier(c as RationalBezierCubic, t),
    },
    {
        name: 'bezier-general (degree 5)',
        make: (p, dir, w, L) => through<BezierGeneralEdgeCurve>({
            type: 'bezier-general',
            controls: [-1.2, -0.7, -0.2, 0.3, 0.8, 1.3].map((k, i) => p.clone().addScaledVector(dir, k * L).addScaledVector(w, [0.1, -0.3, 0.25, -0.2, 0.3, 0][i] * L)),
        }, p, (c) => pointOnBezierGeneral(c, 0.5)),
        at: (c, t) => pointOnBezierGeneral(c as BezierGeneralEdgeCurve, t),
    },
    {
        name: 'rational-bezier-general (degree 4)',
        make: (p, dir, w, L) => through<RationalBezierGeneralEdgeCurve>({
            type: 'rational-bezier-general',
            controls: [-1.1, -0.5, 0.1, 0.6, 1.2].map((k, i) => p.clone().addScaledVector(dir, k * L).addScaledVector(w, [0.2, -0.15, 0.3, -0.25, 0.05][i] * L)),
            weights: [1, 0.7, 1.8, 0.9, 1.2],
        }, p, (c) => pointOnRationalBezierGeneral(c, 0.5)),
        at: (c, t) => pointOnRationalBezierGeneral(c as RationalBezierGeneralEdgeCurve, t),
    },
];

/** Every hit lies on the curve (production evaluator at `t`) and on the surface (implicit / independent evaluator at `(u, v)`). */
function expectHitsExact(res: CurveFaceIntersection, fx: Fixture, at: (t: number) => Vector3): CurveFacePierce[] {
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') return [];
    const tol = 1e-8 * fx.scale;
    for (const h of res.points) {
        expect(at(h.t).distanceTo(h.point)).toBeLessThan(tol);
        if (fx.implicit) expect(fx.implicit(h.point)).toBeLessThan(tol);
        if (fx.at) expect(fx.at(h.u, h.v).distanceTo(h.point)).toBeLessThan(tol);
    }
    return res.points;
}

function aim(fx: Fixture): { p: Vector3; dir: Vector3; w: Vector3; L: number } {
    const { p, n } = fx.target;
    const t1 = perp(n);
    const dir = n.clone().addScaledVector(t1, 0.35).normalize();
    const w = t1.clone().addScaledVector(dir, -t1.dot(dir)).normalize();
    return { p, dir, w, L: 0.6 * fx.scale };
}

/** Which solver each pair takes. */
function expectedMethod(surface: string, curve: string): string {
    const straight = curve === 'line' || curve === 'ray';
    if (surface.startsWith('planar')) return 'closed-form';
    if (!straight) return 'subdivision';
    if (['cylinder', 'cone (frustum)', 'host-patch (offset 0)', 'host-patch (lifted cap)', 'trimmed-rail'].includes(surface)) return 'closed-form';
    // A tangent developable over a cubic Bézier directrix is a ruled
    // surface with polynomial rulings (`RulingPolynomial.ts`).
    if (surface === 'twisted quad' || surface === 'developable bezier' || surface === 'tangent developable') return 'ruling-equation';
    return 'subdivision';
}

// ─── Every curve kind × every surface kind × every frame ─────────────

describe('ADR-108 K2 — every curve kind meets every surface kind, exactly', () => {
    for (const f of FRAMES) {
        for (const s of SURFACES) {
            for (const c of CURVES) {
                it(`[${f.name}] ${c.name} × ${s.name}`, () => {
                    const fx = s.make(f);
                    const { p, dir, w, L } = aim(fx);
                    const curve = c.make(p, dir, w, L);
                    const res = intersectCurveFace(curve, fx.face, { faces: fx.mesh.faces });
                    const hits = expectHitsExact(res, fx, (t) => c.at(curve, t));
                    const hit = hits.find((h) => h.point.distanceTo(p) <= 1e-7 * fx.scale);
                    expect(hit, `no hit at the target (hits: ${hits.map((h) => h.point.distanceTo(p).toExponential(2)).join(', ')})`).toBeDefined();
                    expect(hit!.inside).toBe(true);
                    expect(hit!.tangent).toBe(false);
                    if (res.kind === 'intersection') {
                        expect(res.method).toBe(expectedMethod(s.name, c.name));
                        expect(res.certified).toBe(true);
                        expect(res.unreadableLoops).toBe(0);
                        expect(res.overlaps).toEqual([]);
                    }
                });
            }
        }
    }
});

// ─── Holes ───────────────────────────────────────────────────────────

/** A line along `n` through `q`, from well off the surface. */
function normalLine(q: Vector3, n: Vector3, L: number): CurveFaceInput {
    return { type: 'line', start: q.clone().addScaledVector(n, L), end: q.clone().addScaledVector(n, -0.01 * L) };
}

function onlyHit(res: CurveFaceIntersection): CurveFacePierce {
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') throw new Error('refused');
    expect(res.points.length).toBe(1);
    return res.points[0];
}

describe('ADR-108 K2 — holes: inside a hole is not inside the face; just outside it is', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] planar face with a square hole`, () => {
            const fx = planarSquare(f);
            const n = fx.target.n;
            const at = (x: number, y: number) => f.map(new Vector3(x, y, 0));
            // Hole is [−0.5, 1.5]²; 0.02 either side of its right edge.
            expect(onlyHit(intersectCurveFace(normalLine(at(0.5, 0.5), n, fx.scale), fx.face)).inside).toBe(false);
            expect(onlyHit(intersectCurveFace(normalLine(at(1.48, 0.5), n, fx.scale), fx.face)).inside).toBe(false);
            expect(onlyHit(intersectCurveFace(normalLine(at(1.52, 0.5), n, fx.scale), fx.face)).inside).toBe(true);
            // Outside the outer square, still on the plane.
            expect(onlyHit(intersectCurveFace(normalLine(at(3.05, 0.5), n, fx.scale), fx.face)).inside).toBe(false);
        });

        it(`[${f.name}] cylinder wall with a developed-circle decal: the wall is open there, the disc is not`, () => {
            const fx = hostPatch(f);
            const wall = fx.wall;
            const H = 4 * f.k, r = 0.6 * f.k;
            const ray = (v: number): CurveFaceInput => {
                const q = surfaceAt(wall, 0.3, v);
                const n = fx.at!(0.3, v).clone().sub(surfaceAt(wall, 0.8, v)).normalize(); // across the diameter
                return { type: 'ray', origin: q.clone().addScaledVector(n, 2 * fx.scale), direction: n.clone().negate() };
            };
            const front = (res: CurveFaceIntersection) => {
                if (res.kind !== 'intersection') throw new Error('refused');
                return res.points.reduce((a, b) => (a.t < b.t ? a : b));
            };
            // At the center: the wall's front hit is in the hole; its far side is wall.
            const center = intersectCurveFace(ray(0.45), wall);
            if (center.kind !== 'intersection') throw new Error('refused');
            expect(center.points.length).toBe(2);
            expect(center.points[0].inside).toBe(false);
            expect(center.points[1].inside).toBe(true);
            // The disc lies on the same wall: its surface is met twice, inside only at the front.
            const discAtCenter = intersectCurveFace(ray(0.45), fx.face, { faces: fx.mesh.faces });
            expect(front(discAtCenter).inside).toBe(true);
            if (discAtCenter.kind === 'intersection') expect(discAtCenter.points.filter((h) => h.inside).length).toBe(1);
            // Along the ruling through the center, 0.95 r and 1.05 r away.
            for (const [k, inHole] of [[0.95, true], [1.05, false]] as const) {
                for (const sgn of [1, -1]) {
                    const v = 0.45 + (sgn * k * r) / H;
                    expect(front(intersectCurveFace(ray(v), wall)).inside).toBe(!inHole);
                    const disc = intersectCurveFace(ray(v), fx.face, { faces: fx.mesh.faces });
                    expect(front(disc).inside).toBe(inHole);
                }
            }
        });

        it(`[${f.name}] trimmed-rail: on its surface but outside its own outer loop is not inside`, () => {
            const fx = trimmedRail(f);
            const at = fx.at!;
            // Its loop is the (u, v) rectangle [0.15, 0.75] × [0.2, 0.85] of the band.
            for (const [u, v, inside] of [[0.4, 0.5, true], [0.74, 0.5, true], [0.76, 0.5, false], [0.1, 0.5, false], [0.4, 0.9, false], [0.4, 0.19, false]] as const) {
                const q = at(u, v);
                const h = 1e-5;
                const n = at(u + h, v).sub(at(u - h, v)).cross(at(u, v + h).sub(at(u, v - h))).normalize();
                const res = intersectCurveFace(normalLine(q, n, fx.scale), fx.face);
                const hits = expectHitsExact(res, fx, () => q);
                const hit = hits.find((p) => p.point.distanceTo(q) <= 1e-7 * fx.scale);
                expect(hit).toBeDefined();
                expect(hit!.inside).toBe(inside);
            }
        });

        for (const make of [bicubicPatch, nurbs]) {
            it(`[${f.name}] ${make(f).name} with a hole punched in it (grid kinds are trimmed)`, () => {
                const fx = make(f);
                const at = fx.at!;
                const [u0, u1, v0, v1] = make === nurbs ? [0.3, 0.7, 0.35, 0.65] : [0.35, 0.55, 0.4, 0.6];
                const ring = handRing(fx.mesh, [at(u0, v0), at(u0, v1), at(u1, v1), at(u1, v0)]);
                fx.mesh.punchHole(fx.face, ring[0]);
                const probe = (u: number, v: number) => {
                    const q = at(u, v);
                    const h = 1e-5;
                    const n = at(u + h, v).sub(at(u - h, v)).cross(at(u, v + h).sub(at(u, v - h))).normalize();
                    const res = intersectCurveFace(normalLine(q, n, fx.scale), fx.face);
                    expectHitsExact(res, fx, () => q);
                    if (res.kind !== 'intersection') throw new Error('refused');
                    const hit = res.points.find((p) => p.point.distanceTo(q) <= 1e-7 * fx.scale);
                    expect(hit).toBeDefined();
                    expect(res.unreadableLoops).toBe(0);
                    return hit!.inside;
                };
                const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, du = (u1 - u0) / 2;
                expect(probe(um, vm)).toBe(false);
                expect(probe(u1 - 0.02 * du, vm)).toBe(false);
                expect(probe(u1 + 0.02 * du, vm)).toBe(true);
                expect(probe(u0 - 0.5 * du, v0 - 0.1)).toBe(true);
            });
        }
    }
});

// ─── Tangential contact ──────────────────────────────────────────────

describe('ADR-108 K2 — tangential contact is returned, flagged', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a line tangent to a cylinder: one point, tangent`, () => {
            const fx = cylinder(f);
            const axis = f.dir(new Vector3(0, 0, 1)), e1 = f.dir(new Vector3(1, 0, 0)), e2 = f.dir(new Vector3(0, 1, 0));
            const R = 2 * f.k;
            const touch = f.map(new Vector3()).addScaledVector(axis, 1.7 * f.k).addScaledVector(e1, R);
            const line: CurveFaceInput = { type: 'line', start: touch.clone().addScaledVector(e2, -3 * f.k), end: touch.clone().addScaledVector(e2, 2 * f.k) };
            const res = intersectCurveFace(line, fx.face);
            const hit = onlyHit(res);
            expect(hit.tangent).toBe(true);
            expect(hit.inside).toBe(true);
            expect(hit.point.distanceTo(touch)).toBeLessThan(1e-6 * fx.scale);
            expect(fx.implicit!(hit.point)).toBeLessThan(1e-8 * fx.scale);
        });

        it(`[${f.name}] an arc touching a plane at its lowest point, and a Bézier touching it`, () => {
            const fx = planarSquare(f);
            const n = fx.target.n, p = fx.target.p, t1 = perp(n);
            const rho = 0.9 * f.k;
            const ref = n.clone().negate();
            const arc: ArcCurve = {
                type: 'arc', center: p.clone().addScaledVector(n, rho), refAxis: ref, normal: ref.clone().cross(t1).normalize(),
                radius: rho, startAngle: -0.6, sweepAngle: 1.5,
            };
            const a = onlyHit(intersectCurveFace(arc, fx.face));
            expect(a.tangent).toBe(true);
            expect(a.point.distanceTo(p)).toBeLessThan(1e-7 * fx.scale);
            expect(a.inside).toBe(true);
            // Bernstein coefficients [3h, −h, −h, 3h] along n: f(s) = 3h(1 − 2s)², a double root at s = ½.
            const L = 1.2 * f.k, h = 0.2 * f.k;
            const bz: BezierCurve = {
                type: 'bezier-cubic',
                controls: [[-1, 3], [-1 / 3, -1], [1 / 3, -1], [1, 3]].map(([x, y]) => p.clone().addScaledVector(t1, x * L).addScaledVector(n, y * h)) as BezierCurve['controls'],
            };
            const b = onlyHit(intersectCurveFace(bz, fx.face));
            expect(b.tangent).toBe(true);
            expect(Math.abs(b.t - 0.5)).toBeLessThan(1e-6);
            expect(b.point.distanceTo(p)).toBeLessThan(1e-7 * fx.scale);
        });

        it(`[${f.name}] a line tangent to a rational dome patch (generic solve): one point, tangent`, () => {
            const fx = bicubicPatch(f);
            const at = fx.at!;
            const [u, v] = [0.45, 0.5];
            const q = at(u, v);
            const hh = 1e-5;
            const su = at(u + hh, v).sub(at(u - hh, v)).normalize();
            const line: CurveFaceInput = { type: 'line', start: q.clone().addScaledVector(su, -0.4 * fx.scale), end: q.clone().addScaledVector(su, 0.3 * fx.scale) };
            const res = intersectCurveFace(line, fx.face);
            if (res.kind !== 'intersection') throw new Error('refused');
            const near = res.points.filter((h) => h.point.distanceTo(q) <= 1e-3 * fx.scale);
            expect(near.length).toBe(1);
            expect(near[0].tangent).toBe(true);
            expect(fx.at!(near[0].u, near[0].v).distanceTo(near[0].point)).toBeLessThan(1e-8 * fx.scale);
            expect((line.start as Vector3).clone().lerp(line.end as Vector3, near[0].t).distanceTo(near[0].point)).toBeLessThan(1e-8 * fx.scale);
        });
    }
});

// ─── Curves lying in the face ────────────────────────────────────────

function overlapsOf(res: CurveFaceIntersection) {
    if (res.kind !== 'intersection') throw new Error('refused');
    return res.overlaps;
}

describe('ADR-108 K2 — a curve lying in the face is an overlap, split by the trim', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a line lying in a plane, across the face and its hole`, () => {
            const fx = planarSquare(f);
            const at = (x: number, y: number) => f.map(new Vector3(x, y, 0));
            // y = 0.5 from x = −5 to 5: in at [−3, −0.5] and [1.5, 3].
            const res = intersectCurveFace({ type: 'line', start: at(-5, 0.5), end: at(5, 0.5) }, fx.face);
            if (res.kind !== 'intersection') throw new Error('refused');
            expect(res.points).toEqual([]);
            const o = res.overlaps;
            const want: Array<[number, number, boolean]> = [[0, 0.2, false], [0.2, 0.45, true], [0.45, 0.65, false], [0.65, 0.8, true], [0.8, 1, false]];
            expect(o.length).toBe(want.length);
            o.forEach((x, i) => {
                expect(x.t0).toBeCloseTo(want[i][0], 12);
                expect(x.t1).toBeCloseTo(want[i][1], 12);
                expect(x.inside).toBe(want[i][2]);
            });
        });

        it(`[${f.name}] a ray lying in a plane runs on to infinity outside the face`, () => {
            const fx = planarSquare(f);
            const at = (x: number, y: number) => f.map(new Vector3(x, y, 0));
            const o = overlapsOf(intersectCurveFace({ type: 'ray', origin: at(-2, -2), direction: f.dir(new Vector3(1, 0, 0)) }, fx.face));
            expect(o.map((x) => x.inside)).toEqual([true, false]);
            expect(o[0].t0).toBe(0);
            expect(o[0].t1).toBeCloseTo(5 * f.k, 9);
            expect(o[1].t1).toBe(Infinity);
        });

        it(`[${f.name}] an arc lying in a plane, crossing the hole`, () => {
            const fx = planarSquare(f);
            const arc: ArcCurve = {
                type: 'arc', center: f.map(new Vector3(-1, -1, 0)), normal: f.dir(new Vector3(0, 0, 1)),
                refAxis: f.dir(new Vector3(1, 0, 0)), radius: 1.8 * f.k, startAngle: 0, sweepAngle: 2 * Math.PI,
            };
            const res = intersectCurveFace(arc, fx.face);
            if (res.kind !== 'intersection') throw new Error('refused');
            expect(res.points).toEqual([]);
            // In the hole from y = −0.5 (sin θ = 0.5/1.8) to x = −0.5 (cos θ = 0.5/1.8).
            const t1 = Math.asin(0.5 / 1.8) / (2 * Math.PI), t2 = Math.acos(0.5 / 1.8) / (2 * Math.PI);
            const o = res.overlaps;
            expect(o.map((x) => x.inside)).toEqual([true, false, true]);
            expect(o[0].t1).toBeCloseTo(t1, 12);
            expect(o[1].t1).toBeCloseTo(t2, 12);
            expect(o[2].t1).toBe(1);
        });

        it(`[${f.name}] a line along a cylinder's ruling, through a decal hole (closed form)`, () => {
            const fx = hostPatch(f);
            const wall = fx.wall;
            const H = 4 * f.k, r = 0.6 * f.k;
            const a = surfaceAt(wall, 0.3, 0), b = surfaceAt(wall, 0.3, 1);
            const ax = b.clone().sub(a).normalize();
            // From 1 below the base to 1 above the top: length H + 2.
            const line: CurveFaceInput = { type: 'line', start: a.clone().addScaledVector(ax, -f.k), end: b.clone().addScaledVector(ax, f.k) };
            const res = intersectCurveFace(line, wall);
            if (res.kind !== 'intersection') throw new Error('refused');
            expect(res.method).toBe('closed-form');
            expect(res.points).toEqual([]);
            const len = H + 2 * f.k;
            const tAt = (v: number) => (f.k + v * H) / len;
            const o = res.overlaps;
            expect(o.map((x) => x.inside)).toEqual([true, false, true]);
            expect(o[0].t0).toBeCloseTo(tAt(0), 9);
            // The decal's developed radius along the ruling is r.
            expect(o[0].t1).toBeCloseTo(tAt(0.45 - r / H), 9);
            expect(o[1].t1).toBeCloseTo(tAt(0.45 + r / H), 9);
            expect(o[2].t1).toBeCloseTo(tAt(1), 9);
        });

        it(`[${f.name}] a cylinder's section circle, through a decal hole (generic overlap)`, () => {
            const fx = hostPatch(f);
            const wall = fx.wall;
            const R = 2 * f.k, r = 0.6 * f.k;
            const axis = f.dir(new Vector3(0, 0, 1));
            const c = f.map(new Vector3()).addScaledVector(axis, 0.45 * 4 * f.k);
            const ref = surfaceAt(wall, 0.3, 0.45).sub(c).normalize();
            const arc: ArcCurve = {
                type: 'arc', center: c, normal: axis.clone(), refAxis: ref, radius: R, startAngle: -Math.PI, sweepAngle: 2 * Math.PI,
            };
            const res = intersectCurveFace(arc, wall);
            if (res.kind !== 'intersection') throw new Error('refused');
            expect(res.method).toBe('subdivision');
            const o = res.overlaps;
            expect(o.map((x) => x.inside)).toEqual([true, false, true]);
            expect(o[0].t0).toBeCloseTo(0, 9);
            expect(o[2].t1).toBeCloseTo(1, 9);
            // The hole spans an arc length 2r of the section, centered at t = ½.
            const half = r / R / (2 * Math.PI);
            expect(o[1].t0).toBeCloseTo(0.5 - half, 8);
            expect(o[1].t1).toBeCloseTo(0.5 + half, 8);
        });
    }
});

// ─── Two hits, the seam, and no hits ─────────────────────────────────

describe('ADR-108 K2 — a line through a cylinder, and through a hole across the seam', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a line through the axis meets the wall twice`, () => {
            const fx = cylinder(f);
            const axis = f.dir(new Vector3(0, 0, 1)), e1 = f.dir(new Vector3(1, 1, 0).normalize());
            const mid = f.map(new Vector3()).addScaledVector(axis, 1.1 * f.k);
            const line: CurveFaceInput = { type: 'line', start: mid.clone().addScaledVector(e1, -5 * f.k), end: mid.clone().addScaledVector(e1, 5 * f.k) };
            const res = intersectCurveFace(line, fx.face);
            const hits = expectHitsExact(res, fx, (t) => (line.start as Vector3).clone().lerp(line.end as Vector3, t));
            expect(hits.length).toBe(2);
            expect(hits[0].t).toBeCloseTo(0.3, 12);
            expect(hits[1].t).toBeCloseTo(0.7, 12);
            expect(hits.every((h) => h.inside && !h.tangent)).toBe(true);
        });

        it(`[${f.name}] a decal straddling the seam: the wall is open on both sides of it`, () => {
            const fx = cylinder(f);
            const wall = fx.face;
            const { disc } = imprintDevelopedCircle(fx.mesh, wall, [0, 0.5], 0.6 * f.k, { relocateSeam: false });
            const ray = (u: number): CurveFaceInput => {
                const q = surfaceAt(wall, u, 0.5);
                const n = q.clone().sub(surfaceAt(wall, (u + 0.5) % 1, 0.5)).normalize();
                return { type: 'ray', origin: q.clone().addScaledVector(n, 2 * fx.scale), direction: n.clone().negate() };
            };
            // Half-width of the decal in u: r / (2πR) ≈ 0.048.
            for (const [u, open] of [[0, true], [0.03, true], [0.97, true], [0.07, false], [0.93, false]] as const) {
                const r = ray(u) as { origin: Vector3; direction: Vector3 };
                const along = (t: number) => r.origin.clone().addScaledVector(r.direction.clone().normalize(), t);
                const res = intersectCurveFace(r as CurveFaceInput, wall);
                const hits = expectHitsExact(res, fx, along);
                expect(hits.length).toBe(2);
                expect(hits[0].inside).toBe(!open);
                expect(hits[1].inside).toBe(true);
                const d = intersectCurveFace(r as CurveFaceInput, disc, { faces: fx.mesh.faces });
                const dh = expectHitsExact(d, fx, along);
                expect(dh.length).toBe(2);
                expect(dh[0].inside).toBe(open);
                expect(dh[1].inside).toBe(false);
            }
        });
    }
});

describe('ADR-108 K2 — no-hit controls', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a line parallel to a plane, off it`, () => {
            const fx = planarSquare(f);
            const o = fx.target.n.clone().multiplyScalar(0.5 * f.k);
            const res = intersectCurveFace({ type: 'line', start: f.map(new Vector3(-5, 0, 0)).add(o), end: f.map(new Vector3(5, 0, 0)).add(o) }, fx.face);
            expect(res).toMatchObject({ kind: 'intersection', points: [], overlaps: [] });
        });
        it(`[${f.name}] a line passing a cylinder, a ray pointing away from a patch, a Bézier clear of a NURBS`, () => {
            const cyl = cylinder(f);
            const axis = f.dir(new Vector3(0, 0, 1)), e1 = f.dir(new Vector3(1, 0, 0)), e2 = f.dir(new Vector3(0, 1, 0));
            const past = f.map(new Vector3()).addScaledVector(axis, 2 * f.k).addScaledVector(e1, 2.5 * f.k);
            expect(intersectCurveFace({ type: 'line', start: past.clone().addScaledVector(e2, -6 * f.k), end: past.clone().addScaledVector(e2, 6 * f.k) }, cyl.face))
                .toMatchObject({ kind: 'intersection', points: [], overlaps: [] });
            const patch = bicubicPatch(f);
            expect(intersectCurveFace({ type: 'ray', origin: patch.target.p.clone().addScaledVector(patch.target.n, 0.5 * patch.scale), direction: patch.target.n }, patch.face))
                .toMatchObject({ kind: 'intersection', points: [], overlaps: [] });
            const nb = nurbs(f);
            const lift = nb.target.n.clone().multiplyScalar(3 * nb.scale);
            const bz: BezierCurve = { type: 'bezier-cubic', controls: [nb.at!(0, 0).add(lift), nb.at!(0.3, 0.9).add(lift), nb.at!(0.7, 0.1).add(lift), nb.at!(1, 1).add(lift)] };
            expect(intersectCurveFace(bz, nb.face)).toMatchObject({ kind: 'intersection', points: [], overlaps: [] });
        });
    }
});

// ─── Refusals ────────────────────────────────────────────────────────

describe('ADR-108 K2 — the two refusals', () => {
    it('a zero-length line is `degenerate-curve`', () => {
        const fx = planarSquare(FRAMES[0]);
        const p = new Vector3(1, 1, 1);
        expect(intersectCurveFace({ type: 'line', start: p, end: p.clone() }, fx.face)).toMatchObject({ kind: 'refused', reason: 'degenerate-curve' });
    });
    it('a host-patch whose host cannot be found is `surface-unresolved`', () => {
        const fx = hostPatch(FRAMES[0]);
        // Fields named, not spread: a journaled face keeps them behind accessors (ADR-120).
        const { id, outerLoop, innerLoops } = fx.face;
        const orphan = { id, outerLoop, innerLoops, surface: { kind: 'host-patch' as const, hostFaceId: 'missing', offset: 0 } };
        const { p, n } = fx.target;
        expect(intersectCurveFace(normalLine(p, n, 4), orphan)).toMatchObject({ kind: 'refused', reason: 'surface-unresolved' });
    });
});

