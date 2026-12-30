/**
 * ADR-108 K1 — where two edge curves meet, exactly.
 *
 * {@link intersectCurves} is one dispatcher over every 3D edge-curve kind
 * in `EdgeCurve.ts`: `line`, `arc`, `ellipse` (ADR-107), the four Bézier kinds, the surface
 * trims (`uv-line`, `uv-arc`, `developed-arc`) and ADR-106's
 * `surface-intersection`. Its answer for a pair is:
 *
 *  - **crossings**: the 3D point, the parameter on each curve, and a
 *    `tangent` flag (ADR-108 D4: a tangential contact is an answer, not
 *    a refusal);
 *  - **overlaps**: where the curves lie on each other, as a parameter
 *    interval on both (ADR-108 D3: collinear lines, arcs on one circle, a
 *    curve along another).
 *
 * How each pair is solved (ADR-108 D2):
 *
 *  - **Closed form.** line × line (3D closest approach, plus the
 *    collinear overlap), line × arc (`intersectLineArc`), arc × arc
 *    (`intersectArcArc`, plus the co-circular overlap it does not report).
 *  - **Trims on one host.** `uv-line` / `uv-arc` pairs on the same host
 *    face are solved in the host's `(u, v)`, where they are a 2D segment
 *    and a 2D circle: `S(u, v)` is one-to-one on a rail-pair face, so a
 *    crossing in `(u, v)` is the crossing on the wall. Two developed
 *    circles on one host are solved in its development, where they are
 *    two circles (the solver rides in the developed-arc chunk).
 *  - **Everything else, one generic path.** Recursive subdivision of both
 *    curves with conservative per-interval enclosures decides topology;
 *    Gauss–Newton on the pair takes each seed to rounding. The subdivision
 *    runs at successively finer resolutions until two consecutive ones
 *    find the same crossings (ADR-106's two-resolution agreement rule).
 *
 * "Exact" is ADR-106 D7's meaning: every crossing is evaluated on the
 * curves' own definitions, to rounding. Nothing here intersects a chord
 * or a tessellation.
 *
 * **Parameters.** A `line` has no geometry of its own; its parameter runs
 * from {@link CurveRef.start} (0) to {@link CurveRef.end} (1). Every other
 * kind is reported on its own `t ∈ [0, 1]` (a uv-line from `start` to
 * `end`, an arc from `startAngle`, a Bézier from `controls[0]`), whichever
 * way the half-edge carrying it walks.
 *
 * **Tolerance.** One length, scale-relative: the caller's (the cutter
 * passes its weld tolerance), else the larger of the active weld
 * tolerance and `WELD_REL` times the pair's extent (the active weld
 * tolerance alone before the solver has loaded). Points closer than it
 * are one point; curves closer than it are touching.
 *
 * **Refusals** ({@link CurveIntersectionUnsupportedReason}) are typed and
 * carry a sentence a user can read. None is a limit of the solver: a trim
 * whose host face is gone, an evaluator that has not loaded yet, and two
 * curves so entangled that no two resolutions agree.
 *
 * **First paint.** The solvers are in `CurveIntersectionSolver.ts`, loaded
 * off a host's first-paint path; the first mesh
 * made starts the load. Until it has loaded, this module answers line, arc
 * and line × ellipse pairs with the closed forms the cutter always used (crossings only:
 * no overlaps, no tangent fallback), and refuses every other pair as
 * `evaluator-not-loaded`, so the cutter leaves that edge unsplit — what it
 * did with every Bézier before K1.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from './linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { kernelPart } from '../kernelPart';
import { arcTangentAt, intersectArcArc, intersectLineArc, pointOnArc } from './ArcMath';
import { ellipseTangentAt, intersectLineEllipse, pointOnEllipse } from './EllipseMath';
import { CROSSING_TANGENT_SIN, LINE_CROSSING_PARAM_SLACK, LINE_PARALLEL_SINSQ } from './tolerances/math';
import { PARAM_RESOLUTION } from './tolerances/basis';

// ─── Public types ────────────────────────────────────────────────

/**
 * A curve as an edge carries it: its curve, and the edge's two end
 * points (origin, destination). Only a `line` reads `start` / `end` for
 * its geometry.
 * @internal
 */
export interface CurveRef {
    curve: EdgeCurve;
    start: Vector3;
    end: Vector3;
}

/**
 * One place where two curves meet.
 * @internal
 */
