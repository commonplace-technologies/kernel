/**
 * Each edge of an exact flat pattern piece as the curve it is on the page,
 * not only its chords: a writer draws the curve, and a fabricator knows
 * how far it is from the edge.
 *
 * - **Exact.** A line or a circular arc is read off the edge's run, whose
 *   points are the curve's own (moved rigidly, or developed exactly): a
 *   straight run is a line, a run on one circle is an arc (a cone's rim
 *   about its tip, a circle drawn on a developable face, a hole in a flat
 *   face). On a flat face an ellipse, a Bézier or a rational Bézier is
 *   carried over: its definition moved by the rigid map that took the
 *   face onto the page.
 * - **Fitted.** Any other run (an oblique cut across a cylinder develops
 *   to a sine curve; a tangent developable's free edges have no closed
 *   form) is fitted by a cubic Bézier spline (Schneider's algorithm, with
 *   Newton–Raphson reparameterization) to a dense run of the edge, held
 *   to {@link PAGE_CURVE_FIT_REL} of the part's size; its error is
 *   measured on that run.
 *
 * Coordinates are the pattern's: model units on the page, `y` up.
 * @internal
 */
import { Vector3, type Vector2 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { hypot2 } from '../math/hypot';
import { PAGE_CURVE_DENSE_REL, PAGE_CURVE_FIT_REL, PAGE_CURVE_RECOGNIZE_REL } from '../math/tolerances/other';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { partDeviation, partSize, withChordRel } from './PatternBudget';
import type { FlatPiece } from './FlatPattern';
import type { Point2 } from './Unfolding';
import { toDegrees, withEarlierValues } from '../deprecatedNames';

/**
 * The old name of {@link Point2} here.
 * @internal
 */
export type PagePoint = Point2;

/**
 * One Bézier segment on the page, of any degree; rational when it has
 * weights (one per control point).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PageBezier {
    /** The control points, in order; the degree is one less than their count. */
    readonly controls: readonly Point2[];
    /** One weight per control point, when the segment is rational. */
    readonly weights?: readonly number[];
}

/**
 * An edge's curve on the page. Angles are degrees, counterclockwise with
 * `y` up; a `sweepDegrees` of ±360 is a whole circle or ellipse.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PageCurve =
    | {
        /** A straight segment. */
        readonly kind: 'line';
        /** Where the segment starts. */
        readonly from: Point2;
        /** Where the segment ends. */
        readonly to: Point2;
    }
    | {
        /** A circular arc. */
        readonly kind: 'arc';
        /** The circle's center. */
        readonly center: Point2;
        /** The circle's radius. */
        readonly radius: number;
        /** The angle the arc starts at, in degrees. */
        readonly startDegrees: number;
        /** The angle the arc turns through, signed, in degrees. */
        readonly sweepDegrees: number;
        /**
         * The earlier name of `startDegrees`, in radians, kept until 0.2.0.
         * @deprecated Use `startDegrees`.
         */
        readonly startAngle: number;
        /**
         * The earlier name of `sweepDegrees`, in radians, kept until 0.2.0.
         * @deprecated Use `sweepDegrees`.
         */
        readonly sweepAngle: number;
    }
    /** `center + cos θ · axisU + sin θ · axisV` for `θ` from `startDegrees` through `sweepDegrees` (conjugate semi-diameters). */
    | {
        /** An elliptic arc. */
        readonly kind: 'ellipse';
        /** The ellipse's center. */
        readonly center: Point2;
        /** The conjugate semi-diameter at `θ = 0`. */
        readonly axisU: Point2;
        /** The conjugate semi-diameter at `θ = 90°`. */
        readonly axisV: Point2;
        /** The angle the arc starts at, in degrees. */
        readonly startDegrees: number;
        /** The angle the arc turns through, signed, in degrees. */
        readonly sweepDegrees: number;
        /**
         * The earlier name of `startDegrees`, in radians, kept until 0.2.0.
         * @deprecated Use `startDegrees`.
         */
        readonly startAngle: number;
        /**
         * The earlier name of `sweepDegrees`, in radians, kept until 0.2.0.
         * @deprecated Use `sweepDegrees`.
         */
        readonly sweepAngle: number;
    }
    /** Joined end to end. */
    | {
        /** A Bézier spline. */
        readonly kind: 'bezier';
        /** The spline's segments, joined end to end. */
        readonly segments: readonly PageBezier[];
    };

