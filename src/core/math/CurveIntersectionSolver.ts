/**
 * ADR-108 K1 — the curve × curve solvers that are not closed forms: trims
 * on one host (in its `(u, v)`, or its development) and the generic path
 * (subdivision for topology, Gauss–Newton for the point), plus the
 * projection of a point onto any curve.
 *
 * Loaded off first paint through `CurveIntersection.ts`'s registry; see
 * that module's header for what every solver here answers and how.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from './linear';
import type {
    ArcCurve, DevelopedArcTrim, EdgeCurve, EllipseCurve, SurfaceIntersectionCurve, PatchIntersectionCurve, RowEdgeCurve, SurfaceTrim, UVArc, UVLine,
} from '../half-edge/EdgeCurve';
import { SAMPLED_MEMO_POINTS, curveMemo, curvePieces } from './SampledCurveMemo';
import { SurfaceTrimUnresolved, isDevelopedArcTrim, isGeodesicCircleTrim, isIntrinsicCircleTrim, isIntrinsicCircleUV, surfaceTrimHostCache, type GeodesicCircleTrim } from '../half-edge/EdgeCurve';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { relativeCoincidenceTolerance } from './ScaleRelativeTolerance';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { railHostOf } from '../half-edge/RailHostView';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { surfaceIntersectionImplOrNull } from '../half-edge/SurfaceIntersectionCore';
import { patchIntersectionImplOrNull } from '../half-edge/PatchIntersectionCore';
import { rowEdgePointsAt } from '../half-edge/RowEdge';
import {
    angleToParameter,
    arcTangentAt,
    intersectArcArc,
    intersectLineArc,
    isAngleInArcSpan,
    pointOnArc,
    pointToArcAngle,
} from './ArcMath';
import {
    ellipseFromArc,
    ellipseMajorRadius,
    ellipseNormal,
    ellipseTangentAt,
    intersectLineEllipse,
    pointOnEllipse,
    pointOnEllipseAtAngle,
} from './EllipseMath';
import {
    TANGENT_SIN,
    registerCurveIntersectionSolver,
    segmentCrossing,
    sineBetween,
    type CurveCrossing,
    type CurveIntersectionResult,
    type CurveIntersectionOptions,
    type CurveIntersectionSolver,
    type CurveIntersectionUnsupportedReason,
    type CurveOverlap,
    type CurveRef,
} from './CurveIntersection';
import { PARAM_RESOLUTION, TINY, UNIT_ZERO } from './tolerances/basis';
import { DISTINCT_ROOT_PARAM, FIRST_FLATNESS_REL, NEWTON_FD_STEP, PARAM_STEP_STALL, ROUNDING_ZERO } from './tolerances/math';
import { CENTRAL_DIFF_STEP } from './tolerances/shared';
import { findOverlaps, projectOnto, togetherBeside } from './CurveOverlapSearch';
import { type Box, boxOf, maxDistanceFromChord } from './CurvePieceBounds';
import { withArcEndContacts } from './ArcEndContacts';
import { isSurfaceBorne, uvCurveAt } from '../half-edge/CurveCarrier';
import { hypot2 } from './hypot';

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

/** The sentence for each refusal: the catalog's entry under the reason's own code. */
const messageOf = (reason: CurveIntersectionUnsupportedReason): string => sentences(say(reason));

function unsupported(reason: CurveIntersectionUnsupportedReason): CurveIntersectionResult {
    return { kind: 'unsupported', reason, message: messageOf(reason) };
}

/** Two segments are parallel under this `sin²` and are tested for overlap first. */
const PARALLEL_SINSQ = UNIT_ZERO;

/**
 * Merge crossings closer than `tol`, and sort by `tA`. Two roots a hair
 * apart are one contact seen twice (a tangency the root finder split), so
 * the merged one is flagged tangent when either was. `keep` picks which
 * point survives: the tighter one, or (for the closed forms, whose
 * cutter output must not move) the first along `a`.
 */
function dedupeCrossings(crossings: CurveCrossing[], tol: number, keep: 'tighter' | 'first' = 'tighter'): CurveCrossing[] {
    const out: CurveCrossing[] = [];
    const ordered = keep === 'first' ? crossings.slice().sort((p, q) => p.tA - q.tA) : crossings;
    for (const c of ordered) {
        const twin = out.findIndex((o) => o.point.distanceTo(c.point) <= tol);
        if (twin < 0) {
            out.push(c);
            continue;
        }
        // The same root found twice (two seeds) is not a tangency; two
        // distinct roots within `tol` of each other are.
        const o = out[twin];
        const tangent = o.tangent || c.tangent || Math.abs(o.tA - c.tA) + Math.abs(o.tB - c.tB) > DISTINCT_ROOT_PARAM;
        out[twin] = keep === 'tighter' && c.gap < o.gap ? { ...c, tangent } : { ...o, tangent };
    }
    return out.sort((p, q) => p.tA - q.tA);
}

/** Swap the roles of `a` and `b` in a result. */
function swapResult(r: CurveIntersectionResult, bAt: (t: number) => Vector3): CurveIntersectionResult {
    if (r.kind !== 'ok') return r;
    return {
        kind: 'ok',
        method: r.method,
        crossings: r.crossings
            .map((c) => ({ ...c, tA: c.tB, tB: c.tA }))
            .sort((p, q) => p.tA - q.tA),
        overlaps: r.overlaps
            .map((o): CurveOverlap => {
                const asc = o.b[0] <= o.b[1];
                const a: [number, number] = asc ? [o.b[0], o.b[1]] : [o.b[1], o.b[0]];
                const b: [number, number] = asc ? [o.a[0], o.a[1]] : [o.a[1], o.a[0]];
                return { a, b, points: [bAt(a[0]), bAt(a[1])] };
            })
            .sort((p, q) => p.a[0] - q.a[0]),
    };
}

// ─── Circular-interval overlap (arcs on one circle, in 3D or in (u, v)) ──

/** An arc as angles in a shared frame. */
interface AngularArc {
    start: number;
    sweep: number;
}

/**
 * The overlap of two arcs of ONE circle, both measured in the same
 * angular frame: pieces as parameter intervals on each, plus the
 * contacts (an end of one arc on the other that is not inside a shared
 * stretch). `minParam` is the shortest stretch on arc 1 (in its
 * parameter) that counts as an overlap rather than a contact.
 */
function circularOverlap(
    a1: AngularArc,
    a2: AngularArc,
    minParam: number,
): { pieces: Array<{ a: [number, number]; b: [number, number] }>; contacts: Array<{ tA: number; tB: number }> } {
    const tOn = (arc: AngularArc, angle: number) => angleToParameter(angle, arc.start, arc.sweep);
    const inSpan = (arc: AngularArc, angle: number) => isAngleInArcSpan(angle, arc.start, arc.sweep);
    const cuts = [0, 1];
    for (const t of [0, 1]) {
        const angle = a2.start + t * a2.sweep;
        if (inSpan(a1, angle)) cuts.push(tOn(a1, angle));
    }
    cuts.sort((p, q) => p - q);
    const raw: Array<[number, number]> = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
        const [x, y] = [cuts[i], cuts[i + 1]];
        if (y - x <= UNIT_ZERO) continue;
        if (inSpan(a2, a1.start + a1.sweep * ((x + y) / 2))) raw.push([x, y]);
    }
    const merged: Array<[number, number]> = [];
    for (const r of raw) {
        const last = merged[merged.length - 1];
        if (last && Math.abs(last[1] - r[0]) <= UNIT_ZERO) last[1] = r[1];
        else merged.push([r[0], r[1]]);
    }
    // Parameter on arc 2 is affine in parameter on arc 1 along a shared
    // stretch: dt₂ = (σ₁ / σ₂)·dt₁. Anchor it at the stretch's middle,
    // where arc 2's parameter is unambiguous even across its seam.
    const k = a1.sweep / a2.sweep;
    const pieces: Array<{ a: [number, number]; b: [number, number] }> = [];
    const contacts: Array<{ tA: number; tB: number }> = [];
    for (const [x, y] of merged) {
        const xm = (x + y) / 2;
        const bm = tOn(a2, a1.start + a1.sweep * xm);
        const b: [number, number] = [clamp01(bm + k * (x - xm)), clamp01(bm + k * (y - xm))];
        if (y - x <= minParam) contacts.push({ tA: xm, tB: bm });
        else pieces.push({ a: [x, y], b });
    }
    // Ends touching ends (no shared stretch): a contact.
    const insidePiece = (tA: number) => pieces.some((p) => tA >= p.a[0] - minParam && tA <= p.a[1] + minParam);
    for (const t1 of [0, 1]) {
        const angle = a1.start + t1 * a1.sweep;
        if (inSpan(a2, angle) && !insidePiece(t1)) contacts.push({ tA: t1, tB: tOn(a2, angle) });
    }
    for (const t2 of [0, 1]) {
        const angle = a2.start + t2 * a2.sweep;
        if (inSpan(a1, angle)) {
            const tA = tOn(a1, angle);
            if (!insidePiece(tA)) contacts.push({ tA, tB: t2 });
        }
    }
    return { pieces, contacts };
}

// ─── Closed forms ────────────────────────────────────────────────

/**
 * Two segments in 3D: their closest approach within `tol` (the legacy
 * cutter's arithmetic, unchanged, so the point is on `a`), or the stretch
 * they share when they lie along one line.
 */
