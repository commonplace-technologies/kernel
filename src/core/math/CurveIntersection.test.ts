/**
 * ADR-108 K1 — `intersectCurves`, every pair class, in three frames.
 *
 * Truth never comes from the solver: a crossing must satisfy each curve's
 * implicit definition (a line's, a circle's, a graph `y = f(x)`, a
 * cylinder's, a development's circle) or match an independent production
 * evaluator (`pointOnBezier` & co., `pointOnArc`, `tessellateSurfaceTrim`)
 * at the parameter it reports, to 1e-9 of the fixture's scale.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix3, Matrix4, Quaternion, Vector3 } from './linear';
import {
    intersectCurves,
    loadCurveIntersectionSolver,
    projectPointToCurve,
    type CurveIntersectionResult,
    type CurveRef,
} from './CurveIntersection';
import type { ArcCurve, EdgeCurve, SurfaceTrim } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { hasRails, isRuledSurface } from '../half-edge/FaceSurface';
import { tessellateSurfaceTrim } from '../half-edge/EdgeTessellation';
import { loadDevelopedArcEvaluator, requireDevelopedArcImpl } from '../half-edge/DevelopedArcCore';
import { projectPointToRuledUV } from '../half-edge/PointLocation';
import { pointOnArc } from './ArcMath';
import { pointOnBezier } from './BezierMath';
import { pointOnRationalBezier } from './RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from './BezierGeneralMath';

// ─── Frames ──────────────────────────────────────────────────────

interface Frame {
    name: string;
    m: Matrix4;
    /** Uniform scale of the frame (lengths multiply by it). */
    s: number;
}

const FRAMES: Frame[] = [
    { name: 'axis-aligned', m: new Matrix4(), s: 1 },
    {
        name: 'skew-rotated, off origin',
        m: new Matrix4().compose(
            new Vector3(140, -75, 30),
            new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
            new Vector3(1, 1, 1),
        ),
        s: 1,
    },
    {
        name: 'building scale',
        m: new Matrix4().compose(
            new Vector3(-350, 420, 75),
            new Quaternion().setFromAxisAngle(new Vector3(-2, 1, 4).normalize(), 2.1),
            new Vector3(60, 60, 60),
        ),
        s: 60,
    },
];