type PageArc = Extract<PageCurve, { kind: 'arc' }>;
type PageEllipse = Extract<PageCurve, { kind: 'ellipse' }>;

/**
 * A page arc from its start and sweep in radians.
 * @internal
 */
export function pageArc(center: Point2, radius: number, start: number, sweep: number): PageArc {
    return withEarlierValues(
        { kind: 'arc' as const, center, radius, startDegrees: toDegrees(start), sweepDegrees: toDegrees(sweep) },
        { startAngle: start, sweepAngle: sweep },
    );
}

/**
 * A page elliptic arc from its start and sweep in radians.
 * @internal
 */
export function pageEllipse(center: Point2, axisU: Point2, axisV: Point2, start: number, sweep: number): PageEllipse {
    return withEarlierValues(
        { kind: 'ellipse' as const, center, axisU, axisV, startDegrees: toDegrees(start), sweepDegrees: toDegrees(sweep) },
        { startAngle: start, sweepAngle: sweep },
    );
}

/**
 * The start and sweep of a page arc or ellipse, in radians.
 * @internal
 */
export function pageRadians(c: PageArc | PageEllipse): { readonly start: number; readonly sweep: number } {
    return { start: c.startDegrees / 180 * Math.PI, sweep: c.sweepDegrees / 180 * Math.PI };
}

/**
 * An edge's curve, and how far it may be from the edge.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PageCurveReading {
    /** The curve on the page. */
    readonly shape: PageCurve;
    /** `true` when `shape` is the edge's own curve (a line, arc, ellipse or Bézier); `false` when fitted. */
    readonly exact: boolean;
    /**
     * Largest distance between `shape` and the edge on the page, model
     * units: the residual of reading it (rounding) when exact, the fit's
     * error measured on a dense run of the edge when fitted.
     */
    readonly error: number;
}

const sub = (a: Point2, b: Point2): [number, number] => [a[0] - b[0], a[1] - b[1]];
const dist = (a: Point2, b: Point2) => hypot2(a[0] - b[0], a[1] - b[1]);
const cross = (a: Point2, b: Point2, c: Point2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function runSize(run: readonly Point2[]): number {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of run) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return hypot2(maxX - minX, maxY - minY);
}

/**
 * The run as a line, when every point is within `tol` of its chord.
 * @internal
 */
export function lineOfRun(run: readonly Point2[], tol: number): PageCurveReading | null {
    const a = run[0], b = run[run.length - 1];
    const len = dist(a, b);
    if (!(len > tol)) return null;
    let err = 0;
    for (const p of run) err = Math.max(err, Math.abs(cross(a, b, p)) / len);
    return err <= tol ? { shape: { kind: 'line', from: a, to: b }, exact: true, error: err } : null;
}