function lineLine(a: CurveRef, b: CurveRef, tol: number): CurveIntersectionResult {
    const p1 = a.start, p2 = a.end, p3 = b.start, p4 = b.end;
    const u = new Vector3().subVectors(p2, p1);
    const v = new Vector3().subVectors(p4, p3);
    const A = u.dot(u);
    const B = u.dot(v);
    const C = v.dot(v);
    const D = A * C - B * B;
    const out: CurveIntersectionResult = { kind: 'ok', method: 'closed-form', crossings: [], overlaps: [] };
    if (!(A > 0) || !(C > 0)) return out; // a segment of zero length

    if (D <= PARALLEL_SINSQ * A * C) {
        // Parallel: along one line within `tol` (an overlap, or a touch end
        // to end), or apart.
        const distToA = (p: Vector3) => {
            const q = new Vector3().subVectors(p, p1);
            return Math.sqrt(Math.max(0, q.lengthSq() - (q.dot(u) ** 2) / A));
        };
        if (distToA(p3) <= tol && distToA(p4) <= tol) {
            const s3 = new Vector3().subVectors(p3, p1).dot(u) / A;
            const s4 = new Vector3().subVectors(p4, p1).dot(u) / A;
            const lo = Math.max(0, Math.min(s3, s4));
            const hi = Math.min(1, Math.max(s3, s4));
            const lenA = Math.sqrt(A);
            const tOnB = (s: number) => clamp01(p1.clone().addScaledVector(u, s).sub(p3).dot(v) / C);
            if ((hi - lo) * lenA > tol) {
                out.overlaps.push({
                    a: [lo, hi], b: [tOnB(lo), tOnB(hi)],
                    points: [p1.clone().addScaledVector(u, lo), p1.clone().addScaledVector(u, hi)],
                });
            } else if ((hi - lo) * lenA >= -tol) {
                // End to end along one line: one point, tangentially.
                const s = clamp01((lo + hi) / 2);
                const point = p1.clone().addScaledVector(u, s);
                const t = tOnB(s);
                out.crossings.push({ point, tA: s, tB: t, tangent: true, gap: point.distanceTo(p3.clone().addScaledVector(v, t)) });
            }
            return out;
        }
    }
    const c = segmentCrossing(a, b, tol);
    if (c) out.crossings.push(c);
    return out;
}

/**
 * A segment and an arc: `intersectLineArc` (in 3D; a hit must be on the
 * line within `tol`). Its discriminant test is absolute, so a line
 * tangent to a large circle can round to "no root"; when it returns
 * nothing, the tangent case is tested directly: the line's closest
 * approach to the circle's center, in the plane, is `R` within `tol`.
 */
function lineArc(a: CurveRef, arc: ArcCurve, tol: number): CurveIntersectionResult {
    const dir = new Vector3().subVectors(a.end, a.start);
    const hits = intersectLineArc(a.start, a.end, arc, undefined, tol);
    const crossings: CurveCrossing[] = hits.map((h) => ({
        point: h.point,
        tA: h.tLine,
        tB: h.tArc,
        tangent: sineBetween(dir, arcTangentAt(arc, h.tArc)) < TANGENT_SIN,
        gap: h.point.distanceTo(pointOnArc(arc, h.tArc)),
    }));
    if (crossings.length === 0) {
        const tangent = lineTouchingCircle(a, arc, tol);
        if (tangent) crossings.push(tangent);
    }
    return { kind: 'ok', method: 'closed-form', crossings: dedupeCrossings(crossings, tol, 'first'), overlaps: [] };
}

/**
 * ADR-107 — a segment and an ellipse, by pull-back to the unit circle
 * (`intersectLineEllipse`: a quadratic for a segment in the plane, the
 * plane crossing otherwise). A touch within `tol` is one tangent contact.
 */
function lineEllipse(a: CurveRef, e: EllipseCurve, tol: number): CurveIntersectionResult {
    const dir = new Vector3().subVectors(a.end, a.start);
    const crossings: CurveCrossing[] = intersectLineEllipse(a.start, a.end, e, tol, tol).map((h) => ({
        point: h.point,
        tA: h.tLine,
        tB: h.tEllipse,
        tangent: sineBetween(dir, ellipseTangentAt(e, h.tEllipse)) < TANGENT_SIN,
        gap: h.point.distanceTo(pointOnEllipse(e, h.tEllipse)),
    }));
    return { kind: 'ok', method: 'closed-form', crossings: dedupeCrossings(crossings, tol, 'first'), overlaps: [] };
}

// ─── Conic × conic (ADR-107) ─────────────────────────────────────

/** `f(φ) = a0 + a1·cos φ + b1·sin φ + a2·cos 2φ + b2·sin 2φ`. */
interface Trig2 {
    a0: number;
    a1: number;
    b1: number;
    a2: number;
    b2: number;
}

const trig2At = (f: Trig2, p: number) =>
    f.a0 + f.a1 * Math.cos(p) + f.b1 * Math.sin(p) + f.a2 * Math.cos(2 * p) + f.b2 * Math.sin(2 * p);

/** Samples that choose where the half-angle substitution puts its point at infinity. */
const TRIG2_ROTATION_SAMPLES = 16;
/** Bisection steps: enough to take any bracket down to the double's resolution. */
const BISECT_STEPS = 128;
/** Points of one conic tested on the other before two coplanar conics are called one curve. */
const COINCIDENCE_PROBES = 8;

/** A polynomial (ascending coefficients) at `x`, by Horner. */
function polyAt(c: readonly number[], x: number): number {
    let s = 0;
    for (let i = c.length - 1; i >= 0; i--) s = s * x + c[i];
    return s;
}

/**
 * The real roots in `[lo, hi]` of a polynomial (ascending coefficients):
 * between consecutive roots of its derivative the polynomial is monotone,
 * so each sign change there brackets exactly one root, found by bisection.
 */
function polyRootsIn(c: readonly number[], lo: number, hi: number): number[] {
    let n = c.length - 1;
    while (n > 0 && c[n] === 0) n--;
    if (n === 0) return [];
    if (n === 1) {
        const x = -c[0] / c[1];
        return x >= lo && x <= hi ? [x] : [];
    }
    const p = c.slice(0, n + 1);
    const d: number[] = [];
    for (let i = 1; i <= n; i++) d.push(i * p[i]);
    const knots = [lo, ...polyRootsIn(d, lo, hi), hi];
    const roots: number[] = [];
    for (let i = 0; i + 1 < knots.length; i++) {
        let x = knots[i], y = knots[i + 1];
        let fx = polyAt(p, x);
        const fy = polyAt(p, y);
        if (fx === 0) {
            roots.push(x);
            continue;
        }
        if (fy === 0 || Math.sign(fx) === Math.sign(fy)) continue;
        for (let k = 0; k < BISECT_STEPS; k++) {
            const m = (x + y) / 2;
            if (m <= x || m >= y) break;
            const fm = polyAt(p, m);
            if (Math.sign(fm) === Math.sign(fx)) {
                x = m;
                fx = fm;
            } else y = m;
        }
        roots.push((x + y) / 2);
    }
    if (polyAt(p, hi) === 0) roots.push(hi);
    return roots;
}

/**
 * The zeros of a degree-2 trigonometric polynomial on the circle, and the
 * angles where `|f|` is at a local extremum (where a touch is). With
 * `φ = φ0 + 2·atan t`, `(1 + t²)²·f` is a quartic in `t`; `φ0` puts
 * `t = ∞` where `|f|` is largest, so no root sits there and the quartic's
 * leading coefficient is that largest value. Its roots lie inside the
 * Cauchy bound, and so do its derivative's.
 */
function trig2Zeros(f: Trig2): { roots: number[]; extrema: number[] } {
    let far = 0, best = -1;
    for (let i = 0; i < TRIG2_ROTATION_SAMPLES; i++) {
        const p = (2 * Math.PI * i) / TRIG2_ROTATION_SAMPLES;
        const v = Math.abs(trig2At(f, p));
        if (v > best) {
            best = v;
            far = p;
        }
    }
    const p0 = far - Math.PI;
    const c1 = Math.cos(p0), s1 = Math.sin(p0), c2 = Math.cos(2 * p0), s2 = Math.sin(2 * p0);
    const a0 = f.a0;
    const a1 = f.a1 * c1 + f.b1 * s1, b1 = f.b1 * c1 - f.a1 * s1;
    const a2 = f.a2 * c2 + f.b2 * s2, b2 = f.b2 * c2 - f.a2 * s2;
    const q = [a0 + a1 + a2, 2 * b1 + 4 * b2, 2 * a0 - 6 * a2, 2 * b1 - 4 * b2, a0 - a1 + a2];
    const lead = Math.abs(q[4]);
    if (!(lead > 0)) return { roots: [], extrema: [] };
    const bound = 1 + Math.max(Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]), Math.abs(q[3])) / lead;
    const toPhi = (t: number) => p0 + 2 * Math.atan(t);
    const roots = polyRootsIn(q, -bound, bound);
    const extrema = polyRootsIn([q[1], 2 * q[2], 3 * q[3], 4 * q[4]], -bound, bound);
    // Between two adjacent roots there is at least one extremum (Rolle).
    // When there is exactly one, `f` keeps one sign and rises and falls
    // once there: a hump between two crossings, however low, is not a
    // touch. A touch between two crossings comes with an extremum on each
    // side of it (where the curves part beyond it), so three or more.
    const touches = extrema.filter((x) => {
        const lo = roots.filter((r) => r < x).pop();
        const hi = roots.find((r) => r > x);
        if (lo === undefined || hi === undefined) return true;
        return extrema.filter((y) => y > lo && y < hi).length > 1;
    });
    return { roots: roots.map(toPhi), extrema: touches.map(toPhi) };
}

/**
 * The parameter of the angle `th` on `e`: in its sweep, or (when it lies
 * just past an end, within `tol` of that end in the world) the end.
 * `null` when it is off the sweep.
 */
function conicParam(e: EllipseCurve, th: number, tol: number): number | null {
    if (Math.abs(e.sweepAngle) >= 2 * Math.PI || isAngleInArcSpan(th, e.startAngle, e.sweepAngle)) {
        return angleToParameter(th, e.startAngle, e.sweepAngle);
    }
    const p = pointOnEllipseAtAngle(e, th);
    const d0 = p.distanceTo(pointOnEllipse(e, 0)), d1 = p.distanceTo(pointOnEllipse(e, 1));
    if (Math.min(d0, d1) > tol) return null;
    return d0 <= d1 ? 0 : 1;
}

/** `e`'s frame as a map from world points (or, with `vector`, directions) to its source circle's `(x, y)` and the height off its plane. */
function conicChart(e: EllipseCurve, n: Vector3) {
    const uu = e.axisU.lengthSq(), vv = e.axisV.lengthSq(), uv = e.axisU.dot(e.axisV);
    const det = uu * vv - uv * uv;
    return (w: Vector3, vector = false) => {
        const r = vector ? w : new Vector3().subVectors(w, e.center);
        const wu = r.dot(e.axisU), wv = r.dot(e.axisV);
        return { x: (vv * wu - uv * wv) / det, y: (uu * wv - uv * wu) / det, h: r.dot(n) };
    };
}