export interface CurveCrossing {
    /** The point, on curve `a` (it is on `b` within {@link gap}). */
    point: Vector3;
    /** Parameter on `a`, in `[0, 1]`. */
    tA: number;
    /** Parameter on `b`, in `[0, 1]`. */
    tB: number;
    /** The curves touch here without crossing at an angle (their tangents are parallel). */
    tangent: boolean;
    /** `|a(tA) − b(tB)|`: zero to rounding for a true crossing, at most the tolerance otherwise. */
    gap: number;
}

/**
 * A stretch where the two curves lie on each other.
 * @internal
 */
export interface CurveOverlap {
    /** The stretch on `a`, ascending. */
    a: [number, number];
    /** The parameters on `b` at `a[0]` and `a[1]` (descending when `b` runs the other way). */
    b: [number, number];
    /** `a(a[0])` and `a(a[1])`. */
    points: [Vector3, Vector3];
}

/**
 * How a pair was solved (`geodesic`: two geodesic circles or arcs on one
 * wall, by Newton on the log map, ADR-108 D7).
 * @internal
 */
export type CurveIntersectionMethod = 'closed-form' | 'host-uv' | 'development' | 'geodesic' | 'subdivision';

/**
 * Why a pair has no answer (yet).
 *
 * - `host-unresolved`: a surface trim's host face is gone or has no rail
 *   pair (or no development, for a developed circle).
 * - `evaluator-not-loaded`: the developed-circle or ADR-106 evaluator
 *   rides in a lazy chunk that has not finished loading.
 * - `unresolved-topology`: no two consecutive subdivision resolutions
 *   found the same crossings.
 * - `unsupported-kind`: a curve kind with no evaluator here (none today;
 *   kept so that a new kind is refused by name until it has an entry).
 * @internal
 */
export type CurveIntersectionUnsupportedReason =
    | 'host-unresolved'
    | 'evaluator-not-loaded'
    | 'unresolved-topology'
    | 'unsupported-kind';

/**
 * The outcome of {@link intersectCurves}. A refusal is returned, never thrown.
 * @internal
 */
export type CurveIntersectionResult =
    | {
        kind: 'ok';
        method: CurveIntersectionMethod;
        /** Ordered by `tA`. */
        crossings: CurveCrossing[];
        /** Ordered by `a[0]`. */
        overlaps: CurveOverlap[];
    }
    | {
        kind: 'unsupported';
        reason: CurveIntersectionUnsupportedReason;
        /** A sentence for the user. */
        message: string;
    };

/**
 * @internal
 */
export interface CurveIntersectionOptions {
    /** Length tolerance; see the module header for the default. */
    tol?: number;
    /** Resolves a surface trim's host face by id; the trim's resolved-host cache otherwise. */
    hostOf?: (hostFaceId: string) => Face | null;
}

// ─── Constants ───────────────────────────────────────────────────

/**
 * Two tangents closer than this sine are parallel: the contact is
 * flagged `tangent`. A crossing at a smaller angle is ill-conditioned (a
 * tolerance `ε` along the curves moves the point by `ε / sin θ`), so it
 * is reported as the contact it numerically is (ADR-108 K8: near-tangent
 * cases come back flagged, not dropped).
 * @internal
 */
export const TANGENT_SIN = CROSSING_TANGENT_SIN;

/**
 * The legacy cutter's parameter slack for a line × line crossing (a hit a
 * hair past a segment's end still counts). Kept so that line × line is
 * unchanged for the cutter.
 */
const SEGMENT_PARAM_SLACK = LINE_CROSSING_PARAM_SLACK;

/**
 * The cutter's parallel gate for a line × line crossing, on
 * `D = |u|²|v|² − (u·v)² = |u|²|v|²·sin²θ`: two segments are parallel when
 * `sin²θ < PARALLEL_SINSQ` (dimensionless, ADR-083 D1). The gate was an
 * ABSOLUTE `D < 1e-8` (length⁴), the same as this for two unit segments,
 * under which any two segments with `|u|·|v| < 1e-4` (shorter than ~1e-2
 * each) never crossed.
 */
const PARALLEL_SINSQ = LINE_PARALLEL_SINSQ;

/**
 * The one refusal this module makes itself; the solver words the rest.
 * Worded when it is made: the message catalog loads with the edit lane,
 * after this module (`messages/say.ts`).
 */
const notLoaded = (): CurveIntersectionResult => ({
    kind: 'unsupported',
    reason: 'evaluator-not-loaded',
    message: sentences(say('evaluator-not-loaded')),
});

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

/** The sine of the angle between two vectors (0 when either vanishes).
 * @internal */