function circumcircle(a: Point2, b: Point2, c: Point2): { center: Point2; radius: number } | null {
    const d = 2 * cross(a, b, c);
    if (d === 0) return null;
    const a2 = a[0] * a[0] + a[1] * a[1], b2 = b[0] * b[0] + b[1] * b[1], c2 = c[0] * c[0] + c[1] * c[1];
    const center: Point2 = [
        (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d,
        (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d,
    ];
    return { center, radius: dist(center, a) };
}

/** Fewest points a run needs to be read as an arc: three always lie on a circle. */
const ARC_MIN_POINTS = 5;

/**
 * The run as a circular arc (or a whole circle, when it closes), when
 * every point is within `tol` of one circle.
 * @internal
 */
export function arcOfRun(run: readonly Point2[], tol: number): PageCurveReading | null {
    const n = run.length;
    if (n < ARC_MIN_POINTS) return null;
    const closed = dist(run[0], run[n - 1]) <= tol;
    const c = closed
        ? circumcircle(run[0], run[Math.floor(n / 3)], run[Math.floor((2 * n) / 3)])
        : circumcircle(run[0], run[Math.floor((n - 1) / 2)], run[n - 1]);
    if (!c) return null;
    let err = 0;
    for (const p of run) err = Math.max(err, Math.abs(dist(p, c.center) - c.radius));
    if (err > tol) return null;
    const angle = (p: Point2) => Math.atan2(p[1] - c.center[1], p[0] - c.center[0]);
    const startAngle = angle(run[0]);
    let sweep = 0;
    for (let i = 1; i < n; i++) {
        let d = angle(run[i]) - angle(run[i - 1]);
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        sweep += d;
    }
    if (closed) sweep = Math.sign(sweep) * 2 * Math.PI;
    return { shape: pageArc(c.center, c.radius, startAngle, sweep), exact: true, error: err };
}

// ---------------------------------------------------------------------------
// Rigid maps onto the page
// ---------------------------------------------------------------------------

/** A rigid motion of the plane (a rotation, maybe after a reflection, then a shift). */
interface Rigid2 {
    cos: number;
    sin: number;
    reflect: boolean;
    from: Point2;
    to: Point2;
}

function applyVec(m: Rigid2, v: Point2): Point2 {
    const x = v[0], y = m.reflect ? -v[1] : v[1];
    return [m.cos * x - m.sin * y, m.sin * x + m.cos * y];
}

function applyPt(m: Rigid2, p: Point2): Point2 {
    const v = applyVec(m, sub(p, m.from));
    return [v[0] + m.to[0], v[1] + m.to[1]];
}

/**
 * The rigid motion (a reflection allowed) taking `a[i]` nearest to `b[i]`
 * in least squares (Kabsch's algorithm, in the plane), and its largest
 * residual.
 */
function fitRigid(a: readonly Point2[], b: readonly Point2[]): { map: Rigid2; residual: number } {
    const [r, m] = fitRigidEach(a, b);
    return r.residual <= m.residual ? r : m;
}

/** {@link fitRigid} as a rotation and as a reflection, in that order. */
function fitRigidEach(a: readonly Point2[], b: readonly Point2[]): [{ map: Rigid2; residual: number }, { map: Rigid2; residual: number }] {
    const n = a.length;
    const ca: [number, number] = [0, 0], cb: [number, number] = [0, 0];
    for (let i = 0; i < n; i++) { ca[0] += a[i][0] / n; ca[1] += a[i][1] / n; cb[0] += b[i][0] / n; cb[1] += b[i][1] / n; }
    const out: { map: Rigid2; residual: number }[] = [];
    for (const reflect of [false, true]) {
        let num = 0, den = 0;
        for (let i = 0; i < n; i++) {
            const ax = a[i][0] - ca[0], ay = (a[i][1] - ca[1]) * (reflect ? -1 : 1);
            const bx = b[i][0] - cb[0], by = b[i][1] - cb[1];
            num += ax * by - ay * bx;
            den += ax * bx + ay * by;
        }
        const t = Math.atan2(num, den);
        const map: Rigid2 = { cos: Math.cos(t), sin: Math.sin(t), reflect, from: ca, to: cb };
        let residual = 0;
        for (let i = 0; i < n; i++) residual = Math.max(residual, dist(applyPt(map, a[i]), b[i]));
        out.push({ map, residual });
    }
    return [out[0], out[1]];
}

/**
 * The normal of a flat face, or of the plane its edge's samples lie in
 * (their vector area, Newell's method): either serves, the rigid map's
 * residual is checked after.
 */
function planeNormal(mesh: HalfEdgeMesh, face: Face, samples: readonly Vector3[]): Vector3 | null {
    const n = flatFaceNormal(mesh, face);
    if (n) return n;
    const s = new Vector3();
    const o = samples[0];
    for (let i = 1; i + 1 < samples.length; i++) {
        s.add(samples[i].clone().sub(o).cross(samples[i + 1].clone().sub(o)));
    }
    return s.lengthSq() > 0 ? s.normalize() : null;
}

/** Coordinates in a face's plane: an origin and two unit axes. */
interface PlaneFrame { origin: Vector3; u: Vector3; v: Vector3 }

function planeFrame(normal: Vector3, origin: Vector3): PlaneFrame {
    const n = normal.clone().normalize();
    const seed = Math.abs(n.x) < Math.abs(n.y) ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = seed.sub(n.clone().multiplyScalar(seed.dot(n))).normalize();
    const v = n.clone().cross(u);
    return { origin: origin.clone(), u, v };
}

const inPlane = (f: PlaneFrame, p: Vector3): Point2 => {
    const d = p.clone().sub(f.origin);
    return [d.dot(f.u), d.dot(f.v)];
};
const vecInPlane = (f: PlaneFrame, d: Vector3): Point2 => [d.dot(f.u), d.dot(f.v)];

// ---------------------------------------------------------------------------
// Curves carried over from a flat face
// ---------------------------------------------------------------------------

/**
 * A point of a Bézier (rational when it has weights), by de Casteljau's
 * algorithm on homogeneous points.
 * @internal
 */
export function bezierPoint(b: PageBezier, t: number): Point2 {
    const w = b.weights ?? b.controls.map(() => 1);
    const pts = b.controls.map((p, i) => [p[0] * w[i], p[1] * w[i], w[i]]);
    for (let r = pts.length - 1; r > 0; r--) {
        for (let i = 0; i < r; i++) for (let k = 0; k < 3; k++) pts[i][k] = (1 - t) * pts[i][k] + t * pts[i + 1][k];
    }
    return [pts[0][0] / pts[0][2], pts[0][1] / pts[0][2]];
}

function distToRun(p: Point2, run: readonly Point2[]): number {
    let d = Infinity;
    for (let i = 1; i < run.length; i++) {
        const a = run[i - 1], b = run[i];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        d = Math.min(d, hypot2(a[0] + t * dx - p[0], a[1] + t * dy - p[1]));
    }
    return d;
}

/**
 * A point of a page ellipse at `t ∈ [0, 1]` along its sweep.
 * @internal
 */
export function ellipsePoint(e: PageEllipse, t: number): Point2 {
    const { start, sweep } = pageRadians(e);
    const th = start + t * sweep;
    return [e.center[0] + Math.cos(th) * e.axisU[0] + Math.sin(th) * e.axisV[0], e.center[1] + Math.cos(th) * e.axisU[1] + Math.sin(th) * e.axisV[1]];
}

/** Probes along a carried curve, checked against the edge's dense run. */
const CARRY_PROBES = 16;

/**
 * The curve of `h` on a flat face, moved onto the page by the rigid map
 * from its samples to `path`: an ellipse or a Bézier keeps its own
 * definition. Null when the edge has no such curve, or the map or the
 * curve does not land on the run.
 */
function carriedCurve(
    mesh: HalfEdgeMesh,
    face: Face,
    h: HalfEdge,
    path: readonly Point2[],
    budget: number,
    tol: number,
): PageCurveReading | null {
    const c = h.curve;
    if (!c || (c.type !== 'ellipse' && c.type !== 'bezier-cubic' && c.type !== 'bezier-general'
        && c.type !== 'rational-bezier-cubic' && c.type !== 'rational-bezier-general')) return null;
    const samples = tessellateHalfEdge(h, budget, mesh);
    if (samples.length !== path.length) return null;
    const normal = planeNormal(mesh, face, samples);
    if (!normal) return null;
    const frame = planeFrame(normal, samples[0]);
    const { map, residual } = fitRigid(samples.map((p) => inPlane(frame, p)), path);
    if (residual > tol) return null;
    const P = (p: Vector3) => applyPt(map, inPlane(frame, p));
    const V = (d: Vector3) => applyVec(map, vecInPlane(frame, d));
    let shape: PageCurve;
    let at: (t: number) => Point2;
    if (c.type === 'ellipse') {
        const center = P(c.center), axisU = V(c.axisU), axisV = V(c.axisV);
        let e = pageEllipse(center, axisU, axisV, c.startAngle, c.sweepAngle);
        // The curve runs the other way along this half.
        if (dist(ellipsePoint(e, 0), path[0]) > tol) e = pageEllipse(center, axisU, axisV, c.startAngle + c.sweepAngle, -c.sweepAngle);
        const turned = e;
        at = (t) => ellipsePoint(turned, t);
        shape = e;
    } else {
        let controls = c.controls.map(P);
        let weights = 'weights' in c ? [...c.weights] : undefined;
        if (dist(controls[0], path[0]) > tol) { controls = controls.reverse(); weights = weights?.reverse(); }
        const seg: PageBezier = weights ? { controls, weights } : { controls };
        shape = { kind: 'bezier', segments: [seg] };
        at = (t) => bezierPoint(seg, t);
    }
    if (dist(at(0), path[0]) > tol || dist(at(1), path[path.length - 1]) > tol) return null;
    // Every probe on the run, within its chords' sag.
    for (let k = 1; k < CARRY_PROBES; k++) if (distToRun(at(k / CARRY_PROBES), path) > budget + tol) return null;
    return { shape, exact: true, error: residual };
}

// ---------------------------------------------------------------------------
// Fitted curves: Schneider's algorithm
// ---------------------------------------------------------------------------

/** Newton–Raphson reparameterization passes before a segment is split. */
const FIT_REPARAMETERIZE_PASSES = 64;
/** A pass that does not bring the error below this share of the last one has stalled. */
const FIT_STALL_RATIO = 0.99;
/** A segment this many times the tolerance off is reparameterized before it is split. */
const FIT_REPARAMETERIZE_FACTOR = 1000;

type V2 = [number, number];
const add2 = (a: Point2, b: Point2): V2 => [a[0] + b[0], a[1] + b[1]];
const scale2 = (a: Point2, k: number): V2 => [a[0] * k, a[1] * k];
const dot2 = (a: Point2, b: Point2) => a[0] * b[0] + a[1] * b[1];
const unit2 = (a: Point2): V2 => { const l = hypot2(a[0], a[1]); return l > 0 ? [a[0] / l, a[1] / l] : [0, 0]; };

function cubicAt(c: readonly Point2[], t: number): V2 {
    const s = 1 - t;
    const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
    return [b0 * c[0][0] + b1 * c[1][0] + b2 * c[2][0] + b3 * c[3][0], b0 * c[0][1] + b1 * c[1][1] + b2 * c[2][1] + b3 * c[3][1]];
}

function cubicDerivs(c: readonly Point2[], t: number): { d1: V2; d2: V2 } {
    const s = 1 - t;
    const q = [sub(c[1], c[0]), sub(c[2], c[1]), sub(c[3], c[2])].map((v) => scale2(v, 3));
    const d1 = add2(add2(scale2(q[0], s * s), scale2(q[1], 2 * s * t)), scale2(q[2], t * t));
    const r = [sub(q[1], q[0]), sub(q[2], q[1])].map((v) => scale2(v, 2));
    const d2 = add2(scale2(r[0], s), scale2(r[1], t));
    return { d1, d2 };
}

/** The least-squares cubic through `pts` at parameters `u`, with the end tangents given. */
function generateBezier(pts: readonly Point2[], u: readonly number[], t1: Point2, t2: Point2): Point2[] {
    const first = pts[0], last = pts[pts.length - 1];
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let i = 0; i < pts.length; i++) {
        const t = u[i], s = 1 - t;
        const a1 = scale2(t1, 3 * s * s * t), a2 = scale2(t2, 3 * s * t * t);
        c00 += dot2(a1, a1); c01 += dot2(a1, a2); c11 += dot2(a2, a2);
        const base = add2(scale2(first, s * s * s + 3 * s * s * t), scale2(last, 3 * s * t * t + t * t * t));
        const tmp = sub(pts[i], base);
        x0 += dot2(a1, tmp); x1 += dot2(a2, tmp);
    }
    const det = c00 * c11 - c01 * c01;
    let alpha1 = det !== 0 ? (x0 * c11 - x1 * c01) / det : 0;
    let alpha2 = det !== 0 ? (c00 * x1 - c01 * x0) / det : 0;
    const seg = dist(first, last);
    const eps = UNIT_ZERO * Math.max(seg, 1);
    if (!(alpha1 > eps) || !(alpha2 > eps)) { alpha1 = seg / 3; alpha2 = seg / 3; }
    return [first, add2(first, scale2(t1, alpha1)), add2(last, scale2(t2, alpha2)), last];
}

function chordParams(pts: readonly Point2[]): number[] {
    const u = [0];
    for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + dist(pts[i], pts[i - 1]));
    const total = u[u.length - 1];
    return u.map((x) => (total > 0 ? x / total : 0));
}