/**
 * World distance from a point (in `e`'s chart) to `e`'s full curve, along
 * the ray from its center in the source circle's frame, and off its plane.
 */
function conicMiss(e: EllipseCurve, x: number, y: number, h: number): number {
    const r = hypot2(x, y);
    if (!(r > 0)) return Infinity;
    const k = 1 - 1 / r;
    return hypot2(new Vector3().addScaledVector(e.axisU, x * k).addScaledVector(e.axisV, y * k).length(), h);
}

/**
 * ADR-107 — two conics (an arc is the round case, `ellipseFromArc`), in
 * closed form. `null` when either is collapsed (the generic path decides).
 *
 * - In one plane: the second, pulled into the first's source-circle frame,
 *   is `q(φ) = c + u·cos φ + v·sin φ`, and it meets the first where
 *   `|q(φ)|² = 1`, a trigonometric polynomial of degree 2 (`trig2Zeros`):
 *   at most four crossings, and a touch where `|q|²` has an extremum
 *   within `tol` of the curve. When every probe of one lies on the other
 *   they are one conic, and the map between their source circles is a
 *   rotation or a reflection, so the shared stretch is the angular overlap
 *   (`circularOverlap`), as for co-circular arcs.
 * - Otherwise: where each crosses the other's plane (`R·cos(φ − α) = −K`)
 *   and that point is on the other within `tol`.
 */
function conicConic(e1: EllipseCurve, e2: EllipseCurve, tol: number): CurveIntersectionResult | null {
    const n1 = ellipseNormal(e1), n2 = ellipseNormal(e2);
    if (!n1 || !n2) return null;
    const chart1 = conicChart(e1, n1);
    const out: CurveIntersectionResult = { kind: 'ok', method: 'closed-form', crossings: [], overlaps: [] };
    const found: CurveCrossing[] = [];
    /** A meeting at `e1`'s angle `th1` and `e2`'s angle `th2`, if both are in their sweeps. */
    const meet = (th1: number, th2: number, touch: boolean) => {
        const tA = conicParam(e1, th1, tol), tB = conicParam(e2, th2, tol);
        if (tA === null || tB === null) return;
        const point = pointOnEllipse(e1, tA);
        const gap = point.distanceTo(pointOnEllipse(e2, tB));
        if (gap > tol) return;
        const tangent = touch || sineBetween(ellipseTangentAt(e1, tA), ellipseTangentAt(e2, tB)) < TANGENT_SIN;
        found.push({ point, tA, tB, tangent, gap });
    };

    const A = n1.dot(e2.axisU), B = n1.dot(e2.axisV), K = n1.dot(e2.center) - n1.dot(e1.center);
    if (hypot2(A, B) <= tol && Math.abs(K) <= tol) {
        const c = chart1(e2.center), u = chart1(e2.axisU, true), v = chart1(e2.axisV, true);
        const on1 = (phi: number) => {
            const x = c.x + u.x * Math.cos(phi) + v.x * Math.sin(phi);
            const y = c.y + u.y * Math.cos(phi) + v.y * Math.sin(phi);
            return { x, y, miss: conicMiss(e1, x, y, c.h + u.h * Math.cos(phi) + v.h * Math.sin(phi)) };
        };
        let coincident = true;
        for (let i = 0; i < COINCIDENCE_PROBES && coincident; i++) {
            coincident = on1((2 * Math.PI * i) / COINCIDENCE_PROBES).miss <= tol;
        }
        if (coincident) {
            // One conic: e2's angle φ is e1's angle θ0 + s·φ.
            const s = Math.sign(u.x * v.y - u.y * v.x) || 1;
            const q0 = on1(e2.startAngle);
            const start = Math.atan2(q0.y, q0.x);
            const minParam = tol / Math.max(ellipseMajorRadius(e1) * Math.abs(e1.sweepAngle), TINY);
            const { pieces, contacts } = circularOverlap(
                { start: e1.startAngle, sweep: e1.sweepAngle }, { start, sweep: s * e2.sweepAngle }, minParam);
            out.overlaps = pieces.map((p) => ({
                a: p.a, b: p.b, points: [pointOnEllipse(e1, p.a[0]), pointOnEllipse(e1, p.a[1])] as [Vector3, Vector3],
            }));
            // A closed conic's seam inside a shared stretch is not a contact.
            const onOverlap = (p: Vector3) => out.overlaps.some((o) => o.points.some((q) => q.distanceTo(p) <= tol));
            out.crossings = contacts.map((k) => {
                const point = pointOnEllipse(e1, k.tA);
                return { point, tA: k.tA, tB: k.tB, tangent: true, gap: point.distanceTo(pointOnEllipse(e2, k.tB)) };
            }).filter((k) => !onOverlap(k.point)).sort((p, q) => p.tA - q.tA);
            return out;
        }
        // |c + u cos φ + v sin φ|² − 1, expanded in cos φ, sin φ, cos 2φ, sin 2φ.
        const dot = (p: { x: number; y: number }, q: { x: number; y: number }) => p.x * q.x + p.y * q.y;
        const uu = dot(u, u), vv = dot(v, v);
        const { roots, extrema } = trig2Zeros({
            a0: dot(c, c) + (uu + vv) / 2 - 1,
            a1: 2 * dot(c, u),
            b1: 2 * dot(c, v),
            a2: (uu - vv) / 2,
            b2: dot(u, v),
        });
        const at = (phi: number, touch: boolean) => {
            const q = on1(phi);
            if (q.miss <= tol) meet(Math.atan2(q.y, q.x), phi, touch);
        };
        for (const phi of roots) at(phi, false);
        for (const phi of extrema) at(phi, true);
    } else {
        // Each conic where it crosses the other's plane, kept when on the other.
        const chart2 = conicChart(e2, n2);
        const crossPlane = (e: EllipseCurve, n: Vector3, d: number): number[] => {
            const a = n.dot(e.axisU), b = n.dot(e.axisV), k = n.dot(e.center) - d;
            const R = hypot2(a, b);
            if (!(R > 0) || Math.abs(k) > R + tol) return [];
            const alpha = Math.atan2(b, a);
            const delta = Math.acos(Math.max(-1, Math.min(1, -k / R)));
            return delta === 0 ? [alpha] : [alpha - delta, alpha + delta];
        };
        for (const phi of crossPlane(e2, n1, n1.dot(e1.center))) {
            const q = chart1(pointOnEllipseAtAngle(e2, phi));
            if (conicMiss(e1, q.x, q.y, q.h) <= tol) meet(Math.atan2(q.y, q.x), phi, false);
        }
        for (const th of crossPlane(e1, n2, n2.dot(e2.center))) {
            const q = chart2(pointOnEllipseAtAngle(e1, th));
            if (conicMiss(e2, q.x, q.y, q.h) <= tol) meet(th, Math.atan2(q.y, q.x), false);
        }
    }
    out.crossings = dedupeCrossings(found, tol, 'first');
    return out;
}

/** A segment tangent to an arc's circle (within `tol`, in its plane, in its span), or `null`. */
function lineTouchingCircle(a: CurveRef, arc: ArcCurve, tol: number): CurveCrossing | null {
    const d = new Vector3().subVectors(a.end, a.start);
    const len2 = d.lengthSq();
    if (!(len2 > 0)) return null;
    const s = clamp01(new Vector3().subVectors(arc.center, a.start).dot(d) / len2);
    const point = a.start.clone().addScaledVector(d, s);
    const w = new Vector3().subVectors(point, arc.center);
    const off = w.dot(arc.normal);
    const radial = w.addScaledVector(arc.normal, -off).length();
    if (Math.abs(off) > tol || Math.abs(radial - arc.radius) > tol) return null;
    const angle = pointToArcAngle(arc, point);
    if (!isAngleInArcSpan(angle, arc.startAngle, arc.sweepAngle)) return null;
    const tB = angleToParameter(angle, arc.startAngle, arc.sweepAngle);
    return { point, tA: s, tB, tangent: true, gap: point.distanceTo(pointOnArc(arc, tB)) };
}

/** Two arcs on one circle (within `tol`): the angular overlap. */
function coCircular(a1: ArcCurve, a2: ArcCurve, tol: number): boolean {
    if (1 - Math.abs(a1.normal.dot(a2.normal)) > PARALLEL_SINSQ) return false;
    if (Math.abs(a1.radius - a2.radius) > tol) return false;
    return a1.center.distanceTo(a2.center) <= tol;
}

function arcArc(a1: ArcCurve, a2: ArcCurve, tol: number): CurveIntersectionResult {
    if (coCircular(a1, a2, tol)) {
        // Arc 2 in arc 1's angular frame: its start point's angle, and its
        // sweep's sense as seen about arc 1's normal.
        const start = pointToArcAngle(a1, pointOnArc(a2, 0));
        const sweep = a2.sweepAngle * Math.sign(a1.normal.dot(a2.normal));
        const minParam = tol / Math.max(a1.radius * Math.abs(a1.sweepAngle), TINY);
        const { pieces, contacts } = circularOverlap({ start: a1.startAngle, sweep: a1.sweepAngle }, { start, sweep }, minParam);
        return {
            kind: 'ok',
            method: 'closed-form',
            crossings: contacts.map((c) => {
                const point = pointOnArc(a1, c.tA);
                return { point, tA: c.tA, tB: c.tB, tangent: true, gap: point.distanceTo(pointOnArc(a2, c.tB)) };
            }).sort((p, q) => p.tA - q.tA),
            overlaps: pieces.map((p) => ({ a: p.a, b: p.b, points: [pointOnArc(a1, p.a[0]), pointOnArc(a1, p.a[1])] as [Vector3, Vector3] })),
        };
    }
    const hits = intersectArcArc(a1, a2);
    const tangent = (tA: number, tB: number): boolean => sineBetween(arcTangentAt(a1, tA), arcTangentAt(a2, tB)) < TANGENT_SIN;
    const crossings = dedupeCrossings(hits.map((h) => ({
        point: h.point, tA: h.tArc1, tB: h.tArc2, tangent: tangent(h.tArc1, h.tArc2),
        gap: pointOnArc(a1, h.tArc1).distanceTo(pointOnArc(a2, h.tArc2)),
    })), tol, 'first');
    return { kind: 'ok', method: 'closed-form', crossings: withArcEndContacts(a1, a2, crossings, tol, tangent), overlaps: [] };
}