const P = (f: Frame, x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(f.m);
const dir = (f: Frame, x: number, y: number, z: number) =>
    new Vector3(x, y, z).applyMatrix3(new Matrix3().setFromMatrix4(f.m)).normalize();
const local = (f: Frame, p: Vector3) => p.clone().applyMatrix4(f.m.clone().invert());
/** The truth band: 1e-9 of the fixture's extent (~10 local units). */
const band = (f: Frame) => 1e-9 * 10 * f.s;

function line(f: Frame, a: [number, number, number?], b: [number, number, number?]): CurveRef {
    return { curve: LINE_CURVE, start: P(f, a[0], a[1], a[2] ?? 0), end: P(f, b[0], b[1], b[2] ?? 0) };
}

/** An arc of the local circle `|p − c| = r` in the z = 0 plane (or about `normal`). */
function arc(f: Frame, c: [number, number, number?], r: number, start: number, sweep: number,
    normal: [number, number, number] = [0, 0, 1], ref?: [number, number, number]): ArcCurve {
    const n = dir(f, ...normal);
    let refAxis: Vector3;
    if (ref) refAxis = dir(f, ...ref);
    else {
        const helper = Math.abs(normal[0]) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        const lr = helper.sub(new Vector3(...normal).multiplyScalar(helper.dot(new Vector3(...normal)))).normalize();
        refAxis = dir(f, lr.x, lr.y, lr.z);
    }
    return {
        type: 'arc', center: P(f, c[0], c[1], c[2] ?? 0), normal: n,
        radius: r * f.s, startAngle: start, sweepAngle: sweep, refAxis,
    };
}

const arcRef = (a: ArcCurve): CurveRef => ({ curve: a, start: pointOnArc(a, 0), end: pointOnArc(a, 1) });
const curveRef = (c: EdgeCurve): CurveRef => ({ curve: c, start: new Vector3(), end: new Vector3() });

function ok(r: CurveIntersectionResult) {
    if (r.kind !== 'ok') throw new Error(`expected an answer, got ${r.reason}: ${r.message}`);
    return r;
}

/** Distance from `p` to the infinite line of a line ref. */
function distToLine(ref: CurveRef, p: Vector3): number {
    const d = ref.end.clone().sub(ref.start).normalize();
    const w = p.clone().sub(ref.start);
    return w.sub(d.multiplyScalar(w.dot(d))).length();
}

/** The circle's implicit residuals: radial and out-of-plane. */
function circleResidual(a: ArcCurve, p: Vector3): number {
    const w = p.clone().sub(a.center);
    const off = w.dot(a.normal);
    const radial = w.clone().addScaledVector(a.normal, -off).length() - a.radius;
    return Math.max(Math.abs(off), Math.abs(radial));
}

function exactPoint(c: EdgeCurve, t: number): Vector3 {
    switch (c.type) {
        case 'bezier-cubic': return pointOnBezier(c, t);
        case 'rational-bezier-cubic': return pointOnRationalBezier(c, t);
        case 'bezier-general': return pointOnBezierGeneral(c, t);
        case 'rational-bezier-general': return pointOnRationalBezierGeneral(c, t);
        case 'arc': return pointOnArc(c, t);
        default: throw new Error(c.type);
    }
}

// ─── Closed forms ────────────────────────────────────────────────

for (const f of FRAMES) {
    describe(`closed forms — ${f.name}`, () => {
        it('line × line: a crossing, on both lines', () => {
            const a = line(f, [0, 0], [4, 4]);
            const b = line(f, [0, 4], [4, 0]);
            const r = ok(intersectCurves(a, b));
            expect(r.method).toBe('closed-form');
            expect(r.crossings).toHaveLength(1);
            const c = r.crossings[0];
            expect(distToLine(a, c.point)).toBeLessThan(band(f));
            expect(distToLine(b, c.point)).toBeLessThan(band(f));
            expect(local(f, c.point).distanceTo(new Vector3(2, 2, 0)) * f.s).toBeLessThan(band(f));
            expect(c.tA).toBeCloseTo(0.5, 12);
            expect(c.tB).toBeCloseTo(0.5, 12);
            expect(c.tangent).toBe(false);
        });

        it('line × line: skew lines that pass apart do not meet', () => {
            const r = ok(intersectCurves(line(f, [0, 0, 0], [4, 4, 0]), line(f, [0, 4, 1], [4, 0, 1])));
            expect(r.crossings).toEqual([]);
            expect(r.overlaps).toEqual([]);
        });

        it('line × line: collinear segments overlap, as an interval on both', () => {
            const a = line(f, [0, 0], [6, 0]);
            const b = line(f, [8, 0], [2, 0]); // runs the other way
            const r = ok(intersectCurves(a, b));
            expect(r.crossings).toEqual([]);
            expect(r.overlaps).toHaveLength(1);
            const o = r.overlaps[0];
            expect(o.a[0]).toBeCloseTo(2 / 6, 12);
            expect(o.a[1]).toBeCloseTo(1, 12);
            expect(o.b[0]).toBeCloseTo(1, 12); // a(2/6) = (2,0) = b(1)
            expect(o.b[1]).toBeCloseTo(2 / 6, 12); // a(1) = (6,0) = b(2/6)
            expect(local(f, o.points[0]).distanceTo(new Vector3(2, 0, 0)) * f.s).toBeLessThan(band(f));
            expect(local(f, o.points[1]).distanceTo(new Vector3(6, 0, 0)) * f.s).toBeLessThan(band(f));
        });

        it('line × line: parallel lines apart, and collinear lines end to end (a tangent contact)', () => {
            expect(ok(intersectCurves(line(f, [0, 0], [6, 0]), line(f, [0, 1], [6, 1]))).overlaps).toEqual([]);
            const touch = ok(intersectCurves(line(f, [0, 0], [3, 0]), line(f, [3, 0], [6, 0])));
            expect(touch.overlaps).toEqual([]);
            expect(touch.crossings).toHaveLength(1);
            expect(touch.crossings[0].tangent).toBe(true);
            expect(touch.crossings[0].tA).toBeCloseTo(1, 12);
            expect(touch.crossings[0].tB).toBeCloseTo(0, 12);
        });

        it('line × arc: two crossings, each on the line and on the circle; and the reverse order', () => {
            const a = arc(f, [0, 0], 3, 0, Math.PI);
            const l = line(f, [-5, 1], [5, 1]);
            for (const r of [ok(intersectCurves(l, arcRef(a))), ok(intersectCurves(arcRef(a), l))]) {
                expect(r.crossings).toHaveLength(2);
                for (const c of r.crossings) {
                    expect(distToLine(l, c.point)).toBeLessThan(band(f));
                    expect(circleResidual(a, c.point)).toBeLessThan(band(f));
                    expect(Math.abs(local(f, c.point).y - 1) * f.s).toBeLessThan(band(f));
                    expect(c.tangent).toBe(false);
                }
            }
            const back = ok(intersectCurves(arcRef(a), l));
            for (const c of back.crossings) expect(pointOnArc(a, c.tA).distanceTo(c.point)).toBeLessThan(band(f));
        });

        it('line × arc: a tangent line touches once, flagged; a line above the plane misses', () => {
            const a = arc(f, [0, 0], 3, 0, Math.PI);
            const r = ok(intersectCurves(line(f, [-5, 3], [5, 3]), arcRef(a)));
            expect(r.crossings).toHaveLength(1);
            expect(r.crossings[0].tangent).toBe(true);
            expect(r.crossings[0].tB).toBeCloseTo(0.5, 6);
            expect(ok(intersectCurves(line(f, [-5, 1, 2], [5, 1, 2]), arcRef(a))).crossings).toEqual([]);
        });

        it('arc × arc: two crossings on both circles; co-circular arcs overlap as an interval', () => {
            const a1 = arc(f, [0, 0], 3, 0, 2 * Math.PI);
            const a2 = arc(f, [4, 0], 3, Math.PI / 2, Math.PI);
            const r = ok(intersectCurves(arcRef(a1), arcRef(a2)));
            expect(r.crossings).toHaveLength(2);
            for (const c of r.crossings) {
                expect(circleResidual(a1, c.point)).toBeLessThan(band(f));
                expect(circleResidual(a2, c.point)).toBeLessThan(band(f));
                expect(Math.abs(local(f, c.point).x - 2) * f.s).toBeLessThan(band(f));
            }
            // One circle, two stretches of it: 0°..120° and 60°..200°.
            const p = arc(f, [1, 1], 2, 0, (2 * Math.PI) / 3, [0, 0, 1], [1, 0, 0]);
            const q = arc(f, [1, 1], 2, Math.PI / 3, (Math.PI * 140) / 180, [0, 0, 1], [1, 0, 0]);
            const o = ok(intersectCurves(arcRef(p), arcRef(q)));
            expect(o.crossings).toEqual([]);
            expect(o.overlaps).toHaveLength(1);
            expect(o.overlaps[0].a[0]).toBeCloseTo(0.5, 9); // 60° of 120°
            expect(o.overlaps[0].a[1]).toBeCloseTo(1, 9);
            expect(o.overlaps[0].b[0]).toBeCloseTo(0, 9);
            expect(o.overlaps[0].b[1]).toBeCloseTo(60 / 140, 9);
            for (const pt of o.overlaps[0].points) expect(circleResidual(q, pt)).toBeLessThan(band(f));
            // The same, with q's normal flipped (same circle, other orientation).
            const qFlip = arc(f, [1, 1], 2, -Math.PI / 3, -(Math.PI * 140) / 180, [0, 0, -1], [1, 0, 0]);
            const oFlip = ok(intersectCurves(arcRef(p), arcRef(qFlip)));
            expect(oFlip.overlaps).toHaveLength(1);
            expect(oFlip.overlaps[0].a[0]).toBeCloseTo(0.5, 9);
            expect(oFlip.overlaps[0].a[1]).toBeCloseTo(1, 9);
        });

        it('arc × arc: circles touching from outside meet once, flagged; apart, never', () => {
            const a1 = arc(f, [0, 0], 2, -Math.PI / 2, Math.PI);
            const a2 = arc(f, [5, 0], 3, Math.PI / 2, Math.PI);
            const r = ok(intersectCurves(arcRef(a1), arcRef(a2)));
            expect(r.crossings).toHaveLength(1);
            expect(r.crossings[0].tangent).toBe(true);
            expect(local(f, r.crossings[0].point).distanceTo(new Vector3(2, 0, 0)) * f.s).toBeLessThan(1e-6 * f.s);
            expect(ok(intersectCurves(arcRef(a1), arcRef(arc(f, [9, 0], 3, 0, Math.PI)))).crossings).toEqual([]);
        });
    });
}

// ─── Béziers, by the generic path ────────────────────────────────

/**
 * A cubic graph in the local z = 0 plane: `x = 6t`, `y = Σ yᵢ Bᵢ(t)`, so
 * `y(x)` is a cubic polynomial and a crossing's truth is a root of it.
 */
function graphCubic(f: Frame, ys: [number, number, number, number]): EdgeCurve {
    return { type: 'bezier-cubic', controls: [P(f, 0, ys[0]), P(f, 2, ys[1]), P(f, 4, ys[2]), P(f, 6, ys[3])] };
}
/** `y` of a graph cubic at local `x`. */
function graphY(ys: readonly number[], x: number): number {
    const t = x / 6;
    const s = 1 - t;
    return ys[0] * s * s * s + 3 * ys[1] * s * s * t + 3 * ys[2] * s * t * t + ys[3] * t * t * t;
}

/** The rational quadratic quarter circle `|p| = R`, 0° → 90°, in the local z = 0 plane. */
function quarterCircle(f: Frame, R: number, kind: 'rational-bezier-general' | 'rational-bezier-cubic'): EdgeCurve {
    const w = Math.SQRT1_2;
    if (kind === 'rational-bezier-general') {
        return { type: 'rational-bezier-general', controls: [P(f, R, 0), P(f, R, R), P(f, 0, R)], weights: [1, w, 1] };
    }
    // Degree-elevated to a cubic, in homogeneous form.
    const g = (1 + 2 * w) / 3;
    return {
        type: 'rational-bezier-cubic',
        controls: [P(f, R, 0), P(f, R, (2 * w * R) / (1 + 2 * w)), P(f, (2 * w * R) / (1 + 2 * w), R), P(f, 0, R)],
        weights: [1, g, g, 1],
    };
}

for (const f of FRAMES) {
    describe(`Béziers (generic path) — ${f.name}`, () => {
        const hump: [number, number, number, number] = [0, 3, 3, 0]; // y = 9t(1 − t)

        it('a line crosses a cubic twice, at the roots of y(x) = 1', () => {
            const b = graphCubic(f, hump);
            const l = line(f, [-1, 1], [7, 1]);
            const r = ok(intersectCurves(l, curveRef(b)));
            expect(r.method).toBe('subdivision');
            expect(r.crossings).toHaveLength(2);
            // 9t(1 − t) = 1  ⇒  t = (9 ∓ √45) / 18.
            const roots = [(9 - Math.sqrt(45)) / 18, (9 + Math.sqrt(45)) / 18];
            r.crossings.forEach((c, i) => {
                const q = local(f, c.point);
                expect(Math.abs(q.y - 1) * f.s).toBeLessThan(band(f));
                expect(Math.abs(q.y - graphY(hump, q.x)) * f.s).toBeLessThan(band(f));
                expect(c.tB).toBeCloseTo(roots[i], 9);
                expect(pointOnBezier(b as never, c.tB).distanceTo(c.point)).toBeLessThan(band(f));
                expect(c.tangent).toBe(false);
            });
        });

        it('a line along the top of the hump is tangent there, flagged; one above it misses', () => {
            const b = graphCubic(f, hump);
            const r = ok(intersectCurves(line(f, [-1, 2.25], [7, 2.25]), curveRef(b)));
            expect(r.crossings).toHaveLength(1);
            expect(r.crossings[0].tangent).toBe(true);
            expect(r.crossings[0].tB).toBeCloseTo(0.5, 6);
            expect(ok(intersectCurves(line(f, [-1, 3], [7, 3]), curveRef(b))).crossings).toEqual([]);
            // Out of the plane: misses.
            expect(ok(intersectCurves(line(f, [-1, 1, 0.5], [7, 1, 0.5]), curveRef(b))).crossings).toEqual([]);
        });

        it('two cubics cross three times, at the roots of their difference', () => {
            // y_A − y_B = 0.1·(6t − 1)(6t − 3)(6t − 5): roots at x = 1, 3, 5.
            const yA: [number, number, number, number] = [0, 4, -2, 1];
            const diff = [-1.5, 3.1, -3.1, 1.5];
            const yB = yA.map((y, i) => y - diff[i]) as [number, number, number, number];
            const A = graphCubic(f, yA);
            const B = graphCubic(f, yB);
            const r = ok(intersectCurves(curveRef(A), curveRef(B)));
            expect(r.crossings).toHaveLength(3);
            r.crossings.forEach((c, i) => {
                const q = local(f, c.point);
                expect(Math.abs(q.x - [1, 3, 5][i]) * f.s).toBeLessThan(band(f));
                expect(Math.abs(q.y - graphY(yA, q.x)) * f.s).toBeLessThan(band(f));
                expect(Math.abs(q.y - graphY(yB, q.x)) * f.s).toBeLessThan(band(f));
                expect(pointOnBezier(A as never, c.tA).distanceTo(c.point)).toBeLessThan(band(f));
                expect(pointOnBezier(B as never, c.tB).distanceTo(c.point)).toBeLessThan(band(f));
            });
        });

        it('a general-degree Bézier crossed by an arc', () => {
            const quintic: EdgeCurve = {
                type: 'bezier-general',
                controls: [P(f, 0, 0), P(f, 1, 3), P(f, 2, -1), P(f, 4, 4), P(f, 5, -2), P(f, 6, 1)],
            };
            const a = arc(f, [3, 0], 2.5, 0, Math.PI);
            const r = ok(intersectCurves(curveRef(quintic), arcRef(a)));
            expect(r.crossings.length).toBeGreaterThanOrEqual(1);
            for (const c of r.crossings) {
                expect(circleResidual(a, c.point)).toBeLessThan(band(f));
                expect(pointOnBezierGeneral(quintic as never, c.tA).distanceTo(c.point)).toBeLessThan(band(f));
                expect(pointOnArc(a, c.tB).distanceTo(c.point)).toBeLessThan(band(f));
            }
            // The count, from the curve itself: sign changes of |B(t) − c| − r along a fine scan.
            let changes = 0;
            let prev = 0;
            for (let i = 0; i <= 20000; i++) {
                const q = local(f, pointOnBezierGeneral(quintic as never, i / 20000));
                const g = Math.hypot(q.x - 3, q.y) - 2.5;
                if (q.y >= 0 && i > 0 && Math.sign(g) !== Math.sign(prev)) changes++;
                prev = g;
            }
            expect(r.crossings).toHaveLength(changes);
        });

        it('rational cubic (a quarter circle) × a line through it at 45°', () => {
            const q = quarterCircle(f, 3, 'rational-bezier-cubic');
            const r = ok(intersectCurves(curveRef(q), line(f, [0, 0], [4, 4])));
            expect(r.crossings).toHaveLength(1);
            const c = r.crossings[0];
            const lp = local(f, c.point);
            expect(Math.abs(Math.hypot(lp.x, lp.y) - 3) * f.s).toBeLessThan(band(f));
            expect(Math.abs(lp.x - lp.y) * f.s).toBeLessThan(band(f));
            expect(pointOnRationalBezier(q as never, c.tA).distanceTo(c.point)).toBeLessThan(band(f));
        });

        it('a rational quarter circle lying on an arc of its own circle: an overlap, not crossings', () => {
            const q = quarterCircle(f, 3, 'rational-bezier-general');
            const a = arc(f, [0, 0], 3, Math.PI / 6, (Math.PI * 90) / 180, [0, 0, 1], [1, 0, 0]); // 30° → 120°
            const r = ok(intersectCurves(curveRef(q), arcRef(a)));
            expect(r.crossings).toEqual([]);
            expect(r.overlaps).toHaveLength(1);
            const o = r.overlaps[0];
            // On the quarter circle: from 30° to 90° (its end); on the arc: from 0 to 60/90.
            const angle = (p: Vector3) => Math.atan2(local(f, p).y, local(f, p).x);
            expect(angle(o.points[0])).toBeCloseTo(Math.PI / 6, 7);
            expect(angle(o.points[1])).toBeCloseTo(Math.PI / 2, 7);
            expect(o.a[1]).toBeCloseTo(1, 7);
            expect(o.b[0]).toBeCloseTo(0, 7);
            expect(o.b[1]).toBeCloseTo(60 / 90, 7);
            for (const p of o.points) {
                expect(Math.abs(local(f, p).length() - 3) * f.s).toBeLessThan(band(f));
            }
            expect(pointOnRationalBezierGeneral(q as never, o.a[0]).distanceTo(o.points[0])).toBeLessThan(band(f));
        });

        it('a Bézier and a line apart: nothing', () => {
            const r = ok(intersectCurves(curveRef(graphCubic(f, hump)), line(f, [0, 5], [6, 5])));
            expect(r.crossings).toEqual([]);
            expect(r.overlaps).toEqual([]);
        });
    });
}

// ─── Trims ───────────────────────────────────────────────────────

interface Cyl {
    mesh: HalfEdgeMesh;
    wall: Face;
    f: Frame;
    R: number;
    H: number;
    axis: Vector3;
    base: Vector3;
}

/** A monogon cylinder (R = 3, H = 4 local) built in frame `f`. */
function cylinder(f: Frame): Cyl {
    const mesh = new HalfEdgeMesh();
    const base = P(f, 0, 0, 0);
    const axis = dir(f, 0, 0, 1);
    const { face } = mesh.makeCircleEdge(base, 3 * f.s, axis);
    mesh.extrudeFace(face, 4 * f.s);
    const wall = [...mesh.faces.values()].find(
        (w) => isRuledSurface(w.surface) && hasRails(w.surface) && w.surface.railA.curve.type === 'arc',
    );
    if (!wall) throw new Error('no wall');
    return { mesh, wall, f, R: 3 * f.s, H: 4 * f.s, axis, base };
}

const trim = (c: Cyl, uv: SurfaceTrim['uvCurve']): SurfaceTrim => ({ type: 'surface-trim', hostFaceId: c.wall.id, uvCurve: uv });
const hostOf = (c: Cyl) => (id: string) => c.mesh.faces.get(id) ?? null;

/** `S(u, v)`, read through the production trim tessellator. */
function wallPoint(c: Cyl, u: number, v: number): Vector3 {
    return tessellateSurfaceTrim(trim(c, { type: 'uv-line', start: [u, v], end: [u, v] }), c.wall, c.mesh)![0];
}

/** The cylinder's implicit residual: distance from the axis minus R. */
function cylResidual(c: Cyl, p: Vector3): number {
    const w = p.clone().sub(c.base);
    return Math.abs(w.addScaledVector(c.axis, -w.dot(c.axis)).length() - c.R);
}

/** A trim's own point at `t`, from the production tessellator (its curve sampled at t). */
function trimPointAt(c: Cyl, tr: SurfaceTrim, t: number): Vector3 {
    const uv = tr.uvCurve;
    if (uv.type === 'uv-line') {
        return wallPoint(c, uv.start[0] + (uv.end[0] - uv.start[0]) * t, uv.start[1] + (uv.end[1] - uv.start[1]) * t);
    }
    if (uv.type === 'uv-arc') {
        const a = uv.startAngle + t * uv.sweepAngle;
        return wallPoint(c, uv.center[0] + uv.radius * Math.cos(a), uv.center[1] + uv.radius * Math.sin(a));
    }
    return requireDevelopedArcImpl(tr).developedArcPoints(tr as never, c.wall, [t])[0];
}

beforeAll(async () => {
    // Both lazy chunks: the trim / generic solver, and the developed-arc
    // evaluator (developed circles, and the solver in their development).
    await loadCurveIntersectionSolver();
    await loadDevelopedArcEvaluator();
});

for (const f of FRAMES) {
    describe(`trims on one host, in its (u, v) — ${f.name}`, () => {
        it('uv-line × uv-line: the crossing of the two segments in (u, v), on the wall', () => {
            const c = cylinder(f);
            const a = trim(c, { type: 'uv-line', start: [0.1, 0.2], end: [0.4, 0.8] });
            const b = trim(c, { type: 'uv-line', start: [0.1, 0.7], end: [0.4, 0.1] });
            const r = ok(intersectCurves(curveRef(a), curveRef(b), { hostOf: hostOf(c) }));
            expect(r.method).toBe('host-uv');
            expect(r.crossings).toHaveLength(1);
            const x = r.crossings[0];
            // (0.1 + 0.3λ, 0.2 + 0.6λ) = (0.1 + 0.3μ, 0.7 − 0.6μ)  ⇒  λ = μ = 5/12.
            expect(x.tA).toBeCloseTo(5 / 12, 12);
            expect(x.tB).toBeCloseTo(5 / 12, 12);
            expect(cylResidual(c, x.point)).toBeLessThan(band(f));
            expect(trimPointAt(c, a, x.tA).distanceTo(x.point)).toBeLessThan(band(f));
            expect(trimPointAt(c, b, x.tB).distanceTo(x.point)).toBeLessThan(band(f));
        });

        it('uv-line × uv-arc and uv-arc × uv-arc', () => {
            const c = cylinder(f);
            const l = trim(c, { type: 'uv-line', start: [0.05, 0.5], end: [0.6, 0.5] });
            const a = trim(c, { type: 'uv-arc', center: [0.3, 0.45], radius: 0.2, startAngle: 0, sweepAngle: 2 * Math.PI });
            const r = ok(intersectCurves(curveRef(l), curveRef(a), { hostOf: hostOf(c) }));
            expect(r.crossings).toHaveLength(2);
            for (const x of r.crossings) {
                // (u − 0.3)² + (0.5 − 0.45)² = 0.2²
                const u = 0.05 + 0.55 * x.tA;
                expect(Math.abs((u - 0.3) ** 2 + 0.05 ** 2 - 0.04)).toBeLessThan(1e-12);
                expect(cylResidual(c, x.point)).toBeLessThan(band(f));
                expect(trimPointAt(c, a, x.tB).distanceTo(x.point)).toBeLessThan(band(f));
            }
            const a2 = trim(c, { type: 'uv-arc', center: [0.5, 0.45], radius: 0.2, startAngle: Math.PI / 2, sweepAngle: Math.PI });
            const rr = ok(intersectCurves(curveRef(a), curveRef(a2), { hostOf: hostOf(c) }));
            expect(rr.crossings).toHaveLength(2);
            for (const x of rr.crossings) {
                expect(cylResidual(c, x.point)).toBeLessThan(band(f));
                expect(trimPointAt(c, a, x.tA).distanceTo(x.point)).toBeLessThan(band(f));
                expect(trimPointAt(c, a2, x.tB).distanceTo(x.point)).toBeLessThan(band(f));
            }
        });

        it('collinear uv-lines overlap; across the seam (continuous u) they still cross', () => {
            const c = cylinder(f);
            const a = trim(c, { type: 'uv-line', start: [0.1, 0.5], end: [0.5, 0.5] });
            const b = trim(c, { type: 'uv-line', start: [0.3, 0.5], end: [0.7, 0.5] });
            const r = ok(intersectCurves(curveRef(a), curveRef(b), { hostOf: hostOf(c) }));
            expect(r.overlaps).toHaveLength(1);
            expect(r.overlaps[0].a[0]).toBeCloseTo(0.5, 12);
            expect(r.overlaps[0].a[1]).toBeCloseTo(1, 12);
            expect(r.overlaps[0].b[0]).toBeCloseTo(0, 12);
            expect(r.overlaps[0].b[1]).toBeCloseTo(0.5, 12);
            const seamA = trim(c, { type: 'uv-line', start: [0.9, 0.2], end: [1.1, 0.8] });
            const seamB = trim(c, { type: 'uv-line', start: [0.0, 0.2], end: [0.1, 0.8] });
            const s = ok(intersectCurves(curveRef(seamA), curveRef(seamB), { hostOf: hostOf(c) }));
            expect(s.crossings).toHaveLength(1);
            expect(cylResidual(c, s.crossings[0].point)).toBeLessThan(band(f));
            expect(trimPointAt(c, seamA, s.crossings[0].tA).distanceTo(s.crossings[0].point)).toBeLessThan(band(f));
            expect(trimPointAt(c, seamB, s.crossings[0].tB).distanceTo(s.crossings[0].point)).toBeLessThan(band(f));
        });

        it('two developed circles on one wall cross where their developed circles do', () => {
            const c = cylinder(f);
            const r = 0.8 * f.s;
            const a = trim(c, { type: 'developed-arc', center: [0.3, 0.5], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI });
            const b = trim(c, { type: 'developed-arc', center: [0.35, 0.55], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI });
            const res = ok(intersectCurves(curveRef(a), curveRef(b), { hostOf: hostOf(c) }));
            expect(res.method).toBe('development');
            expect(res.crossings).toHaveLength(2);
            // Truth: in the development (x = 2πR·u, y = H·v) each point is r from each center.
            const dev = (u: number, v: number) => new Vector3(2 * Math.PI * c.R * u, c.H * v, 0);
            for (const x of res.crossings) {
                expect(cylResidual(c, x.point)).toBeLessThan(band(f));
                const uv = projectPointToRuledUV(x.point, c.wall)!;
                const d = dev(uv.u, uv.v);
                expect(Math.abs(d.distanceTo(dev(0.3, 0.5)) - r)).toBeLessThan(1e-7 * f.s);
                expect(Math.abs(d.distanceTo(dev(0.35, 0.55)) - r)).toBeLessThan(1e-7 * f.s);
                expect(trimPointAt(c, b, x.tB).distanceTo(x.point)).toBeLessThan(band(f));
            }
        });
    });

    describe(`trims against other curves (generic path) — ${f.name}`, () => {
        it('a ruling (a straight line on the wall) crosses a uv-line trim at S(u, v)', () => {
            const c = cylinder(f);
            const tr = trim(c, { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] });
            const l: CurveRef = { curve: LINE_CURVE, start: wallPoint(c, 0.25, 0.1), end: wallPoint(c, 0.25, 0.9) };
            const r = ok(intersectCurves(l, curveRef(tr), { hostOf: hostOf(c) }));
            expect(r.method).toBe('subdivision');
            expect(r.crossings).toHaveLength(1);
            const x = r.crossings[0];
            expect(x.point.distanceTo(wallPoint(c, 0.25, 0.5))).toBeLessThan(band(f));
            expect(x.tB).toBeCloseTo(0.5, 9);
            expect(distToLine(l, x.point)).toBeLessThan(band(f));
            expect(cylResidual(c, x.point)).toBeLessThan(band(f));
        });

        it('a horizontal circle on the wall crosses a diagonal uv-line, and lies along a level one (overlap)', () => {
            const c = cylinder(f);
            // The wall's cross-section at height z = 0.5·H, as an arc.
            const ring: ArcCurve = {
                type: 'arc', center: c.base.clone().addScaledVector(c.axis, 0.5 * c.H), normal: c.axis.clone(),
                radius: c.R, startAngle: 0, sweepAngle: 2 * Math.PI,
                refAxis: wallPoint(c, 0, 0).sub(c.base).normalize(),
            };
            const diag = trim(c, { type: 'uv-line', start: [0.1, 0.2], end: [0.3, 0.8] });
            const r = ok(intersectCurves(arcRef(ring), curveRef(diag), { hostOf: hostOf(c) }));
            expect(r.crossings).toHaveLength(1);
            expect(r.crossings[0].point.distanceTo(wallPoint(c, 0.2, 0.5))).toBeLessThan(band(f));
            expect(circleResidual(ring, r.crossings[0].point)).toBeLessThan(band(f));
            const level = trim(c, { type: 'uv-line', start: [0.6, 0.5], end: [0.8, 0.5] });
            const o = ok(intersectCurves(curveRef(level), arcRef(ring), { hostOf: hostOf(c) }));
            expect(o.crossings).toEqual([]);
            expect(o.overlaps).toHaveLength(1);
            expect(o.overlaps[0].a[0]).toBeCloseTo(0, 9);
            expect(o.overlaps[0].a[1]).toBeCloseTo(1, 9);
            for (const p of o.overlaps[0].points) expect(circleResidual(ring, p)).toBeLessThan(band(f));
        });

        it('a trim whose host face is gone is refused by name, with a sentence', () => {
            const c = cylinder(f);
            const tr = trim(c, { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] });
            const r = intersectCurves(line(f, [0, 0], [1, 1]), curveRef(tr), { hostOf: () => null });
            expect(r.kind).toBe('unsupported');
            if (r.kind === 'unsupported') {
                expect(r.reason).toBe('host-unresolved');
                expect(r.message).toMatch(/face/);
            }
        });
    });
}

describe('projectPointToCurve', () => {
    it('lands on a Bézier at its nearest point', () => {
        const f = FRAMES[1];
        const b = graphCubic(f, [0, 3, 3, 0]);
        const target = exactPoint(b, 0.3);
        const r = projectPointToCurve(curveRef(b), target)!;
        expect(r.distance).toBeLessThan(1e-9);
        expect(r.t).toBeCloseTo(0.3, 7);
    });
});