function maxError(pts: readonly Point2[], c: readonly Point2[], u: readonly number[]): { err: number; at: number } {
    let err = 0, at = Math.floor(pts.length / 2);
    for (let i = 1; i < pts.length - 1; i++) {
        const d = dist(cubicAt(c, u[i]), pts[i]);
        if (d > err) { err = d; at = i; }
    }
    return { err, at };
}

function reparameterize(pts: readonly Point2[], c: readonly Point2[], u: readonly number[]): number[] {
    return u.map((t, i) => {
        const p = cubicAt(c, t);
        const { d1, d2 } = cubicDerivs(c, t);
        const diff = sub(p, pts[i]);
        const den = dot2(d1, d1) + dot2(diff, d2);
        if (den === 0) return t;
        return Math.min(1, Math.max(0, t - dot2(diff, d1) / den));
    });
}

/**
 * The unit tangent at `p0` into the run, from it and the next two points
 * (the one-sided second-order difference, `−3p0 + 4p1 − p2`); a chord's
 * direction would be off by half its turn.
 */
function endTangent(p0: Point2, p1: Point2, p2: Point2 | undefined): V2 {
    if (!p2) return unit2(sub(p1, p0));
    return unit2([-3 * p0[0] + 4 * p1[0] - p2[0], -3 * p0[1] + 4 * p1[1] - p2[1]]);
}