// ─── Constants ───────────────────────────────────────────────────

/** Pieces a sampled curve (trim, ADR-106 curve) starts subdivided into. */
const SAMPLED_INITIAL_PIECES = 32;
/** Sub-intervals per sampled piece (5 samples). */
const SAMPLED_SUBDIVISIONS = 4;

/** Each resolution is this much finer than the last. */
const LEVEL_RATIO = 1 / 16;
/** Resolutions tried before `unresolved-topology`. */
const MAX_LEVELS = 6;
/** Interval pairs examined per resolution before `unresolved-topology`. */
const MAX_PAIRS = 200_000;
/** A piece narrower than this in parameter is not split further. */
const MIN_PIECE_DT = UNIT_ZERO;
/**
 * Points a curve may read off a chord (`Evaluable.misses`) before the pair
 * is `unresolved-topology`. Where a span solves at some parameters and not
 * at others, the curve jumps between the true curve and the chord, and the
 * subdivision would split across each jump down to `MIN_PIECE_DT`, every
 * point a failed solve.
 */
const MAX_MISSES = 256;


/** Finite-difference step for the Newton Jacobian, in parameter. */
const FD_STEP = NEWTON_FD_STEP;
/** Newton iterations. */
const NEWTON_ITERS = 64;


// ─── Evaluables: one entry per curve kind ────────────────────────

/**
 * A parameter interval of a curve with a CONSERVATIVE enclosure: the
 * curve over `[t0, t1]` lies inside `box`, and within `flat` of the chord
 * `p0 → p1`.
 */
interface Piece extends Box {
    t0: number;
    t1: number;
    p0: Vector3;
    p1: Vector3;
    flat: number;
    split(): [Piece, Piece];
}

/** A curve the generic path can solve: a point evaluator on `[0, 1]` and its initial pieces. */
interface Evaluable {
    at(t: number): Vector3;
    pieces(): readonly Piece[];
    /**
     * A box holding the whole curve, cheaper than its pieces (a trim's
     * host surface), to reject a far-away pair before sampling anything.
     */
    coarse?: () => Box | null;
    /** How many points so far the evaluator could not solve and read off a chord instead. */
    misses?: () => number;
}

interface Ctx {
    hostOf: (id: string) => Face | null;
}

type EvaluableOrRefusal = Evaluable | CurveIntersectionUnsupportedReason;

/**
 * The evaluator for each curve kind. Adding a kind to `EdgeCurve` is a
 * type error here until it has an entry (ADR-107's ellipse is one line:
 * an `Evaluable` from its point evaluator, or a conic piece like the arc's).
 */
const EVALUATORS: {
    [K in EdgeCurve['type']]: (ref: CurveRef & { curve: Extract<EdgeCurve, { type: K }> }, ctx: Ctx) => EvaluableOrRefusal;
} = {
    'line': (ref) => lineEvaluable(ref.start, ref.end),
    'arc': (ref) => arcEvaluable(ref.curve),
    'ellipse': (ref) => ellipseEvaluable(ref.curve),
    'bezier-cubic': (ref) => bezierEvaluable(ref.curve.controls, null),
    'rational-bezier-cubic': (ref) => bezierEvaluable(ref.curve.controls, ref.curve.weights),
    'bezier-general': (ref) => bezierEvaluable(ref.curve.controls, null),
    'rational-bezier-general': (ref) => bezierEvaluable(ref.curve.controls, ref.curve.weights),
    'surface-trim': (ref, ctx) => trimEvaluable(ref.curve, ctx),
    'surface-intersection': (ref) => surfaceIntersectionEvaluable(ref.curve),
    'patch-intersection': (ref) => patchIntersectionEvaluable(ref.curve),
    'trim-rim': (ref) => rowEvaluable(ref.curve),
};

function evaluableOf(ref: CurveRef, ctx: Ctx): EvaluableOrRefusal {
    const make = EVALUATORS[ref.curve.type] as ((r: CurveRef, c: Ctx) => EvaluableOrRefusal) | undefined;
    return make ? make(ref, ctx) : 'unsupported-kind';
}

// line

function lineEvaluable(start: Vector3, end: Vector3): Evaluable {
    const at = (t: number) => start.clone().lerp(end, t);
    const piece = (t0: number, t1: number): Piece => {
        const p0 = at(t0);
        const p1 = at(t1);
        return {
            ...boxOf([p0, p1], 0), t0, t1, p0, p1, flat: 0,
            split: () => [piece(t0, (t0 + t1) / 2), piece((t0 + t1) / 2, t1)],
        };
    };
    return { at, pieces: () => [piece(0, 1)] };
}

// arc

/**
 * An arc piece's enclosure is its rational quadratic control triangle:
 * for a sub-sweep `Δ < π` the arc lies in the triangle of its two end
 * points and the meeting point of its end tangents,
 * `C + R / cos(Δ/2) · dir(mid)`, and its distance from the chord is the
 * sagitta `R·(1 − cos(Δ/2))`, exactly.
 */
function arcEvaluable(arc: ArcCurve): Evaluable {
    const at = (t: number) => pointOnArc(arc, t);
    const piece = (t0: number, t1: number): Piece => {
        const p0 = at(t0);
        const p1 = at(t1);
        const half = Math.abs(arc.sweepAngle * (t1 - t0)) / 2;
        const mid = at((t0 + t1) / 2).sub(arc.center).multiplyScalar(1 / Math.cos(half)).add(arc.center);
        return {
            ...boxOf([p0, p1, mid], 0), t0, t1, p0, p1,
            flat: arc.radius * (1 - Math.cos(half)),
            split: () => [piece(t0, (t0 + t1) / 2), piece((t0 + t1) / 2, t1)],
        };
    };
    const n = Math.max(1, Math.ceil(Math.abs(arc.sweepAngle) / (Math.PI / 2)));
    return { at, pieces: () => Array.from({ length: n }, (_, i) => piece(i / n, (i + 1) / n)) };
}

// ellipse (ADR-107)

/**
 * An ellipse piece's enclosure is the affine image of the arc piece's: the
 * triangle of its end points and `C + (P(mid) − C) / cos(Δ/2)` (affine maps
 * keep convex hulls), and its distance from the chord is at most that
 * apex's.
 */
function ellipseEvaluable(e: EllipseCurve): Evaluable {
    const at = (t: number) => pointOnEllipse(e, t);
    const piece = (t0: number, t1: number): Piece => {
        const p0 = at(t0);
        const p1 = at(t1);
        const half = Math.abs(e.sweepAngle * (t1 - t0)) / 2;
        const apex = at((t0 + t1) / 2).sub(e.center).multiplyScalar(1 / Math.cos(half)).add(e.center);
        return {
            ...boxOf([p0, p1, apex], 0), t0, t1, p0, p1,
            flat: maxDistanceFromChord([apex], p0, p1),
            split: () => [piece(t0, (t0 + t1) / 2), piece((t0 + t1) / 2, t1)],
        };
    };
    const n = Math.max(1, Math.ceil(Math.abs(e.sweepAngle) / (Math.PI / 2)));
    return { at, pieces: () => Array.from({ length: n }, (_, i) => piece(i / n, (i + 1) / n)) };
}

// Béziers, every kind, in homogeneous form

type Homogeneous = number[][]; // [w·x, w·y, w·z, w] per control

function lift(controls: readonly Vector3[], weights: readonly number[] | null): Homogeneous {
    return controls.map((p, i) => {
        const w = weights ? weights[i] : 1;
        return [p.x * w, p.y * w, p.z * w, w];
    });
}

function project(h: number[]): Vector3 {
    return new Vector3(h[0] / h[3], h[1] / h[3], h[2] / h[3]);
}

/** Homogeneous de Casteljau: the point at `t`. */
function bezierPointH(H: Homogeneous, t: number): Vector3 {
    const row = H.map((h) => h.slice());
    for (let level = 1; level < row.length; level++) {
        for (let i = 0; i < row.length - level; i++) {
            for (let k = 0; k < 4; k++) row[i][k] += (row[i + 1][k] - row[i][k]) * t;
        }
    }
    return project(row[0]);
}

/** Homogeneous de Casteljau split at `t`. */
function splitH(H: Homogeneous, t: number): [Homogeneous, Homogeneous] {
    let row = H;
    const left: number[][] = [row[0]];
    const right: number[][] = [row[row.length - 1]];
    while (row.length > 1) {
        const next: number[][] = [];
        for (let i = 0; i + 1 < row.length; i++) {
            const a = row[i];
            const b = row[i + 1];
            next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]);
        }
        left.push(next[0]);
        right.push(next[next.length - 1]);
        row = next;
    }
    return [left, right.reverse()];
}

/**
 * A Bézier piece's enclosure is its own control polygon: with positive
 * weights, a rational Bézier lies in the convex hull of its projected
 * control points, so the box of the controls holds it and the furthest
 * control from the chord bounds its distance from the chord. A
 * sub-interval's controls come from the homogeneous de Casteljau split,
 * so the bound tightens as the piece shrinks.
 */
function bezierEvaluable(controls: readonly Vector3[], weights: readonly number[] | null): Evaluable {
    const H0 = lift(controls, weights);
    const at = (t: number) => bezierPointH(H0, t);
    const piece = (H: Homogeneous, t0: number, t1: number): Piece => {
        const pts = H.map(project);
        const p0 = pts[0];
        const p1 = pts[pts.length - 1];
        return {
            ...boxOf(pts, 0), t0, t1, p0, p1,
            flat: maxDistanceFromChord(pts, p0, p1),
            split: () => {
                const [l, r] = splitH(H, 0.5);
                const tm = (t0 + t1) / 2;
                return [piece(l, t0, tm), piece(r, tm, t1)];
            },
        };
    };
    return { at, pieces: () => [piece(H0, 0, 1)] };
}

// Sampled curves: surface trims and ADR-106 intersection curves