export function sineBetween(a: Vector3, b: Vector3): number {
    const la = a.length();
    const lb = b.length();
    if (!(la > 0) || !(lb > 0)) return 0;
    return new Vector3().crossVectors(a, b).length() / (la * lb);
}

// ─── Closed forms the cutter always had ──────────────────────────

/**
 * Two segments' crossing in 3D: their closest approach, within `tol` and
 * within the segments (with the legacy parameter slack), as the point on
 * `a`. This is the cutter's line × line arithmetic, unchanged; the
 * solver's line × line adds the parallel case (overlap) in front of it.
 * @internal
 */
export function segmentCrossing(a: CurveRef, b: CurveRef, tol: number): CurveCrossing | null {
    const p1 = a.start, p2 = a.end, p3 = b.start, p4 = b.end;
    const u = new Vector3().subVectors(p2, p1);
    const v = new Vector3().subVectors(p4, p3);
    const w = new Vector3().subVectors(p1, p3);
    const A = u.dot(u);
    const B = u.dot(v);
    const C = v.dot(v);
    const d = u.dot(w);
    const e = v.dot(w);
    const D = A * C - B * B;
    if (!(D >= PARALLEL_SINSQ * A * C) || !(D > 0)) return null;
    const sc = (B * e - C * d) / D;
    const tc = (A * e - B * d) / D;
    const lo = -SEGMENT_PARAM_SLACK;
    const hi = 1 + SEGMENT_PARAM_SLACK;
    if (!(sc > lo && sc < hi && tc > lo && tc < hi)) return null;
    const Psc = new Vector3().copy(u).multiplyScalar(sc).add(p1);
    const Qtc = new Vector3().copy(v).multiplyScalar(tc).add(p3);
    const gap2 = Psc.distanceToSquared(Qtc);
    if (!(gap2 < tol * tol)) return null;
    return {
        point: Psc, tA: clamp01(sc), tB: clamp01(tc),
        tangent: sineBetween(u, v) < TANGENT_SIN,
        gap: Math.sqrt(gap2),
    };
}

/**
 * Whether a crossing of two straight segments lies on both to within `tol`
 * as a length. {@link segmentCrossing}'s slack is a parameter (1e-4 of the
 * segment), so on a long segment it reaches past the end by more than
 * `tol`: a 2.5-unit cut ending 2.2e-4 short of a box's corner edge was read
 * as crossing it, and the imprint ran the cut on to the corner (verb soak,
 * two boxes meeting near a corner: `classify:seams-do-not-divide`).
 *
 * For any pair, a crossing at an end of either span's parameter lies
 * within `tol` of one of that span's end points. Where two branches of a curve cross at a point (two
 * walls touching there), a curve read at that end may run onto the other
 * branch: a cut beginning on that branch 2.7e-5 from the crossing was read
 * as meeting the edge ending there, at the cut's own start, and the cut
 * had no vertex on the face to begin from (fuzz hunt fb9ff3ce53, two half
 * cylinders touching at a point of one's edge: `imprint:unpartnered`).
 * @internal
 */
export function crossingWithinEnds(a: CurveRef, b: CurveRef, c: CurveCrossing, tol: number): boolean {
    const atEnd = (r: CurveRef, t: number) => (t <= PARAM_RESOLUTION || t >= 1 - PARAM_RESOLUTION) && c.point.distanceTo(r.start) > tol && c.point.distanceTo(r.end) > tol; // an edge's curve may run either way along it
    if (atEnd(a, c.tA) || atEnd(b, c.tB)) return false;
    if (a.curve.type !== 'line' || b.curve.type !== 'line') return true;
    const off = (r: CurveRef, t: number) => c.point.distanceTo(r.start.clone().lerp(r.end, t));
    return off(a, c.tA) <= tol && off(b, c.tB) <= tol;
}

/**
 * Line and arc pairs before the solver has loaded: the closed forms the
 * cutter always used, crossings only. `null` for any other pair.
 */