interface FittedSegment { seg: PageBezier; from: number; to: number }

function fitRange(run: readonly Point2[], from: number, to: number, t1: Point2, t2: Point2, tol: number, out: FittedSegment[]): void {
    const pts = run.slice(from, to + 1);
    if (pts.length === 2) {
        const l = dist(pts[0], pts[1]) / 3;
        out.push({ seg: { controls: [pts[0], add2(pts[0], scale2(t1, l)), add2(pts[1], scale2(t2, l)), pts[1]] }, from, to });
        return;
    }
    let u = chordParams(pts);
    let c = generateBezier(pts, u, t1, t2);
    let { err } = maxError(pts, c, u);
    if (err <= tol) { out.push({ seg: { controls: c }, from, to }); return; }
    if (err <= tol * FIT_REPARAMETERIZE_FACTOR) {
        for (let k = 0; k < FIT_REPARAMETERIZE_PASSES; k++) {
            u = reparameterize(pts, c, u);
            c = generateBezier(pts, u, t1, t2);
            const was = err;
            ({ err } = maxError(pts, c, u));
            if (err <= tol) { out.push({ seg: { controls: c }, from, to }); return; }
            // Converged short of the tolerance: split.
            if (err > was * FIT_STALL_RATIO) break;
        }
    }
    // Split in the middle of the run: halves balance the segments better
    // than a split at the worst point.
    const mid = Math.floor(pts.length / 2);
    const tc = unit2(sub(pts[mid - 1], pts[mid + 1]));
    fitRange(run, from, from + mid, t1, tc, tol, out);
    fitRange(run, from + mid, to, scale2(tc, -1), t2, tol, out);
}