/**
 * A curve known only through its point evaluator. A piece over
 * `[t0, t1]` is sampled at `SAMPLED_SUBDIVISIONS + 1` evenly spaced
 * parameters (shared with its neighbors and children through a memo),
 * and its enclosure is the box of those samples grown by a margin `m`.
 *
 * Why `m` holds. The piece's curve `c` is smooth (a rail-pair surface
 * evaluated along a smooth `(u, v)` curve, or an ADR-106 branch between
 * its chart nodes). Between two samples `h` apart, `c` stays within
 * `h²/8 · max|c''|` of the straight segment joining them (the linear
 * interpolation error bound). A second difference of the samples,
 * `|c(t−h) − 2c(t) + c(t+h)|`, equals `h²·|c''|` at some point of the
 * piece, so `m = max|Δ²| / 2` is FOUR times the bound when `|c''|` varies
 * by less than that factor across the piece. Every curve starts split
 * into `SAMPLED_INITIAL_PIECES` pieces, so a piece is at most 1/32 of the
 * curve and its `|c''|` has little room to vary; subdivision only
 * shrinks it further. The same margin is added to the flatness (the
 * samples' distance from the chord), so the leaf test stays honest. The
 * two-resolution agreement check is the second guard: a crossing a
 * coarse enclosure missed would make two resolutions disagree.
 */
function sampledEvaluable(evalAt: (t: number) => Vector3, curve?: EdgeCurve): Evaluable {
    const memo = curve ? curveMemo(curve) : new Map<number, Vector3>();
    const at = (t: number): Vector3 => {
        let p = memo.get(t);
        if (!p) { p = evalAt(t); if (memo.size < SAMPLED_MEMO_POINTS) memo.set(t, p); }
        return p.clone();
    };
    const piece = (t0: number, t1: number): Piece => {
        const pts: Vector3[] = [];
        for (let k = 0; k <= SAMPLED_SUBDIVISIONS; k++) {
            pts.push(at(k === SAMPLED_SUBDIVISIONS ? t1 : t0 + ((t1 - t0) * k) / SAMPLED_SUBDIVISIONS));
        }
        let second = 0;
        for (let k = 1; k < pts.length - 1; k++) {
            const d2 = pts[k - 1].clone().addScaledVector(pts[k], -2).add(pts[k + 1]).length();
            if (d2 > second) second = d2;
        }
        const margin = second / 2;
        const p0 = pts[0];
        const p1 = pts[pts.length - 1];
        return {
            ...boxOf(pts, margin), t0, t1, p0, p1,
            flat: maxDistanceFromChord(pts, p0, p1) + margin,
            split: () => [piece(t0, (t0 + t1) / 2), piece((t0 + t1) / 2, t1)],
        };
    };
    const first = (): Piece[] => Array.from({ length: SAMPLED_INITIAL_PIECES }, (_, i) =>
        piece(i / SAMPLED_INITIAL_PIECES, (i + 1) / SAMPLED_INITIAL_PIECES));
    // A curve asked against every edge of a loop (`Imprint.cutsOf`) starts each solve from these.
    return { at, pieces: () => (curve ? curvePieces(curve, first) : first()) };
}

/** A trim's host as its rails see it (a `trimmed-rail` face through its rail view). */
function resolveHost(trim: SurfaceTrim, ctx: Ctx): Face | null {
    const face = ctx.hostOf(trim.hostFaceId);
    if (!face) return null;
    const host = railHostOf(face);
    return host && hasRails(host.surface) ? host : null;
}

/** Whether a rail-pair host's `u` wraps (a closed band: both rails self-loops). */
function isClosedBand(host: Face): boolean {
    const s = host.surface;
    return hasRails(s)
        && s.railA.twin?.vertex === s.railA.vertex
        && s.railB.twin?.vertex === s.railB.vertex;
}

/**
 * `S(u, v) = (1 − v)·A(u) + v·B(u)` on a rail host, read exactly as
 * `tessellateSurfaceTrim` reads it (rail B at `1 − u`; `u` wrapped on a
 * closed band, where a trim may carry continuous `u` across the seam).
 */
function hostSurfacePoint(host: Face, closed: boolean, u: number, v: number): Vector3 {
    const s = host.surface;
    if (!hasRails(s)) throw new SurfaceTrimUnresolved('host-has-no-rails', host.id, 'no rails');
    const uu = closed ? u - Math.floor(u) : u;
    const a = sampleHalfEdgeAtParameters(s.railA, [uu])[0];
    const b = sampleHalfEdgeAtParameters(s.railB, [1 - uu])[0];
    return new Vector3(
        (1 - v) * a.x + v * b.x,
        (1 - v) * a.y + v * b.y,
        (1 - v) * a.z + v * b.z,
    );
}

/** The `(u, v)` of a uv-line or uv-arc at `t` (the carrier's own reading). */
const uvAt = uvCurveAt;

function trimEvaluable(trim: SurfaceTrim, ctx: Ctx): EvaluableOrRefusal {
    const host = resolveHost(trim, ctx);
    // A developed arc or (ADR-108 D7) a geodesic circle: the lazy evaluator.
    if (isIntrinsicCircleTrim(trim)) {
        const impl = developedArcImplOrNull();
        if (!impl) return 'evaluator-not-loaded';
        if (!host) return 'host-unresolved';
        return sampledEvaluable((t) => impl.developedArcPoints(trim, host, [t])[0]);
    }
    if (!host) return 'host-unresolved';
    // A `uv-line` / `uv-arc` carries no offset (validator rule 15).
    if (trim.offset !== undefined && trim.offset !== 0) return 'unsupported-kind';
    const uv = trim.uvCurve as UVLine | UVArc;
    const closed = isClosedBand(host);
    const E = sampledEvaluable((t) => {
        const [u, v] = uvAt(uv, t);
        return hostSurfacePoint(host, closed, u, v);
    });
    return { ...E, coarse: () => railHullBox(host, ctx) };
}

/**
 * A box holding a rail-pair surface: `S(u, v) = (1 − v)·A(u) + v·B(u)`
 * with `v ∈ [0, 1]` lies in the convex hull of the two rails, so the box
 * of the rails' own enclosures holds every trim drawn on it. `null` when
 * a rail is not a curve with a cheap enclosure.
 */
function railHullBox(host: Face, ctx: Ctx): Box | null {
    const s = host.surface;
    if (!hasRails(s)) return null;
    const boxes: Box[] = [];
    for (const rail of [s.railA, s.railB]) {
        if (!rail.twin || isSurfaceBorne(rail.curve)) return null;
        const E = evaluableOf({ curve: rail.curve, start: rail.twin.vertex.position, end: rail.vertex.position }, ctx);
        if (typeof E === 'string') return null;
        boxes.push(unionBox(E.pieces()));
    }
    return unionBox(boxes);
}

function surfaceIntersectionEvaluable(curve: SurfaceIntersectionCurve): EvaluableOrRefusal {
    // The chart's nodes alone are a coarse reading; only the lazy
    // evaluator puts every point on both surfaces.
    const impl = surfaceIntersectionImplOrNull();
    if (!impl) return 'evaluator-not-loaded';
    // Counted per curve: the pieces a curve starts from are shared between solves (`curvePieces`), and split through the first evaluator.
    const miss = () => { missesOf.set(curve, (missesOf.get(curve) ?? 0) + 1); };
    const before = missesOf.get(curve) ?? 0;
    return { ...sampledEvaluable((t) => impl.pointsAt(curve, [t], miss)[0], curve), misses: () => (missesOf.get(curve) ?? 0) - before };
}

/** Points of each surface-intersection curve read off a chord so far ({@link Evaluable.misses}). */
const missesOf = new WeakMap<SurfaceIntersectionCurve, number>();

/** ADR-108 K4 — the curve a grid surface shares with another, through its lazy evaluator. */
function patchIntersectionEvaluable(curve: PatchIntersectionCurve): EvaluableOrRefusal {
    const impl = patchIntersectionImplOrNull();
    if (!impl) return 'evaluator-not-loaded';
    return sampledEvaluable((t) => impl.pointsAt(curve, [t])[0], curve);
}

/** A row edge, through the rail value's lazy evaluator. */
function rowEvaluable(curve: RowEdgeCurve): EvaluableOrRefusal {
    if (!rowEdgePointsAt(curve, [0])) return 'evaluator-not-loaded';
    return sampledEvaluable((t) => (rowEdgePointsAt(curve, [t]) as Vector3[])[0], curve);
}

/** The unit tangent of `E` at `t`, by a central difference (one-sided at the ends). */
function derivative(E: Evaluable, t: number): Vector3 {
    const lo = Math.max(0, t - FD_STEP);
    const hi = Math.min(1, t + FD_STEP);
    return E.at(hi).sub(E.at(lo)).divideScalar(hi - lo);
}


// ─── Trims on one host, in its (u, v) ────────────────────────────

interface UVCrossing {
    tA: number;
    tB: number;
    tangent: boolean;
}

/** A 2D segment `s + λ·d`, `λ ∈ [0, 1]`. */
function uvSegment(uv: UVLine): { s: readonly [number, number]; d: [number, number] } {
    return { s: uv.start, d: [uv.end[0] - uv.start[0], uv.end[1] - uv.start[1]] };
}

const cross2 = (a: [number, number], b: [number, number]) => a[0] * b[1] - a[1] * b[0];
const dot2 = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];