function preloadClosedForm(a: CurveRef, b: CurveRef, tol: number): CurveIntersectionResult | null {
    const ca = a.curve;
    const cb = b.curve;
    // A line or arc's point and direction at `t`.
    const at = (r: CurveRef, t: number) => (r.curve.type === 'arc'
        ? pointOnArc(r.curve, t)
        : r.curve.type === 'ellipse' ? pointOnEllipse(r.curve, t) : r.start.clone().lerp(r.end, t));
    const dir = (r: CurveRef, t: number) => (r.curve.type === 'arc'
        ? arcTangentAt(r.curve, t)
        : r.curve.type === 'ellipse' ? ellipseTangentAt(r.curve, t) : r.end.clone().sub(r.start));
    const hit = (point: Vector3, tA: number, tB: number): CurveCrossing => ({
        point, tA, tB, tangent: sineBetween(dir(a, tA), dir(b, tB)) < TANGENT_SIN, gap: at(a, tA).distanceTo(at(b, tB)),
    });
    let crossings: CurveCrossing[];
    if (ca.type === 'line' && cb.type === 'line') {
        const c = segmentCrossing(a, b, tol);
        crossings = c ? [c] : [];
    } else if (ca.type === 'arc' && cb.type === 'arc') {
        crossings = intersectArcArc(ca, cb).map((h) => hit(h.point, h.tArc1, h.tArc2));
    } else if (ca.type === 'line' && cb.type === 'arc') {
        crossings = intersectLineArc(a.start, a.end, cb, undefined, tol).map((h) => hit(h.point, h.tLine, h.tArc));
    } else if (ca.type === 'arc' && cb.type === 'line') {
        crossings = intersectLineArc(b.start, b.end, ca, undefined, tol).map((h) => hit(h.point, h.tArc, h.tLine));
    } else if (ca.type === 'line' && cb.type === 'ellipse') {
        crossings = intersectLineEllipse(a.start, a.end, cb, tol, tol).map((h) => hit(h.point, h.tLine, h.tEllipse));
    } else if (ca.type === 'ellipse' && cb.type === 'line') {
        crossings = intersectLineEllipse(b.start, b.end, ca, tol, tol).map((h) => hit(h.point, h.tEllipse, h.tLine));
    } else {
        return null;
    }
    return { kind: 'ok', method: 'closed-form', crossings, overlaps: [] };
}

// ─── The lazy solver ─────────────────────────────────────────────

/**
 * The trim and generic solvers (`CurveIntersectionSolver.ts`), kept off
 * first paint.
 * @internal
 */
export interface CurveIntersectionSolver {
    /** {@link intersectCurves}, once loaded. */
    solve(a: CurveRef, b: CurveRef, opts: CurveIntersectionOptions): CurveIntersectionResult;
    /** {@link projectPointToCurve}, once loaded. */
    project(ref: CurveRef, p: Vector3, opts: Pick<CurveIntersectionOptions, 'hostOf'>): { t: number; point: Vector3; distance: number } | null;
}

let registeredSolver: CurveIntersectionSolver | null = null;

/**
 * Called once by `CurveIntersectionSolver.ts` when its module evaluates.
 * @internal
 */
export function registerCurveIntersectionSolver(solver: CurveIntersectionSolver): void {
    registeredSolver = solver;
}

/**
 * Load (once) the trim and generic solvers.
 * @internal
 */
export const loadCurveIntersectionSolver = kernelPart('curve-intersection-solver', async () => {
    const mod = await import('./CurveIntersectionSolver');
    registerCurveIntersectionSolver(mod.CURVE_INTERSECTION_SOLVER);
    return mod;
});

/**
 * The registered solver, or `null` (and the load started).
 * @internal
 */
export function curveIntersectionSolverOrNull(): CurveIntersectionSolver | null {
    if (!registeredSolver) void loadCurveIntersectionSolver().catch(() => undefined);
    return registeredSolver;
}

// ─── The dispatcher ──────────────────────────────────────────────

/**
 * Where two edge curves meet: crossings (with both parameters and a
 * tangent flag) and overlaps (as intervals on both). See the module
 * header for the methods, the parameters and the tolerance.
 * @internal
 */
export function intersectCurves(a: CurveRef, b: CurveRef, opts: CurveIntersectionOptions = {}): CurveIntersectionResult {
    const solver = curveIntersectionSolverOrNull();
    if (solver) return solver.solve(a, b, opts);
    // Before the solver loads: the cutter's own tolerance and closed forms.
    return preloadClosedForm(a, b, opts.tol ?? activeWeldTolerance()) ?? notLoaded();
}

/**
 * The point of a curve nearest `p`, on the curve's own parameter (a
 * line's from `start` to `end`). `null` when the curve cannot be
 * evaluated (see {@link CurveIntersectionUnsupportedReason}), or while
 * the solver is loading.
 * @internal
 */
export function projectPointToCurve(
    ref: CurveRef,
    p: Vector3,
    opts: Pick<CurveIntersectionOptions, 'hostOf'> = {},
): { t: number; point: Vector3; distance: number } | null {
    const solver = curveIntersectionSolverOrNull();
    return solver ? solver.project(ref, p, opts) : null;
}