/**
 * A cubic Bézier spline through a dense run, every run point within `tol`
 * of it (Schneider's algorithm), and the largest gap measured: each run
 * point's distance to its segment at its parameter after Newton–Raphson
 * refinement (an upper bound on its distance to the curve).
 * @internal
 */
export function fitCubicSpline(run: readonly Point2[], tol: number): { segments: PageBezier[]; error: number } {
    const n = run.length;
    const fitted: FittedSegment[] = [];
    fitRange(run, 0, n - 1, endTangent(run[0], run[1], run[2]), endTangent(run[n - 1], run[n - 2], run[n - 3]), tol, fitted);
    let error = 0;
    for (const { seg, from, to } of fitted) {
        const pts = run.slice(from, to + 1);
        let u = chordParams(pts);
        for (let pass = 0; pass < FIT_REPARAMETERIZE_PASSES; pass++) u = reparameterize(pts, seg.controls, u);
        for (let i = 0; i < pts.length; i++) error = Math.max(error, dist(cubicAt(seg.controls, u[i]), pts[i]));
    }
    return { segments: fitted.map((f) => f.seg), error };
}

// ---------------------------------------------------------------------------
// The reading
// ---------------------------------------------------------------------------

/**
 * Pieces read again densely for a face's runs, per face, during one
 * pattern.
 * @internal
 */
export type DenseCache = Map<string, { dense: FlatPiece | null }>;

/**
 * The dense run of `h` on the page: its samples at
 * {@link PAGE_CURVE_DENSE_REL} of the part's size, put where `path` is.
 */