function uvLineLine(
    A: UVLine, B: UVLine, shift: number, tolUV: number,
): { crossings: UVCrossing[]; overlaps: Array<{ a: [number, number]; b: [number, number] }> } {
    const { s: s1, d: d1 } = uvSegment(A);
    const { s: s2raw, d: d2 } = uvSegment(B);
    const s2: [number, number] = [s2raw[0] + shift, s2raw[1]];
    const r: [number, number] = [s2[0] - s1[0], s2[1] - s1[1]];
    const den = cross2(d1, d2);
    const l1 = Math.hypot(...d1);
    const l2 = Math.hypot(...d2);
    const out = { crossings: [] as UVCrossing[], overlaps: [] as Array<{ a: [number, number]; b: [number, number] }> };
    if (!(l1 > 0) || !(l2 > 0)) return out;
    if (Math.abs(den) > Math.sqrt(PARALLEL_SINSQ) * l1 * l2) {
        const lam = cross2(r, d2) / den;
        const mu = cross2(r, d1) / den;
        const e1 = tolUV / l1;
        const e2 = tolUV / l2;
        if (lam >= -e1 && lam <= 1 + e1 && mu >= -e2 && mu <= 1 + e2) {
            out.crossings.push({ tA: clamp01(lam), tB: clamp01(mu), tangent: Math.abs(den) / (l1 * l2) < TANGENT_SIN });
        }
        return out;
    }
    // Parallel: along one line within tolUV?
    const distTo1 = (p: [number, number]) => Math.abs(cross2(d1, [p[0] - s1[0], p[1] - s1[1]])) / l1;
    const e2end: [number, number] = [s2[0] + d2[0], s2[1] + d2[1]];
    if (distTo1(s2) > tolUV || distTo1(e2end) > tolUV) return out;
    const lamOf = (p: [number, number]) => dot2([p[0] - s1[0], p[1] - s1[1]], d1) / (l1 * l1);
    const muOf = (lam: number) => clamp01(dot2([s1[0] + lam * d1[0] - s2[0], s1[1] + lam * d1[1] - s2[1]], d2) / (l2 * l2));
    const la = lamOf(s2);
    const lb = lamOf(e2end);
    const lo = Math.max(0, Math.min(la, lb));
    const hi = Math.min(1, Math.max(la, lb));
    if ((hi - lo) * l1 > tolUV) out.overlaps.push({ a: [lo, hi], b: [muOf(lo), muOf(hi)] });
    else if ((hi - lo) * l1 >= -tolUV) {
        const lam = clamp01((lo + hi) / 2);
        out.crossings.push({ tA: lam, tB: muOf(lam), tangent: true });
    }
    return out;
}

function uvLineArc(L: UVLine, C: UVArc, shift: number, tolUV: number): UVCrossing[] {
    const { s, d } = uvSegment(L);
    const c: [number, number] = [C.center[0] + shift, C.center[1]];
    const f: [number, number] = [s[0] - c[0], s[1] - c[1]];
    const a = dot2(d, d);
    if (!(a > 0)) return [];
    const b = 2 * dot2(f, d);
    const cc = dot2(f, f) - C.radius * C.radius;
    const disc = b * b - 4 * a * cc;
    // Tangency band: the line within tolUV of the circle.
    const lenD = Math.sqrt(a);
    const distCenter = Math.abs(cross2(d, f)) / lenD;
    const tangent = Math.abs(distCenter - C.radius) <= tolUV;
    if (disc < 0 && !tangent) return [];
    const root = Math.sqrt(Math.max(0, disc));
    const lams = tangent ? [-b / (2 * a)] : [(-b - root) / (2 * a), (-b + root) / (2 * a)];
    const out: UVCrossing[] = [];
    const e = tolUV / lenD;
    for (const lam of lams) {
        if (lam < -e || lam > 1 + e) continue;
        const lc = clamp01(lam);
        const angle = Math.atan2(s[1] + lc * d[1] - c[1], s[0] + lc * d[0] - c[0]);
        if (!isAngleInArcSpan(angle, C.startAngle, C.sweepAngle)) continue;
        out.push({ tA: lc, tB: angleToParameter(angle, C.startAngle, C.sweepAngle), tangent });
    }
    return out;
}

/**
 * A circular arc in a plane: its angles are measured from a direction at
 * angle `frame` to the plane's `+x` (0 for an arc of the `(u, v)` square;
 * the developed `+∂S/∂u` for a developed circle).
 * @internal
 */
export interface PlanarArc {
    center: readonly [number, number];
    radius: number;
    startAngle: number;
    sweepAngle: number;
    frame: number;
}

/**
 * Two arcs in one plane, in closed form: the circle-circle crossings in
 * both spans (a tangential contact when the circles touch within `tol`),
 * and the shared stretches when they lie on one circle. Parameters are
 * each arc's own `t`.
 * @internal
 */
export function intersectPlanarArcs(
    A: PlanarArc, B: PlanarArc, tol: number,
): { crossings: Array<{ tA: number; tB: number; tangent: boolean }>; overlaps: Array<{ a: [number, number]; b: [number, number] }> } {
    // Both arcs' angles in the plane's own frame.
    const a1: AngularArc = { start: A.startAngle + A.frame, sweep: A.sweepAngle };
    const a2: AngularArc = { start: B.startAngle + B.frame, sweep: B.sweepAngle };
    const c1 = A.center;
    const c2 = B.center;
    const r1 = A.radius;
    const r2 = B.radius;
    const dx = c2[0] - c1[0];
    const dy = c2[1] - c1[1];
    const dist = hypot2(dx, dy);
    const out = { crossings: [] as UVCrossing[], overlaps: [] as Array<{ a: [number, number]; b: [number, number] }> };
    if (dist <= tol && Math.abs(r1 - r2) <= tol) {
        const minParam = tol / Math.max(r1 * Math.abs(A.sweepAngle), TINY);
        const { pieces, contacts } = circularOverlap(a1, a2, minParam);
        out.overlaps.push(...pieces);
        out.crossings.push(...contacts.map((c) => ({ ...c, tangent: true })));
        return out;
    }
    if (dist > r1 + r2 + tol || dist < Math.abs(r1 - r2) - tol || !(dist > 0)) return out;
    const a = (r1 * r1 - r2 * r2 + dist * dist) / (2 * dist);
    const h2 = r1 * r1 - a * a;
    const tangent = Math.abs(dist - (r1 + r2)) <= tol || Math.abs(dist - Math.abs(r1 - r2)) <= tol;
    const h = tangent ? 0 : Math.sqrt(Math.max(0, h2));
    const ex = dx / dist;
    const ey = dy / dist;
    const mx = c1[0] + a * ex;
    const my = c1[1] + a * ey;
    const pts: Array<[number, number]> = h === 0 ? [[mx, my]] : [[mx - h * ey, my + h * ex], [mx + h * ey, my - h * ex]];
    for (const p of pts) {
        const ang1 = Math.atan2(p[1] - c1[1], p[0] - c1[0]);
        const ang2 = Math.atan2(p[1] - c2[1], p[0] - c2[0]);
        if (!isAngleInArcSpan(ang1, a1.start, a1.sweep) || !isAngleInArcSpan(ang2, a2.start, a2.sweep)) continue;
        out.crossings.push({
            tA: angleToParameter(ang1, a1.start, a1.sweep),
            tB: angleToParameter(ang2, a2.start, a2.sweep),
            tangent,
        });
    }
    return out;
}

function uvArcArc(
    A: UVArc, B: UVArc, shift: number, tolUV: number,
): { crossings: UVCrossing[]; overlaps: Array<{ a: [number, number]; b: [number, number] }> } {
    return intersectPlanarArcs(
        { ...A, frame: 0 },
        { ...B, center: [B.center[0] + shift, B.center[1]], frame: 0 },
        tolUV,
    );
}

/**
 * Two `uv-line` / `uv-arc` trims on one host, in closed form in the
 * host's `(u, v)`. On a closed band trim B is also tried one period
 * either way, since either may carry continuous `u` across the seam.
 * The `(u, v)` tolerance is `tol` over the host's largest local stretch
 * (`|S_u|`, `|S_v|` at the middle of trim A), so it is never looser in
 * 3D than `tol`.
 */
function trimsOnOneHost(a: SurfaceTrim, b: SurfaceTrim, host: Face, tol: number): CurveIntersectionResult {
    const A = a.uvCurve as UVLine | UVArc;
    const B = b.uvCurve as UVLine | UVArc;
    const closed = isClosedBand(host);
    const S = (uv: [number, number]) => hostSurfacePoint(host, closed, uv[0], uv[1]);
    const [um, vm] = uvAt(A, 0.5);
    const h = CENTRAL_DIFF_STEP;
    const su = S([um + h, vm]).sub(S([um - h, vm])).length() / (2 * h);
    const sv = S([um, vm + h]).sub(S([um, vm - h])).length() / (2 * h);
    const tolUV = tol / Math.max(su, sv, TINY);

    const crossings: CurveCrossing[] = [];
    const overlaps: CurveOverlap[] = [];
    const push = (c: UVCrossing) => {
        const point = S(uvAt(A, c.tA));
        crossings.push({ point, tA: c.tA, tB: c.tB, tangent: c.tangent, gap: point.distanceTo(S(uvAt(B, c.tB))) });
    };
    for (const shift of closed ? [-1, 0, 1] : [0]) {
        if (A.type === 'uv-line' && B.type === 'uv-line') {
            const r = uvLineLine(A, B, shift, tolUV);
            r.crossings.forEach(push);
            for (const o of r.overlaps) overlaps.push({ a: o.a, b: o.b, points: [S(uvAt(A, o.a[0])), S(uvAt(A, o.a[1]))] });
        } else if (A.type === 'uv-line' && B.type === 'uv-arc') {
            uvLineArc(A, B, shift, tolUV).forEach(push);
        } else if (A.type === 'uv-arc' && B.type === 'uv-line') {
            uvLineArc(B, A, -shift, tolUV).forEach((c) => push({ tA: c.tB, tB: c.tA, tangent: c.tangent }));
        } else if (A.type === 'uv-arc' && B.type === 'uv-arc') {
            const r = uvArcArc(A, B, shift, tolUV);
            r.crossings.forEach(push);
            for (const o of r.overlaps) overlaps.push({ a: o.a, b: o.b, points: [S(uvAt(A, o.a[0])), S(uvAt(A, o.a[1]))] });
        }
    }
    return { kind: 'ok', method: 'host-uv', crossings: dedupeCrossings(crossings, tol), overlaps: overlaps.sort((p, q) => p.a[0] - q.a[0]) };
}

// ─── The generic path: subdivision, then Newton ──────────────────

function boxesMeet(p: Box, q: Box, tol: number): boolean {
    return p.min.x <= q.max.x + tol && q.min.x <= p.max.x + tol
        && p.min.y <= q.max.y + tol && q.min.y <= p.max.y + tol
        && p.min.z <= q.max.z + tol && q.min.z <= p.max.z + tol;
}

function unionBox(pieces: readonly Box[]): Box {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of pieces) {
        min.min(p.min);
        max.max(p.max);
    }
    return { min, max };
}