function denseRun(
    mesh: HalfEdgeMesh,
    face: Face,
    h: HalfEdge,
    path: readonly Point2[],
    anchors: ReadonlyMap<string, Vector2>,
    planar: boolean,
    flatten: (face: Face) => FlatPiece | null,
    cache: DenseCache,
    size: number,
    tol: number,
): Point2[] | null {
    if (planar) {
        // A flat face: the edge's dense samples, by the rigid map that took its run onto the page.
        const ref = tessellateHalfEdge(h, partDeviation(mesh, face), mesh);
        if (ref.length !== path.length) return null;
        const normal = planeNormal(mesh, face, ref);
        if (!normal) return null;
        const frame = planeFrame(normal, ref[0]);
        const { map, residual } = fitRigid(ref.map((p) => inPlane(frame, p)), path);
        if (residual > tol) return null;
        return tessellateHalfEdge(h, PAGE_CURVE_DENSE_REL * size, mesh).map((p) => applyPt(map, inPlane(frame, p)));
    }
    // A developed face: its piece again, densely, moved onto the page by
    // its corners (the same vertices on both), the reflection settled by
    // the run's middle when two corners leave it open.
    let entry = cache.get(face.id);
    if (!entry) {
        entry = { dense: withChordRel(PAGE_CURVE_DENSE_REL, () => flatten(face)) };
        cache.set(face.id, entry);
    }
    const dense = entry.dense?.edgePaths?.get(h.id);
    if (!entry.dense || !dense) return null;
    const from: Point2[] = [], to: Point2[] = [];
    for (const [id, q] of anchors) {
        const p = entry.dense.anchors.get(id);
        if (p) { from.push([p.x, p.y]); to.push([q.x, q.y]); }
    }
    if (from.length < 2) return null;
    const mid = (run: readonly Point2[]) => run[Math.floor(run.length / 2)];
    const candidates = fitRigidEach(from, to).filter((c) => c.residual <= tol);
    if (!candidates.length) return null;
    const denseRun = dense.map((p) => [p.x, p.y] as Point2);
    const off = (m: Rigid2) => distToRun(applyPt(m, mid(denseRun)), path);
    const map = candidates.reduce((a, b) => (off(b.map) < off(a.map) ? b : a)).map;
    return denseRun.map((p) => applyPt(map, p));
}

/**
 * The curve of the edge `h` of `face` whose run on the page is `path`,
 * on an exact piece whose corners are at `anchors` (`planar` when laid
 * flat by a rigid motion). `flatten` reads the face's piece afresh (at the
 * budget in force), for a developed face's dense run. Null when the run
 * cannot be read (it is then drawn as its chords).
 * @internal
 */
export function readPageCurve(
    mesh: HalfEdgeMesh,
    face: Face,
    h: HalfEdge,
    path: readonly Point2[],
    anchors: ReadonlyMap<string, Vector2>,
    planar: boolean,
    flatten: (face: Face) => FlatPiece | null,
    cache: DenseCache,
): PageCurveReading | null {
    if (path.length < 2) return null;
    const size = Math.max(partSize(mesh, face), runSize(path));
    const tol = PAGE_CURVE_RECOGNIZE_REL * Math.max(size, UNIT_ZERO);
    if (path.length === 2) return { shape: { kind: 'line', from: path[0], to: path[1] }, exact: true, error: 0 };
    const line = lineOfRun(path, tol);
    if (line) return line;
    const arc = arcOfRun(path, tol);
    if (arc) return arc;
    const carried = planar ? carriedCurve(mesh, face, h, path, partDeviation(mesh, face), tol) : null;
    if (carried) return carried;
    const dense = denseRun(mesh, face, h, path, anchors, planar, flatten, cache, size, tol);
    if (!dense || dense.length < 2) return null;
    // Pin the ends to the run's, which the rest of the pattern meets.
    dense[0] = path[0];
    dense[dense.length - 1] = path[path.length - 1];
    const fit = fitCubicSpline(dense, PAGE_CURVE_FIT_REL * size);
    // The dense run's own chords may stray from the edge by its budget.
    return { shape: { kind: 'bezier', segments: fit.segments }, exact: false, error: fit.error + PAGE_CURVE_DENSE_REL * size };
}

/**
 * A page curve moved by `shift`.
 * @internal
 */
export function shiftPageCurve(c: PageCurve, shift: Point2): PageCurve {
    const m = (p: Point2): Point2 => [p[0] + shift[0], p[1] + shift[1]];
    switch (c.kind) {
        case 'line': return { ...c, from: m(c.from), to: m(c.to) };
        case 'arc': return { ...c, center: m(c.center) };
        case 'ellipse': return { ...c, center: m(c.center) };
        case 'bezier': return { kind: 'bezier', segments: c.segments.map((b) => ({ ...b, controls: b.controls.map(m) })) };
    }
}