/** Closest points of two segments, as parameters clamped to `[0, 1]`. */
function segmentClosest(p0: Vector3, p1: Vector3, q0: Vector3, q1: Vector3): [number, number] {
    const d1 = new Vector3().subVectors(p1, p0);
    const d2 = new Vector3().subVectors(q1, q0);
    const r = new Vector3().subVectors(p0, q0);
    const a = d1.dot(d1);
    const e = d2.dot(d2);
    const f = d2.dot(r);
    if (!(a > 0) && !(e > 0)) return [0, 0];
    if (!(a > 0)) return [0, clamp01(f / e)];
    const c = d1.dot(r);
    if (!(e > 0)) return [clamp01(-c / a), 0];
    const b = d1.dot(d2);
    const den = a * e - b * b;
    let s = den > 0 ? clamp01((b * f - c * e) / den) : 0;
    let t = (b * s + f) / e;
    if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
    } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
    }
    return [s, t];
}

/**
 * Gauss–Newton on `F(s, t) = A(s) − B(t)` with a Levenberg damping that
 * only engages when the 2×2 system is singular (a tangency) or a step
 * would not reduce `|F|`. Steps are clamped to the unit square.
 */
function refinePair(A: Evaluable, B: Evaluable, s0: number, t0: number): { s: number; t: number; gap: number } {
    let s = s0;
    let t = t0;
    let F = A.at(s).sub(B.at(t));
    let f = F.lengthSq();
    let mu = 0;
    for (let it = 0; it < NEWTON_ITERS && f > 0; it++) {
        const da = derivative(A, s);
        const db = derivative(B, t);
        const m11 = da.dot(da);
        const m12 = -da.dot(db);
        const m22 = db.dot(db);
        const g1 = da.dot(F);
        const g2 = -db.dot(F);
        const scale = m11 + m22;
        if (!(scale > 0)) break;
        if (mu === 0) mu = ROUNDING_ZERO * scale;
        let accepted = false;
        let ns = s;
        let nt = t;
        for (let tries = 0; tries < 40; tries++) {
            const det = (m11 + mu) * (m22 + mu) - m12 * m12;
            const ds = (-(m22 + mu) * g1 + m12 * g2) / det;
            const dt = (m12 * g1 - (m11 + mu) * g2) / det;
            ns = clamp01(s + ds);
            nt = clamp01(t + dt);
            const nF = A.at(ns).sub(B.at(nt));
            const nf = nF.lengthSq();
            if (nf < f) {
                F = nF;
                f = nf;
                accepted = true;
                mu = Math.max(mu / 16, ROUNDING_ZERO * scale);
                break;
            }
            mu *= 16;
        }
        if (!accepted) break;
        const moved = Math.abs(ns - s) + Math.abs(nt - t);
        s = ns;
        t = nt;
        if (moved < PARAM_STEP_STALL) break;
    }
    return { s, t, gap: Math.sqrt(f) };
}

/** One resolution: every Newton root seeded by the leaves of a subdivision at flatness `eps`. */
function solveAtResolution(
    A: Evaluable,
    B: Evaluable,
    eps: number,
    tol: number,
    overlaps: readonly CurveOverlap[],
    extraSeeds: ReadonlyArray<{ s: number; t: number }>,
    maxPairs = MAX_PAIRS,
): CurveCrossing[] | null | 'misses' {
    const stack: Array<[Piece, Piece]> = [];
    for (const p of A.pieces()) for (const q of B.pieces()) stack.push([p, q]);
    const seeds: Array<[number, number]> = extraSeeds.map((c) => [c.s, c.t]);
    const slack = PARAM_RESOLUTION;
    const insideOverlap = (p: Piece, q: Piece) => overlaps.some((o) => {
        const bLo = Math.min(o.b[0], o.b[1]);
        const bHi = Math.max(o.b[0], o.b[1]);
        return p.t0 >= o.a[0] - slack && p.t1 <= o.a[1] + slack && q.t0 >= bLo - slack && q.t1 <= bHi + slack;
    });
    let examined = 0;
    while (stack.length > 0) {
        if (++examined > maxPairs) return null;
        if ((A.misses?.() ?? 0) > MAX_MISSES || (B.misses?.() ?? 0) > MAX_MISSES) return 'misses';
        const [p, q] = stack.pop() as [Piece, Piece];
        if (!boxesMeet(p, q, tol)) continue;
        if (overlaps.length > 0 && insideOverlap(p, q)) continue;
        const pDone = p.flat <= eps || p.t1 - p.t0 < MIN_PIECE_DT;
        const qDone = q.flat <= eps || q.t1 - q.t0 < MIN_PIECE_DT;
        if (pDone && qDone) {
            const [a, b] = segmentClosest(p.p0, p.p1, q.p0, q.p1);
            seeds.push([p.t0 + a * (p.t1 - p.t0), q.t0 + b * (q.t1 - q.t0)]);
            continue;
        }
        if (!pDone && (qDone || p.flat >= q.flat)) {
            const [p1, p2] = p.split();
            stack.push([p1, q], [p2, q]);
        } else {
            const [q1, q2] = q.split();
            stack.push([p, q1], [p, q2]);
        }
    }
    const roots: CurveCrossing[] = [];
    for (const [s0, t0] of seeds) {
        const r = refinePair(A, B, s0, t0);
        if (!(r.gap <= tol)) continue;
        const point = A.at(r.s);
        // A root inside, or at an end of, a shared stretch belongs to the overlap.
        const inOverlap = overlaps.some((o) =>
            (r.s >= o.a[0] - slack && r.s <= o.a[1] + slack)
            || point.distanceTo(o.points[0]) <= tol || point.distanceTo(o.points[1]) <= tol);
        if (inOverlap) continue;
        roots.push({
            point, tA: r.s, tB: r.t,
            tangent: sineBetween(derivative(A, r.s), derivative(B, r.t)) < TANGENT_SIN,
            gap: r.gap,
        });
    }
    return mergeContactRuns(A, B, dedupeCrossings(roots, tol), tol);
}

/**
 * A run of roots read as one touch spans at most this many tolerances:
 * where two curves touch, they stay within the tolerance over a stretch
 * of a few tolerances (the square root of twice the tolerance times the
 * curvature radius, at this kernel's tolerances and sizes); a longer run
 * is a shared stretch or crossings of their own.
 */
const CONTACT_RUN_TOLS = 8;

/**
 * Three or more roots in a row, each joined to the next by a stretch
 * where the curves stay within `tol`, and spanning at most
 * {@link CONTACT_RUN_TOLS} tolerances, as one tangent contact at the
 * middle one. Where two curves touch, seeds along the few tolerances
 * where they stay within `tol` refine to roots of their own, more than
 * `tol` apart, and how many there are depends on the resolution and on
 * rounding: the count never settled where the touch is exact (a plane
 * cutting a cylinder along a curve tangent to one of the plane face's
 * edges) and did where a rigid move had rounded it apart. Two roots are
 * joined when the curves meet within `tol` halfway between them, in both
 * parameters. Two roots alone stay two: a pair of near-tangent crossings
 * reads the same way.
 */
function mergeContactRuns(A: Evaluable, B: Evaluable, roots: CurveCrossing[], tol: number): CurveCrossing[] {
    const joined = (p: CurveCrossing, q: CurveCrossing): boolean =>
        A.at((p.tA + q.tA) / 2).distanceTo(B.at((p.tB + q.tB) / 2)) <= tol;
    const out: CurveCrossing[] = [];
    for (let i = 0; i < roots.length;) {
        let j = i;
        while (j + 1 < roots.length && joined(roots[j], roots[j + 1])) j++;
        if (j - i >= 2 && roots[j].point.distanceTo(roots[i].point) <= CONTACT_RUN_TOLS * tol) out.push({ ...roots[(i + j) >> 1], tangent: true });
        else for (let k = i; k <= j; k++) out.push(roots[k]);
        i = j + 1;
    }
    return out;
}

/** Two resolutions agree: the same number of crossings, pairwise within `tol`, with the same flags. */
function sameCrossings(p: readonly CurveCrossing[], q: readonly CurveCrossing[], tol: number): boolean {
    if (p.length !== q.length) return false;
    return p.every((c) => q.some((d) => d.point.distanceTo(c.point) <= tol && d.tangent === c.tangent));
}

/** The pair budget of a first solve beside a contact where the curves lie together. */
const BESIDE_PAIRS = MAX_PAIRS / 20;

function solveGeneric(A: Evaluable, B: Evaluable, tol: number): CurveIntersectionResult {
    const none: CurveIntersectionResult = { kind: 'ok', method: 'subdivision', crossings: [], overlaps: [] };
    const coarseA = A.coarse?.() ?? null;
    const coarseB = B.coarse?.() ?? null;
    if (coarseA || coarseB) {
        const boxA = coarseA ?? unionBox(A.pieces());
        const boxB = coarseB ?? unionBox(B.pieces());
        if (!boxesMeet(boxA, boxB, tol)) return none;
    }
    const piecesA = A.pieces();
    const piecesB = B.pieces();
    const boxA = unionBox(piecesA);
    const boxB = unionBox(piecesB);
    if (!boxesMeet(boxA, boxB, tol)) return none;
    const all = unionBox([boxA, boxB]);
    const extent = all.max.clone().sub(all.min).length();
    const settle = (overlaps: CurveOverlap[], contacts: ReadonlyArray<{ s: number; t: number }>, maxPairs = MAX_PAIRS): CurveIntersectionResult | null => {
        let eps = Math.max(FIRST_FLATNESS_REL * extent, tol);
        let previous: CurveCrossing[] | null = null;
        for (let level = 0; level < MAX_LEVELS; level++) {
            const roots = solveAtResolution(A, B, eps, tol, overlaps, contacts, maxPairs);
            // A curve read off its chords that often has no crossings to settle at a finer resolution.
            if (roots === 'misses') return unsupported('unresolved-topology');
            if (!roots) break;
            if (previous && sameCrossings(previous, roots, tol)) {
                return { kind: 'ok', method: 'subdivision', crossings: roots, overlaps };
            }
            previous = roots;
            eps *= LEVEL_RATIO;
        }
        return null;
    };
    const first = findOverlaps(A, B, tol);
    // Together beside their one contact, the curves may share a stretch from
    // a corner to where they part: a smaller budget first, then the parting.
    const beside = first.overlaps.length === 0 && first.contacts.length === 1 && togetherBeside(A, B, first.contacts[0].s, tol);
    const found = settle(first.overlaps, first.contacts, beside ? BESIDE_PAIRS : MAX_PAIRS);
    if (found) return found;
    // Crossings that never settle may be a shared stretch read as many
    // tangent crossings: once more, with the stretch found where it parts.
    const parted = findOverlaps(A, B, tol, true);
    if (parted.overlaps.length > first.overlaps.length) {
        const again = settle(parted.overlaps, parted.contacts);
        if (again) return again;
    }
    // No stretch found: the full budget the smaller one held back.
    if (beside) return settle(first.overlaps, first.contacts) ?? unsupported('unresolved-topology');
    return unsupported('unresolved-topology');
}

/** The trim kinds solved in closed form on a shared host. */
function isUvTrim(c: EdgeCurve): c is SurfaceTrim & { uvCurve: UVLine | UVArc } {
    return c.type === 'surface-trim' && !isIntrinsicCircleUV(c.uvCurve) && !c.offset;
}

/** Two trims on one host, solved on the host itself; `null` when the pair is not a closed-form one. */
function sameHostSolve(a: SurfaceTrim, b: SurfaceTrim, ctx: Ctx, tol: number): CurveIntersectionResult | null {
    if (isUvTrim(a) && isUvTrim(b)) {
        const host = resolveHost(a, ctx);
        if (!host) return unsupported('host-unresolved');
        return trimsOnOneHost(a, b, host, tol);
    }
    if (isDevelopedArcTrim(a) && isDevelopedArcTrim(b) && (a.offset ?? 0) === (b.offset ?? 0)) {
        const impl = developedArcImplOrNull();
        if (!impl) return unsupported('evaluator-not-loaded');
        const host = resolveHost(a, ctx);
        if (!host) return unsupported('host-unresolved');
        const r = impl.crossDevelopedArcs(a as DevelopedArcTrim, b as DevelopedArcTrim, host, tol);
        if (!r) return null; // no development: the generic path
        const at = (trim: DevelopedArcTrim, t: number) => impl.developedArcPoints(trim, host, [t])[0];
        return {
            kind: 'ok',
            method: 'development',
            crossings: dedupeCrossings(r.crossings.map((c) => {
                const point = at(a, c.tA);
                return { point, tA: c.tA, tB: c.tB, tangent: c.tangent, gap: point.distanceTo(at(b, c.tB)) };
            }), tol),
            overlaps: r.overlaps
                .map((o): CurveOverlap => ({ a: o.a, b: o.b, points: [at(a, o.a[0]), at(a, o.a[1])] }))
                .sort((p, q) => p.a[0] - q.a[0]),
        };
    }
    // ADR-108 D7 — two geodesic trims on one host: Newton on the log map.
    if (isGeodesicCircleTrim(a) && isGeodesicCircleTrim(b) && !a.offset && !b.offset) {
        const impl = developedArcImplOrNull();
        if (!impl) return unsupported('evaluator-not-loaded');
        const host = resolveHost(a, ctx);
        if (!host) return unsupported('host-unresolved');
        const r = impl.geodesic.cross(a, b, host, tol);
        if (!r) return null;
        const at = (trim: GeodesicCircleTrim, t: number) => impl.developedArcPoints(trim, host, [t])[0];
        return {
            kind: 'ok',
            method: 'geodesic',
            crossings: dedupeCrossings(r.map((c) => ({
                point: c.point, tA: c.tA, tB: c.tB, tangent: false, gap: c.point.distanceTo(at(b, c.tB)),
            })), tol),
            overlaps: [],
        };
    }
    return null;
}

/**
 * ADR-026 4c-X — a developed arc (`arcRef`) and any other curve that lies
 * on its wall, solved in the wall's development (`method: 'development'`):
 * the arc is the circle `|P − C| = r` there, the other curve is read by
 * the wall's inverse polished onto `S(u, v)`, and each crossing is solved
 * to rounding along it. `null` when the pair is not this solve's (not a
 * developed arc at offset 0, two developed arcs on one host, no
 * development, the other curve off the wall).
 */
function developedArcWithCurve(arcRef: CurveRef, other: CurveRef, ctx: Ctx, tol: number): CurveIntersectionResult | null {
    const a = arcRef.curve;
    if (!isIntrinsicCircleTrim(a) || (a.offset ?? 0) !== 0) return null;
    const b = other.curve;
    if (b.type === 'surface-trim' && isIntrinsicCircleUV(b.uvCurve) && b.hostFaceId === a.hostFaceId) return null;
    const impl = developedArcImplOrNull();
    if (!impl) return null;
    const host = resolveHost(a, ctx);
    if (!host) return null;
    const B = evaluableOf(other, ctx);
    if (typeof B === 'string') return null;
    // ADR-026 4c-X on a wall that does not unroll: a geodesic circle is
    // its ring, crossed with the other curve in the wall's `(u, v)`.
    const geodesic = isGeodesicCircleTrim(a);
    const r = geodesic
        ? impl.geodesic.crossWithCurve(a, host, (s) => B.at(s), tol)
        : impl.crossDevelopedArcWithCurve(a as DevelopedArcTrim, host, (s) => B.at(s), tol);
    if (!r) return null;
    const at = (t: number) => impl.developedArcPoints(a, host, [t])[0];
    return {
        kind: 'ok',
        method: geodesic ? 'geodesic' : 'development',
        crossings: dedupeCrossings(r.map((c) => {
            const point = at(c.tA);
            return { point, tA: c.tA, tB: c.tB, tangent: c.tangent, gap: point.distanceTo(B.at(c.tB)) };
        }), tol),
        overlaps: [],
    };
}

/** {@link developedArcWithCurve}'s answer read with the curves swapped (the points put on `a`). */
function swapIfSome(r: CurveIntersectionResult | null, a: CurveRef, ctx: Ctx): CurveIntersectionResult | null {
    if (!r) return null;
    const A = evaluableOf(a, ctx);
    if (typeof A === 'string') return null;
    return swapResult(r, (t) => A.at(t));
}

// ─── The solver ──────────────────────────────────────────────────

/** An extent for the default tolerance: the AABB diagonal of the points that define both curves. */
function definingExtent(refs: readonly CurveRef[]): number {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const add = (p: Vector3) => {
        min.min(p);
        max.max(p);
    };
    for (const r of refs) {
        const c = r.curve;
        add(r.start);
        add(r.end);
        if (c.type === 'arc') {
            add(c.center.clone().addScalar(c.radius));
            add(c.center.clone().subScalar(c.radius));
        } else if (c.type === 'ellipse') {
            const a = ellipseMajorRadius(c);
            add(c.center.clone().addScalar(a));
            add(c.center.clone().subScalar(a));
        } else if ('controls' in c) c.controls.forEach(add);
    }
    return max.sub(min).length();
}

/** The caller's host resolver, else the trims' resolved-host caches. */
function hostResolver(refs: readonly CurveRef[], opts: Pick<CurveIntersectionOptions, 'hostOf'>): (id: string) => Face | null {
    return opts.hostOf ?? ((id) => {
        for (const r of refs) {
            if (r.curve.type === 'surface-trim' && r.curve.hostFaceId === id) return surfaceTrimHostCache(r.curve) ?? null;
        }
        return null;
    });
}


/**
 * The registered solver.
 * @internal
 */
export const CURVE_INTERSECTION_SOLVER: CurveIntersectionSolver = {
    solve(a, b, opts) {
        const tol = opts.tol ?? Math.max(activeWeldTolerance(), relativeCoincidenceTolerance(definingExtent([a, b])));
        const hostOf = hostResolver([a, b], opts);
        const ca = a.curve;
        const cb = b.curve;
        // Closed forms.
        if (ca.type === 'line' && cb.type === 'line') return lineLine(a, b, tol);
        if (ca.type === 'line' && cb.type === 'arc') return lineArc(a, cb, tol);
        if (ca.type === 'arc' && cb.type === 'line') return swapResult(lineArc(b, ca, tol), (t) => pointOnArc(ca, t));
        if (ca.type === 'arc' && cb.type === 'arc') return arcArc(ca, cb, tol);
        if (ca.type === 'line' && cb.type === 'ellipse') return lineEllipse(a, cb, tol);
        if (ca.type === 'ellipse' && cb.type === 'line') return swapResult(lineEllipse(b, ca, tol), (t) => pointOnEllipse(ca, t));
        if ((ca.type === 'ellipse' && (cb.type === 'arc' || cb.type === 'ellipse')) || (ca.type === 'arc' && cb.type === 'ellipse')) {
            const conics = conicConic(ca.type === 'arc' ? ellipseFromArc(ca) : ca, cb.type === 'arc' ? ellipseFromArc(cb) : cb, tol);
            if (conics) return conics;
        }

        const ctx: Ctx = { hostOf };
        try {
            // Trims on one host: in its (u, v), or its development.
            if (ca.type === 'surface-trim' && cb.type === 'surface-trim' && ca.hostFaceId === cb.hostFaceId) {
                const sameHost = sameHostSolve(ca, cb, ctx, tol);
                if (sameHost) return sameHost;
            }
            // ADR-026 4c-X — a developed arc and a curve lying on its
            // wall: in the development, where the arc is a circle.
            const onWall = developedArcWithCurve(a, b, ctx, tol)
                ?? swapIfSome(developedArcWithCurve(b, a, ctx, tol), a, ctx);
            if (onWall) return onWall;
            const A = evaluableOf(a, ctx);
            if (typeof A === 'string') return unsupported(A);
            const B = evaluableOf(b, ctx);
            if (typeof B === 'string') return unsupported(B);
            return solveGeneric(A, B, tol);
        } catch (err) {
            if (err instanceof SurfaceTrimUnresolved) {
                return unsupported(err.reason === 'evaluator-not-loaded' ? 'evaluator-not-loaded' : 'host-unresolved');
            }
            throw err;
        }
    },
    project(ref, p, opts) {
        try {
            const E = evaluableOf(ref, { hostOf: hostResolver([ref], opts) });
            if (typeof E === 'string') return null;
            const r = projectOnto(E, p);
            return { t: r.t, point: E.at(r.t), distance: r.dist };
        } catch (err) {
            if (err instanceof SurfaceTrimUnresolved) return null;
            throw err;
        }
    },
};
registerCurveIntersectionSolver(CURVE_INTERSECTION_SOLVER);
