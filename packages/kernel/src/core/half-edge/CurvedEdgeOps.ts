/**
 * The heavy half of {@link file://./CurvedEdgeGeometry.ts CurvedEdgeGeometry}:
 * the nearest point of a freeform curve (to a point, to a ray), where a
 * cutter crosses it, and its split. Off the first-paint path: it rides in
 * the developed-arc chunk (`DevelopedArcTrim.ts` registers
 * {@link CURVED_EDGE_OPS} as `curvedEdge`), which loads as soon as a
 * freeform curve is indexed. Callers go through the wrappers of the same
 * names in `CurvedEdgeGeometry`, which skip or refuse (never chord) until
 * it has loaded.
 * @internal
 */
import { rowEdgePointsAt, sliceRowEdge } from './RowEdge';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import type { EdgeCurve, SurfaceTrim } from './EdgeCurve';
import type { ParametricTrimCurve } from './ParametricTrim';
import { splitTrimAt, usableTrim } from './ParametricTrimEval';
import {
    bindSurfaceTrimHost, isDevelopedArcTrim, isGeodesicCircleTrim, surfaceTrimHostCache,
    type DevelopedArcTrim, type GeodesicCircleTrim,
} from './EdgeCurve';
import { developedParamAtUV, polishOntoHost, splitDevelopedTrimAt } from './DevelopedArcSplit';
import { developedArcImplOrNull, selfLoopTrimForward } from './DevelopedArcCore';
import { railHostOf } from './RailHostView';
import { splitGeodesicTrimAt } from './GeodesicCircleTrim';
import { projectPointToRuledUV } from './PointLocation';
import {
    isBezierKind,
    isFreeformCurve,
    isSplittableFreeformCurve,
    type CurvedEdgeOpsImpl,
    type FreeformSplit,
    type ParametricCurve,
} from './CurvedEdgeGeometry';
import { railPairPoint } from '../math/RailPairSurface';
import { railPairScale } from '../math/RailPairScale';
import { conicWalksForward, sampleHalfEdgeAtParameters, surfaceTrimPointsAt, tessellateHalfEdge } from './EdgeTessellation';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from '../math/BezierGeneralMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { ellipseLength, ellipseNormal, pointOnEllipse } from '../math/EllipseMath';
import type { Cutter } from './Cutter';
import { angleToParameter, intersectLineArc, pointToArcAngle } from '../math/ArcMath';
import { splitBezierKindAt } from '../math/BezierKindSplit';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL, FLOAT64_EPSILON } from '../math/tolerances/basis';
import { deviationOf } from './RenderDeviation';
import { curveValueDigest } from './FaceMomentCache';
import { splitUVCurve } from './CurveCarrier';
import * as libm from '../math/fdlibm';

/**
 * `curve` as a function of its own parameter, or `null` when it is a
 * line or an arc (their callers have closed forms) or cannot be
 * evaluated here (see the module note). A `surface-trim` needs `mesh`
 * to find its host.
 * @internal
 */
export function parametricCurveOf(curve: EdgeCurve, mesh?: HalfEdgeMesh): ParametricCurve | null {
    switch (curve.type) {
        case 'ellipse': return (t) => pointOnEllipse(curve, t);
        case 'bezier-cubic': return (t) => pointOnBezier(curve, t);
        case 'rational-bezier-cubic': return (t) => pointOnRationalBezier(curve, t);
        case 'bezier-general': return (t) => pointOnBezierGeneral(curve, t);
        case 'rational-bezier-general': return (t) => pointOnRationalBezierGeneral(curve, t);
        case 'surface-trim': {
            // ADR-108 D7 — a geodesic ARC (an open sweep: a full ring is a
            // closed curve, split only by `splitCurveAt`'s ring branch)
            // through the geodesic evaluator; its host from the mesh, else
            // its resolved-host cache.
            if (isGeodesicCircleTrim(curve)) return isFullGeodesic(curve) ? null : geodesicCurveOf(curve, mesh);
            // ADR-026 4c-X — a developed ARC likewise, through its
            // development (a full ring is closed: `splitCurveAt` only).
            if (isDevelopedArcTrim(curve)) return isFullSweep(curve.uvCurve.sweepAngle) ? null : developedCurveOf(curve, mesh);
            if (!mesh) return null;
            if (!surfaceTrimPointsAt(curve, mesh, [0])) return null;
            return (t) => (surfaceTrimPointsAt(curve, mesh, [t]) as Vector3[])[0];
        }
        case 'trim-rim': {
            // A row edge, through the rail value's evaluator.
            if (!rowEdgePointsAt(curve, [0])) return null;
            return (t) => (rowEdgePointsAt(curve, [t]) as Vector3[])[0];
        }
        case 'patch-intersection': {
            // ADR-108 K4 — as `surface-intersection`, through its own evaluator.
            const impl = patchIntersectionImplOrNull();
            if (!impl) return null;
            return (t) => impl.pointsAt(curve, [t])[0];
        }
        case 'surface-intersection': {
            // ADR-106 — the chart's parameter: uniform across its spans,
            // each point solved on both surfaces. The evaluator rides in
            // this module's chunk.
            const impl = surfaceIntersectionImplOrNull();
            if (!impl) return null;
            return (t) => impl.pointsAt(curve, [t])[0];
        }
        default: return null;
    }
}

/** Is this geodesic trim a full ring (a self-loop's sweep)? */
function isFullGeodesic(trim: GeodesicCircleTrim): boolean {
    return isFullSweep(trim.uvCurve.sweepAngle);
}

/** A sweep of a whole turn (a self-loop ring). */
function isFullSweep(sweep: number): boolean {
    return Math.abs(Math.abs(sweep) - 2 * Math.PI) <= TOLERANCES.developedFullSweep;
}

/** The rail host an intrinsic trim reads (a `trimmed-rail` face through its rail view). */
function intrinsicHostOf(trim: SurfaceTrim, mesh?: HalfEdgeMesh) {
    const face = mesh?.faces.get(trim.hostFaceId) ?? surfaceTrimHostCache(trim);
    return face && face.surface.kind === 'trimmed-rail' ? railHostOf(face) ?? face : face;
}

/** ADR-026 4c-X — a developed arc as a parametric curve on its rail host
 * (`null` when it cannot be evaluated: the evaluator still loading, the
 * host gone or no longer developing). */
function developedCurveOf(trim: DevelopedArcTrim, mesh?: HalfEdgeMesh): ParametricCurve | null {
    const impl = developedArcImplOrNull();
    const host = intrinsicHostOf(trim, mesh);
    if (!impl || !host) return null;
    try {
        impl.developedArcPoints(trim, host, [0]);
    } catch {
        return null;
    }
    return (t) => impl.developedArcPoints(trim, host, [t])[0];
}

/**
 * ADR-026 4c-X — the developed trim's parameter at `position` (a point of
 * the wall), read in the development: `(u, v)` by the wall's inverse,
 * polished onto `S(u, v)`, then its polar angle about the center. Exact
 * for a point on the circle; `null` when it cannot be read or is off the
 * arc's sweep.
 */
function developedParamOf(trim: DevelopedArcTrim, position: Vector3, mesh: HalfEdgeMesh): number | null {
    const impl = developedArcImplOrNull();
    const host = intrinsicHostOf(trim, mesh);
    if (!impl || !host) return null;
    const hd = impl.developHost(host);
    if (!hd.ok) return null;
    const uv = polishOntoHost(hd.surfaceAt, host, position);
    if (!uv) return null;
    return developedParamAtUV(hd.development, trim.uvCurve, uv.u, uv.v);
}

/** A geodesic trim as a parametric curve on its rail host (`null` when it cannot be evaluated). */
function geodesicCurveOf(trim: GeodesicCircleTrim, mesh?: HalfEdgeMesh): ParametricCurve | null {
    if ((trim.offset ?? 0) !== 0) return null;
    const impl = developedArcImplOrNull();
    const face = mesh?.faces.get(trim.hostFaceId) ?? surfaceTrimHostCache(trim);
    const host = face && face.surface.kind === 'trimmed-rail' ? railHostOf(face) ?? face : face;
    if (!impl || !host) return null;
    try {
        impl.developedArcPoints(trim, host, [0]);
    } catch {
        return null;
    }
    return (t) => impl.developedArcPoints(trim, host, [t])[0];
}

/** Samples for length and midpoint (an even count: the length is extrapolated from this sum and the half-density one). */
const LENGTH_SAMPLES = 256;

/**
 * Does `he` walk `at` from `t = 0` to `t = 1`? The start nearer its origin decides.
 * @internal
 */
function curveWalksForward(at: ParametricCurve, he: HalfEdge): boolean {
    const origin = (he.twin as HalfEdge).vertex.position;
    const p0 = at(0);
    return p0.distanceToSquared(origin) <= p0.distanceToSquared(he.vertex.position);
}

/**
 * `he`'s curve as points from its origin to its destination, dense
 * enough to measure: {@link LENGTH_SAMPLES} uniform samples of a curve
 * this module evaluates, else the render tessellation (a developed-arc
 * ring, with `mesh`), else — a trim that cannot be resolved — `null`.
 * @internal
 */
function measuringPolyline(he: HalfEdge, mesh?: HalfEdgeMesh): Vector3[] | null {
    if (!he.twin) return null;
    const at = parametricCurveOf(he.curve, mesh);
    if (at) {
        const forward = curveWalksForward(at, he);
        const pts: Vector3[] = [];
        for (let i = 0; i <= LENGTH_SAMPLES; i++) {
            const s = i / LENGTH_SAMPLES;
            pts.push(at(forward ? s : 1 - s));
        }
        return pts;
    }
    // No closed form here: a trim this module does not evaluate (a
    // developed circle). Its own tessellation is the curve.
    try {
        const pts = tessellateHalfEdge(he, deviationOf(he), mesh);
        return pts.length > 2 ? pts : null;
    } catch {
        // A trim whose host or lazy evaluator is not there: no curve to measure.
        return null;
    }
}

/**
 * The length of `he` ALONG ITS CURVE: the chord for a line, `r·|sweep|`
 * for an arc, and for every other kind the summed chords of a dense
 * sampling of the curve. A `surface-trim` needs `mesh`; one that cannot
 * be resolved (no mesh, host gone) reads as its chord, the only length
 * there is to give.
 * @internal
 */
function halfEdgeCurveLength(he: HalfEdge, mesh?: HalfEdgeMesh): number {
    if (!he.twin) return 0;
    const curve = he.curve;
    if (curve.type === 'arc') return curve.radius * Math.abs(curve.sweepAngle);
    if (curve.type === 'ellipse') return ellipseLength(curve);
    const chord = he.twin.vertex.position.distanceTo(he.vertex.position);
    if (curve.type === 'line') return chord;
    const pts = measuringPolyline(he, mesh);
    if (!pts) return chord;
    let fine = 0;
    for (let i = 1; i < pts.length; i++) fine += pts[i].distanceTo(pts[i - 1]);
    if ((pts.length - 1) % 2 !== 0) return fine;
    // A chord sum falls short of the curve by a term that quarters when
    // the step halves; the sum over every other point gives that term.
    let coarse = 0;
    for (let i = 2; i < pts.length; i += 2) coarse += pts[i].distanceTo(pts[i - 2]);
    return fine + (fine - coarse) / 3;
}

/** Samples along a freeform curve for bracketing: closest points and cutter crossings. */
const BRACKET_SAMPLES = 64;
/** Golden-section steps: the bracket shrinks by 0.618 a step, to rounding in 80. */
const GOLDEN_STEPS = 80;
/** Bisection steps: one bit a step, so a double's mantissa and a little more. */
const BISECTION_STEPS = 60;
const INV_PHI = (Math.sqrt(5) - 1) / 2;

/**
 * The parameter in `[lo, hi]` at which `cost(at(t))` is least: the best
 * of {@link BRACKET_SAMPLES} uniform samples, then a golden-section
 * search between its neighbors, then the two ends of the range and the
 * best sample (the search is over an open bracket).
 *
 * A curve may stand still over a parameter span (a section curve through
 * the point where it touches a face's rim: the trace's nodes there are one
 * point). Samples and probes on that span read the same, and the search
 * walks onto it whichever side the least point is on. The bracket runs
 * from the sample before the best to the one after the last sample that
 * reads the same. Where there are such samples, or the search finds
 * nothing below an inner best sample, the stretch on each side of them is
 * searched again, a tie there moving away from them, as `projectOnto`
 * does.
 */
function minimizeOnCurve(
    at: ParametricCurve,
    cost: (p: Vector3) => number,
    lo: number,
    hi: number,
    samples?: readonly Vector3[],
): { t: number; point: Vector3 } {
    const n = BRACKET_SAMPLES;
    const f: number[] = [];
    let first = 0;
    for (let i = 0; i <= n; i++) {
        f.push(cost(samples ? samples[i] : at(lo + ((hi - lo) * i) / n)));
        if (f[i] < f[first]) first = i;
    }
    // The samples after the best that read the same: the span the curve stands still on.
    let last = first;
    while (last < n && f[last + 1] === f[first]) last++;
    const tAt = (i: number) => lo + ((hi - lo) * Math.max(0, Math.min(n, i))) / n;
    const whole = goldenSection(at, cost, tAt(first - 1), tAt(last + 1), false);
    let t = whole;
    let point = at(t);
    let least = cost(point);
    const tries = [lo, hi];
    // Samples that read the same, or a search from an inner sample that found nothing nearer than it: the curve may stand
    // still there, and the least point lie off either end of that span. Each side is searched once more, away from it.
    // (At an end of the range the search's bracket is already that one side: a point beyond the curve's end, the
    // commonest search, is not searched twice.)
    if (last > first || (first > 0 && first < n && !(least < f[first]))) {
        tries.push(goldenSection(at, cost, tAt(first - 1), tAt(first), true));
        tries.push(goldenSection(at, cost, tAt(last), tAt(last + 1), false));
    }
    for (const x of tries) {
        const q = at(x);
        const c = cost(q);
        if (c < least) { t = x; point = q; least = c; }
    }
    // Inside the span the curve stands still on, every parameter is its one point: its start is the one read (a search
    // over the span stops anywhere in it, and a cut there leaves a piece of it on each side: fuzz hunt fb9ff3ce53, run 110).
    if (f[first] < least || (last > first && t > tAt(first) && point.distanceTo(samples ? samples[first] : at(tAt(first))) <= FLOAT64_EPSILON * Math.max(1, point.length()))) { t = tAt(first); point = samples ? samples[first] : at(t); }
    return { t, point };
}

/**
 * Golden-section search of `cost(at(t))` over `[a, b]`: the middle of the
 * last bracket. A tie moves the bracket toward `a` when `tieTowardLo`,
 * else toward `b`.
 */
function goldenSection(at: ParametricCurve, cost: (p: Vector3) => number, a: number, b: number, tieTowardLo: boolean): number {
    let c = b - INV_PHI * (b - a);
    let d = a + INV_PHI * (b - a);
    let fc = cost(at(c));
    let fd = cost(at(d));
    for (let i = 0; i < GOLDEN_STEPS && b - a > FLOAT64_EPSILON; i++) {
        if (fc < fd || (fc === fd && tieTowardLo)) {
            b = d; d = c; fd = fc;
            c = b - INV_PHI * (b - a);
            fc = cost(at(c));
        } else {
            a = c; c = d; fc = fd;
            d = a + INV_PHI * (b - a);
            fd = cost(at(d));
        }
    }
    return (a + b) / 2;
}

/**
 * The point of `at` closest to `p`, searched over `[lo, hi]` of the
 * curve's parameter. `samples`, when given, are `at` at the bracket's
 * {@link BRACKET_SAMPLES} + 1 uniform parameters over `[lo, hi]`, read
 * already.
 * @internal
 */
export function nearestOnCurve(
    at: ParametricCurve,
    p: Vector3,
    lo = 0,
    hi = 1,
    samples?: readonly Vector3[],
): { t: number; point: Vector3; distance: number } {
    const near = minimizeOnCurve(at, (q) => q.distanceToSquared(p), lo, hi, samples);
    return { ...near, distance: near.point.distanceTo(p) };
}

/**
 * The point of `he`'s freeform curve closest to a ray (a pick ray in the
 * mesh's frame), with the curve parameter there. `null` when the curve
 * is a line or an arc, or cannot be evaluated.
 * @internal
 */
function nearestOnHalfEdgeCurveToRay(
    he: HalfEdge,
    rayOrigin: Vector3,
    rayDirection: Vector3,
    mesh?: HalfEdgeMesh,
): { t: number; point: Vector3 } | null {
    if (!he.twin) return null;
    const at = parametricCurveOf(he.curve, mesh);
    if (!at) return null;
    const dir = rayDirection.clone().normalize();
    const rel = new Vector3();
    return minimizeOnCurve(at, (q) => {
        rel.subVectors(q, rayOrigin);
        // Behind the origin the ray's nearest point is the origin itself.
        const along = Math.max(0, rel.dot(dir));
        return rel.addScaledVector(dir, -along).lengthSq();
    }, 0, 1);
}

/**
 * The point of `he`'s freeform curve closest to `p`. `t` is the curve's
 * own parameter; `s` is the fraction walked from the half-edge's origin
 * (`s = t` when the half-edge walks the curve forward, `1 − t` otherwise).
 * `null` when the curve is a line or an arc, or cannot be evaluated.
 * @internal
 */
export function nearestOnHalfEdgeCurve(
    he: HalfEdge,
    p: Vector3,
    mesh?: HalfEdgeMesh,
): { t: number; s: number; point: Vector3; distance: number } | null {
    if (!he.twin) return null;
    const c = he.curve;
    if (he.twin.vertex === he.vertex && isDevelopedArcTrim(c)) return nearestOnDevelopedRing(he, c, p, mesh);
    if (he.twin.vertex === he.vertex && isGeodesicCircleTrim(c)) return nearestOnGeodesicRing(he, c, p, mesh);
    if (c.type === 'patch-intersection') {
        // Prepared once for the search, its bracket solved once per curve
        // (ABC 00061923: the imprint asks the same helical edges millions
        // of times). The same reads as `parametricCurveOf`'s, so the same answer.
        const impl = patchIntersectionImplOrNull();
        if (!impl) return null;
        const samples = impl.uniformSamples(c, BRACKET_SAMPLES);
        const near = nearestOnCurve(impl.evaluator(c), p, 0, 1, samples);
        const p0 = samples[0], origin = (he.twin as HalfEdge).vertex.position;
        const forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(he.vertex.position);
        return { ...near, s: forward ? near.t : 1 - near.t };
    }
    const at = parametricCurveOf(c, mesh);
    if (!at) return null;
    const near = nearestOnCurve(at, p);
    return { ...near, s: curveWalksForward(at, he) ? near.t : 1 - near.t };
}

/**
 * ADR-026 4c-X — the point of a developed RING (a self-loop) nearest `p`:
 * the ring's point at the polar angle `p` reads in the development (the
 * nearest point there), `s` along the half-edge's own walk (the side
 * rule). `null` when it cannot be evaluated.
 */
function nearestOnDevelopedRing(
    he: HalfEdge, ring: DevelopedArcTrim, p: Vector3, mesh?: HalfEdgeMesh,
): { t: number; s: number; point: Vector3; distance: number } | null {
    if ((ring.offset ?? 0) !== 0) return null;
    const impl = developedArcImplOrNull();
    const host = intrinsicHostOf(ring, mesh);
    if (!impl || !host) return null;
    const forward = selfLoopTrimForward(he);
    if (forward === null) return null;
    const at: ParametricCurve = (t) => impl.developedArcPoints(ring, host, [t])[0];
    let t: number;
    try {
        const hd = impl.developHost(host);
        const uv = hd.ok ? polishOntoHost(hd.surfaceAt, host, p) : null;
        t = (uv && hd.ok ? developedParamAtUV(hd.development, ring.uvCurve, uv.u, uv.v) : null) ?? nearestOnCurve(at, p).t;
    } catch {
        return null;
    }
    const point = at(t);
    return { t, s: forward ? t : 1 - t, point, distance: point.distanceTo(p) };
}

/**
 * ADR-026 4c-X on a wall that does not unroll — the point of a geodesic
 * RING (a self-loop) nearest `p`: the ring's point at the polar angle the
 * log map reads for `p` (exact for a point on the circle), `s` along the
 * half-edge's own walk. `null` when it cannot be evaluated.
 */
function nearestOnGeodesicRing(
    he: HalfEdge, ring: GeodesicCircleTrim, p: Vector3, mesh?: HalfEdgeMesh,
): { t: number; s: number; point: Vector3; distance: number } | null {
    if ((ring.offset ?? 0) !== 0) return null;
    const impl = developedArcImplOrNull();
    const host = intrinsicHostOf(ring, mesh);
    if (!impl || !host) return null;
    const forward = selfLoopTrimForward(he);
    if (forward === null) return null;
    const at: ParametricCurve = (t) => impl.developedArcPoints(ring, host, [t])[0];
    let t: number;
    try {
        const uv = projectPointToRuledUV(p, host);
        t = (uv ? impl.geodesic.paramAt(ring, host, [uv.u, uv.v]) : null) ?? nearestOnCurve(at, p).t;
    } catch {
        return null;
    }
    const point = at(t);
    return { t, s: forward ? t : 1 - t, point, distance: point.distanceTo(p) };
}

/**
 * Is `p` on the interior of `he`'s freeform curve: within `tol` of it,
 * and not within {@link TOLERANCES.curveSplitParamInset} of either end
 * (those points belong to the vertices)? `null` when the curve cannot be
 * evaluated, so the caller can skip the edge instead of testing a chord.
 * @internal
 */
export function pointOnFreeformEdgeInterior(
    he: HalfEdge,
    p: Vector3,
    tol: number,
    mesh?: HalfEdgeMesh,
): { t: number; point: Vector3; distance: number } | null | false {
    const c = he.curve;
    if (c.type === 'patch-intersection' && he.twin && patchIntersectionImplOrNull()?.clearOf(c, p, tol)) return false;
    const near = nearestOnHalfEdgeCurve(he, p, mesh);
    if (!near) return null;
    const inset = TOLERANCES.curveSplitParamInset;
    if (near.t <= inset || near.t >= 1 - inset) return false;
    if (near.distance > tol) return false;
    return near;
}

/**
 * Where a cutter crosses the curve `at`.
 *
 * The curve is walked as {@link BRACKET_SAMPLES} chords. `chordHits`
 * reports where the cutter meets one chord (the caller's own
 * line × line / line × arc routine, tolerance included). Each such hit
 * only BRACKETS a crossing: the chord is up to a sagitta off the curve.
 * `signedSide` is a function that is zero on the cutter and changes sign
 * across it; the crossing is found on the curve by bisection of
 * `signedSide(at(t))` over the chord's parameter interval. A hit with no
 * sign change (a touch within tolerance, a chord along the cutter) is
 * taken to the nearest point of the curve instead.
 *
 * Returns the crossing points ON the curve with their curve parameter;
 * the caller converts each to its own cutter parameter.
 * @internal
 */
function cutCurveByChords(
    at: ParametricCurve,
    chordHits: (a: Vector3, b: Vector3) => Vector3[],
    signedSide: (p: Vector3, chordDir: Vector3) => number,
): Array<{ t: number; point: Vector3 }> {
    const n = BRACKET_SAMPLES;
    const pts: Vector3[] = [];
    for (let i = 0; i <= n; i++) pts.push(at(i / n));
    const out: Array<{ t: number; point: Vector3 }> = [];
    const chordDir = new Vector3();
    for (let i = 0; i < n; i++) {
        const hits = chordHits(pts[i], pts[i + 1]);
        if (hits.length === 0) continue;
        let lo = i / n;
        let hi = (i + 1) / n;
        chordDir.subVectors(pts[i + 1], pts[i]);
        const side = (p: Vector3) => signedSide(p, chordDir);
        let fLo = side(pts[i]);
        const fHi = side(pts[i + 1]);
        if (hits.length === 1 && fLo * fHi < 0) {
            for (let k = 0; k < BISECTION_STEPS && hi - lo > FLOAT64_EPSILON; k++) {
                const mid = (lo + hi) / 2;
                const fMid = side(at(mid));
                if (fMid === 0) { lo = hi = mid; break; }
                if (fLo * fMid < 0) hi = mid;
                else { lo = mid; fLo = fMid; }
            }
            const t = (lo + hi) / 2;
            out.push({ t, point: at(t) });
            continue;
        }
        // Touching, or two crossings inside one chord: the nearest point of
        // the curve to each reported hit, within this chord's interval.
        for (const hit of hits) {
            const near = nearestOnCurve(at, hit, lo, hi);
            out.push({ t: near.t, point: near.point });
        }
    }
    return out;
}

// ─── Split ──────────────────────────────────────────────────────────

// The split itself is pure math (`math/BezierKindSplit.ts`, which the
// by-value rail sections share); re-exported for this module's callers.
export { splitBezierKindAt };

/** The two pieces of an open `uv-line` / `uv-arc` trim, or a geodesic
 * arc (a sweep span, ADR-108 D7), split at its parameter `t`. */
function splitSurfaceTrimAt(trim: SurfaceTrim, t: number): [SurfaceTrim, SurfaceTrim] | null {
    if (isGeodesicCircleTrim(trim)) return splitGeodesicTrimAt(trim, t);
    // ADR-026 4c-X — a developed arc is cut as a sweep span too.
    if (isDevelopedArcTrim(trim)) return splitDevelopedTrimAt(trim, t);
    const uv = trim.uvCurve;
    if (uv.type === 'developed-arc' || uv.type === 'geodesic-circle') return null;
    if (trim.offset !== undefined && trim.offset !== 0) return null;
    const [uvA, uvB] = splitUVCurve(uv, t);
    const first: SurfaceTrim = { type: 'surface-trim', hostFaceId: trim.hostFaceId, uvCurve: uvA };
    const second: SurfaceTrim = { type: 'surface-trim', hostFaceId: trim.hostFaceId, uvCurve: uvB };
    const host = surfaceTrimHostCache(trim);
    if (host) {
        bindSurfaceTrimHost(first, host);
        bindSurfaceTrimHost(second, host);
    }
    return [first, second];
}

/**
 * The split of a freeform edge at the point of its curve nearest
 * `position`: the curve parameter there and the two pieces, `[0, t]`
 * then `[t, 1]`. Computed without touching the mesh, so `splitEdge` can
 * refuse before it mutates anything.
 *
 * `null` — the curve cannot be split: a developed-arc or offset trim, a
 * trim whose host cannot be evaluated, or a self-loop.
 * @internal
 */
export function splitCurveAt(
    he: HalfEdge,
    position: Vector3,
    mesh: HalfEdgeMesh,
): FreeformSplit | null {
    const curve = he.curve;
    if (he.twin && he.twin.vertex === he.vertex && isGeodesicCircleTrim(curve)) return splitGeodesicRingAt(he, curve, position, mesh);
    if (he.twin && he.twin.vertex === he.vertex && isDevelopedArcTrim(curve)) return splitDevelopedRingAt(he, curve, position, mesh);
    if (!he.twin || he.twin.vertex === he.vertex) return null;
    if (!isSplittableFreeformCurve(curve)) return null;
    const at = parametricCurveOf(curve, mesh);
    if (!at) return null;
    const inset = TOLERANCES.curveSplitParamInset;
    const t = Math.max(inset, Math.min(1 - inset, nearestOnCurve(at, position).t));
    const firstAtOrigin = curveWalksForward(at, he);
    if (isGeodesicCircleTrim(curve)) {
        // The new vertex goes ON the arc (its trims must end exactly on
        // their vertices, rule 15(c)), at the parameter the log map reads
        // for `position` — exact for a point on the circle (a crossing),
        // where the nearest-point search is not.
        const tg = geodesicParamOf(curve, position, mesh) ?? t;
        const te = Math.max(inset, Math.min(1 - inset, tg));
        const pieces = splitGeodesicTrimAt(curve, te);
        return pieces ? { t: te, first: pieces[0], second: pieces[1], firstAtOrigin, point: at(te) } : null;
    }
    if (isDevelopedArcTrim(curve)) {
        // ADR-026 4c-X — as the geodesic arc above: the new vertex ON the
        // arc, at the parameter the development reads for `position`.
        const td = developedParamOf(curve, position, mesh) ?? t;
        const te = Math.max(inset, Math.min(1 - inset, td));
        const pieces = splitDevelopedTrimAt(curve, te);
        return pieces ? { t: te, first: pieces[0], second: pieces[1], firstAtOrigin, point: at(te) } : null;
    }
    if (isBezierKind(curve)) {
        const [first, second] = splitBezierKindAt(curve, t, position);
        return { t, first, second, firstAtOrigin };
    }
    if (curve.type === 'surface-intersection') {
        // ADR-108 K7 — the chart is sliced at the node solved onto both
        // surfaces (ADR-106 Phase 5: the one way this curve is cut). A
        // `position` on both surfaces is that node (`slice` reads its
        // parameters off both); a position only near the curve is not, and
        // the new vertex goes at the solved node, since the curve must end
        // exactly on its vertices (rule 37).
        const impl = surfaceIntersectionImplOrNull();
        if (!impl) return null;
        const first = impl.slice(curve, 0, t, [null, position]);
        const second = impl.slice(curve, t, 1, [position, null]);
        if (!first || !second) return null;
        const [u, v] = second.nodes[0];
        const node = railPairPoint(second.surfaces[0], u, v);
        const scale = Math.max(railPairScale(curve.surfaces[0]), railPairScale(curve.surfaces[1]));
        const onCurve = node.distanceTo(position) <= TOLERANCES.railSurfaceIncidenceRel * scale;
        return { t, first, second, firstAtOrigin, ...(onCurve ? {} : { point: node }) };
    }
    if (curve.type === 'trim-rim') {
        // A row is cut in its own `(u, v)` curve, exactly; the
        // new vertex goes on the row (the edge must end on its vertices).
        const first = sliceRowEdge(curve, 0, t), second = sliceRowEdge(curve, t, 1);
        if (!first || !second) return null;
        const node = at(t);
        const scale = railPairScale(curve.host);
        const onCurve = node.distanceTo(position) <= TOLERANCES.railSurfaceIncidenceRel * scale;
        return { t, first, second, firstAtOrigin, ...(onCurve ? {} : { point: node }) };
    }
    if (curve.type === 'patch-intersection') {
        // ADR-108 K4 — sliced at the node solved onto both surfaces, the
        // new vertex there (the curve must end exactly on its vertices).
        const impl = patchIntersectionImplOrNull();
        if (!impl) return null;
        const first = impl.slice(curve, 0, t, [null, position]);
        const second = impl.slice(curve, t, 1, [position, null]);
        if (!first || !second) return null;
        const node = second.points[0];
        const onCurve = node.equals(position);
        return { t, first, second, firstAtOrigin, ...(onCurve ? {} : { point: node.clone() }) };
    }
    const pieces = splitSurfaceTrimAt(curve as SurfaceTrim, t);
    if (!pieces) return null;
    return { t, first: pieces[0], second: pieces[1], firstAtOrigin };
}

/** The geodesic trim's parameter at `position` by the log map (its `(u, v)`
 * read by the kernel's inverse), or `null`. */
function geodesicParamOf(trim: GeodesicCircleTrim, position: Vector3, mesh: HalfEdgeMesh): number | null {
    const impl = developedArcImplOrNull();
    const face = mesh.faces.get(trim.hostFaceId) ?? surfaceTrimHostCache(trim);
    const host = face && face.surface.kind === 'trimmed-rail' ? railHostOf(face) ?? face : face;
    if (!impl || !host) return null;
    const uv = projectPointToRuledUV(position, host);
    if (!uv) return null;
    return impl.geodesic.paramAt(trim, host, [uv.u, uv.v]);
}

/**
 * ADR-108 D7 — a geodesic RING (a self-loop) split at the point nearest
 * `position`: its vertex is at `t = 0`, so the two pieces are the sweep's
 * `[0, t]` and `[t, 1]`, and the half that walks the ring forward (the
 * side rule) runs from its vertex along the first. The ring becomes two
 * arcs between the old vertex and the new one.
 */
function splitGeodesicRingAt(he: HalfEdge, ring: GeodesicCircleTrim, position: Vector3, mesh: HalfEdgeMesh): FreeformSplit | null {
    if ((ring.offset ?? 0) !== 0) return null;
    const open = { ...ring, uvCurve: { ...ring.uvCurve } } as GeodesicCircleTrim;
    const host = surfaceTrimHostCache(ring);
    if (host) bindSurfaceTrimHost(open, host);
    // Evaluated as an arc of the same circle (the full sweep): closed, so
    // `nearestOnCurve` sees both ends at the vertex.
    const impl = developedArcImplOrNull();
    const face = mesh.faces.get(ring.hostFaceId) ?? host;
    const railHost = face && face.surface.kind === 'trimmed-rail' ? railHostOf(face) ?? face : face;
    if (!impl || !railHost) return null;
    const at: ParametricCurve = (t) => impl.developedArcPoints(ring, railHost, [t])[0];
    try {
        at(0);
    } catch {
        return null;
    }
    const inset = TOLERANCES.curveSplitParamInset;
    const t = Math.max(inset, Math.min(1 - inset, geodesicParamOf(ring, position, mesh) ?? nearestOnCurve(at, position).t));
    const forward = selfLoopTrimForward(he);
    if (forward === null) return null;
    const pieces = splitGeodesicTrimAt(open, t);
    return pieces ? { t, first: pieces[0], second: pieces[1], firstAtOrigin: forward, point: at(t) } : null;
}

/**
 * ADR-026 4c-X — a developed RING (a self-loop decal) split at the point
 * nearest `position`, as {@link splitGeodesicRingAt} splits a geodesic
 * one: two arcs of the circle between the old vertex and the new one,
 * the parameter read in the development.
 */
function splitDevelopedRingAt(he: HalfEdge, ring: DevelopedArcTrim, position: Vector3, mesh: HalfEdgeMesh): FreeformSplit | null {
    if ((ring.offset ?? 0) !== 0) return null;
    const impl = developedArcImplOrNull();
    const railHost = intrinsicHostOf(ring, mesh);
    if (!impl || !railHost) return null;
    const at: ParametricCurve = (t) => impl.developedArcPoints(ring, railHost, [t])[0];
    try {
        at(0);
    } catch {
        return null;
    }
    const inset = TOLERANCES.curveSplitParamInset;
    const t = Math.max(inset, Math.min(1 - inset, developedParamOf(ring, position, mesh) ?? nearestOnCurve(at, position).t));
    const forward = selfLoopTrimForward(he);
    if (forward === null) return null;
    const pieces = splitDevelopedTrimAt(ring, t);
    return pieces ? { t, first: pieces[0], second: pieces[1], firstAtOrigin: forward, point: at(t) } : null;
}

/**
 * Where `cutter` crosses the curve `at`: the curve bracketed chord by
 * chord with the same line × line / line × arc routines straight and arc
 * edges use (`segmentIntersection` is the mesh's own), then each crossing
 * found ON the curve ({@link cutCurveByChords}), with its parameter along
 * the cutter.
 * @internal
 */
function cutterHitsOnCurve(
cutter: Cutter,
at: ParametricCurve,
tol: number,
segmentIntersection: (p1: Vector3, p2: Vector3, p3: Vector3, p4: Vector3) => { point: Vector3; t1: number } | null,
): Array<{ point: Vector3; tCutter: number }> {
    const out: Array<{ point: Vector3; tCutter: number }> = [];
    if (cutter.type === 'line') {
        const dir = new Vector3().subVectors(cutter.end, cutter.start);
        const lenSq = dir.lengthSq();
        if (lenSq === 0) return out;
        const unit = dir.clone().divideScalar(Math.sqrt(lenSq));
        const across = new Vector3();
        const rel = new Vector3();
        const crossings = cutCurveByChords(
            at,
            (p, q) => {
                const r = segmentIntersection(cutter.start, cutter.end, p, q);
                return r ? [r.point] : [];
            },
            // Signed distance from the cutter's line, measured along the
            // part of the chord's direction that is across the cutter.
            (p, chordDir) => {
                across.copy(chordDir).addScaledVector(unit, -chordDir.dot(unit));
                return rel.subVectors(p, cutter.start).dot(across);
            },
        );
        for (const c of crossings) {
            const tCutter = rel.subVectors(c.point, cutter.start).dot(dir) / lenSq;
            if (tCutter < 0 || tCutter > 1) {
                // Past an end of the cutter by rounding: its end point
                // is the hit only if the curve really passes there.
                const end = tCutter < 0 ? cutter.start : cutter.end;
                if (c.point.distanceToSquared(end) > tol * tol) continue;
            }
            out.push({ point: c.point, tCutter: Math.max(0, Math.min(1, tCutter)) });
        }
        return out;
    }
    const arc = cutter.arc;
    const n = arc.normal.clone().normalize();
    const rel = new Vector3();
    const crossings = cutCurveByChords(
        at,
        (p, q) => intersectLineArc(p, q, arc).map((h) => h.point),
        // Signed distance from the cutter's circle, in its plane.
        (p) => {
            rel.subVectors(p, arc.center);
            rel.addScaledVector(n, -rel.dot(n));
            return rel.length() - arc.radius;
        },
    );
    for (const c of crossings) {
        // `intersectLineArc` only brackets crossings inside the cutter's
        // span, and `angleToParameter` clamps one that rounding moved
        // just past an end back onto it.
        const tCutter = angleToParameter(pointToArcAngle(arc, c.point), arc.startAngle, arc.sweepAngle);
        out.push({ point: c.point, tCutter });
    }
    return out;
}

/**
 * The point half-way ALONG a freeform edge (by arc length), or `null`
 * for a line or an arc (their callers have closed forms) and for a
 * curve that cannot be evaluated.
 * @internal
 */
export function halfEdgeCurveMidpoint(he: HalfEdge, mesh?: HalfEdgeMesh): Vector3 | null {
    if (!isFreeformCurve(he.curve)) return null;
    const key = midpointKey(he, mesh);
    const kept = key === null ? undefined : MIDPOINTS.get(key);
    if (kept) return kept.clone();
    const mid = measureCurveMidpoint(he, mesh);
    if (key !== null && mid) {
        MIDPOINTS.set(key, mid.clone());
        if (MIDPOINTS.size > MAX_MIDPOINTS) MIDPOINTS.delete(MIDPOINTS.keys().next().value as string);
    }
    return mid;
}

/**
 * {@link halfEdgeCurveMidpoint}'s answers for the curves whose evaluator
 * reads the curve's own value and nothing else (an intersection curve,
 * each of its points a Newton solve onto both surfaces; a Bézier), by that value
 * and the way the half-edge walks it. The spatial index puts every curved
 * edge's midpoint in its cells, and a copy of a mesh (a load, a Boolean's
 * operands, an edit's snapshot) makes new curves with the same numbers:
 * on NIST FTC 10 the copies' midpoints, 257 solves each, were 7 % of the
 * case.
 */
const MIDPOINTS = new Map<string, Vector3>();

/** The curves whose points are a function of the curve's own value alone. */
const SELF_CONTAINED: ReadonlySet<EdgeCurve['type']> = new Set<EdgeCurve['type']>([
    'patch-intersection', 'surface-intersection',
    'bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general',
]);

/** Midpoints {@link MIDPOINTS} keeps; the oldest goes first past this. */
const MAX_MIDPOINTS = 20_000;

/** The key of `he`'s midpoint in {@link MIDPOINTS}, or `null` when it is not kept. */
function midpointKey(he: HalfEdge, mesh?: HalfEdgeMesh): string | null {
    const c = he.curve;
    if (!SELF_CONTAINED.has(c.type)) return null;
    const at = parametricCurveOf(c, mesh);
    if (!at) return null;
    const digest = curveValueDigest(c);
    return digest === null ? null : `${c.type}:${curveWalksForward(at, he) ? 'f' : 'r'}:${digest}`;
}

function measureCurveMidpoint(he: HalfEdge, mesh?: HalfEdgeMesh): Vector3 | null {
    const pts = measuringPolyline(he, mesh);
    if (!pts) return null;
    const cumulative: number[] = [0];
    for (let i = 1; i < pts.length; i++) cumulative.push(cumulative[i - 1] + pts[i].distanceTo(pts[i - 1]));
    const half = cumulative[cumulative.length - 1] / 2;
    // A curve this module evaluates is read at the parameter the half
    // length falls at, so the point is ON the curve, not on a sample chord
    // (`measuringPolyline` samples it uniformly in its parameter).
    const at = parametricCurveOf(he.curve, mesh);
    const forward = at ? curveWalksForward(at, he) : true;
    for (let i = 1; i < pts.length; i++) {
        if (cumulative[i] < half) continue;
        const seg = cumulative[i] - cumulative[i - 1];
        const f = seg > 0 ? (half - cumulative[i - 1]) / seg : 0;
        if (at && pts.length === LENGTH_SAMPLES + 1) {
            const s = (i - 1 + f) / LENGTH_SAMPLES;
            return at(forward ? s : 1 - s);
        }
        return pts[i - 1].clone().lerp(pts[i], f);
    }
    return pts[pts.length - 1].clone();
}

/**
 * {@link cutterHitsOnCurve} for an edge: none when its curve cannot be
 * evaluated here.
 * @internal
 */
function cutterHitsOnEdge(
    cutter: Cutter,
    he: HalfEdge,
    mesh: HalfEdgeMesh,
    tol: number,
    segmentIntersection: (p1: Vector3, p2: Vector3, p3: Vector3, p4: Vector3) => { point: Vector3; t1: number } | null,
): Array<{ point: Vector3; tCutter: number }> {
    const at = parametricCurveOf(he.curve, mesh);
    return at ? cutterHitsOnCurve(cutter, at, tol, segmentIntersection) : [];
}

/** A trimmed-patch half-edge's trim cut at `p` (`splitEdge`), or `null`. */
function splitParamTrim(he: HalfEdge, p: Vector3): [ParametricTrimCurve, ParametricTrimCurve] | null {
    const fs = he.face?.surface;
    if (fs?.kind !== 'trimmed-patch') return null;
    const trim = usableTrim(he, fs.patch);
    return trim ? splitTrimAt(fs.patch, trim, p) : null;
}

/** Samples per edge when reading the angle an open curve turns about an axis. */
const TURN_SAMPLES = 32;

/**
 * The angle the half-edge `h` turns about the axis through `center` along
 * the unit `n`, read along its points; `null` when it lies in the plane
 * square to the axis through `center` (within `tol`) or passes through
 * the axis.
 */
function turnAbout(h: HalfEdge, center: Vector3, n: Vector3, tol: number): number | null {
    let pts: Vector3[];
    try {
        pts = sampleHalfEdgeAtParameters(h, Array.from({ length: TURN_SAMPLES + 1 }, (_, i) => i / TURN_SAMPLES));
    } catch {
        return null;
    }
    const e1 = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    e1.addScaledVector(n, -e1.dot(n)).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    let off = false, turn = 0, prev: number | null = null;
    for (const p of pts) {
        const d = p.clone().sub(center);
        const along = d.dot(n);
        if (Math.abs(along) > tol) off = true;
        d.addScaledVector(n, -along);
        if (d.length() <= tol) return null;
        const ang = libm.atan2(d.dot(e2), d.dot(e1));
        if (prev !== null) {
            let da = ang - prev;
            da -= 2 * Math.PI * Math.round(da / (2 * Math.PI));
            turn += da;
        }
        prev = ang;
    }
    return off ? turn : null;
}

/**
 * The sense a self-loop arc rail must walk when its wall's OTHER rim is
 * a chain of open arcs (the rim split where another body met it): the
 * chain's ends fix its angular direction (or, for ellipse arcs centered
 * on the axis, the angle they turn about it), and the two rims of a closed
 * band run opposite ways (an annulus unrolled). Without this, a hole
 * whose far rim a Union had split fell to the centroid rule, which reads
 * a blind hole's wall over its floor as a cylinder's wall under its cap
 * and turned the floor over (DeepCAD 0091-00917120). `null` when the
 * face is not a closed-band wall, or carries no coaxial open arc off the
 * rail's plane. Read by `EdgeTessellation`'s `wallPropagatedSense` once
 * this chunk has loaded.
 */
function openRimSense(face: Face, side: HalfEdge): boolean | null {
    const c = side.curve;
    if ((c.type !== 'arc' && c.type !== 'ellipse') || (!hasRails(face.surface) && face.surface.kind !== 'trimmed-rail')) return null;
    // An ellipse rail (an elliptic pocket's floor rim, its top rim split by
    // a cut) is read about its own plane's normal `U × V`, as its sweep is.
    const n = c.type === 'arc' ? c.normal : ellipseNormal(c)?.normalize();
    if (!n) return null;
    const tol = APPROXIMATION_REL * (c.type === 'arc' ? c.radius : Math.max(c.axisU.length(), c.axisV.length()));
    let travel = 0, steps = 0, h: HalfEdge | null = face.outerLoop;
    do {
        if (!h) return null;
        const a = h.curve;
        if (h !== side && a.type === 'arc' && h.twin && h.twin.vertex !== h.vertex) {
            // A coaxial open arc off the rail's plane; `s` (±1) turns its
            // sweep into one about `n`.
            const d = a.center.clone().sub(c.center), along = d.dot(n), s = a.normal.dot(n);
            if (Math.abs(along) > tol && d.addScaledVector(n, -along).length() <= tol && 1 - Math.abs(s) <= APPROXIMATION_REL) {
                travel += (conicWalksForward(h, a, h.twin.vertex.position, h.vertex.position) ? s : -s) * a.sweepAngle;
            }
        } else if (h !== side && a.type === 'ellipse' && h.twin && h.twin.vertex !== h.vertex) {
            // An open arc of a plane's section of the wall, centered on the
            // axis (DeepCAD 0051, two blind holes crossing): the angle it
            // turns about the axis, read along its points. (An ellipse off
            // the axis is not a section round this wall: an oblique one.)
            const d = a.center.clone().sub(c.center);
            if (d.addScaledVector(n, -d.dot(n)).length() <= tol) travel += turnAbout(h, c.center, n, tol) ?? 0;
        }
        h = h.next;
    } while (h !== face.outerLoop && ++steps < 4096);
    // Opposite to the other rim: forward walks `sweepAngle` about `n`.
    return Math.abs(travel) > ANGULAR_RESOLUTION ? Math.sign(c.sweepAngle) !== Math.sign(travel) : null;
}

/**
 * The implementation registered with the developed-arc chunk.
 * @internal
 */
export const CURVED_EDGE_OPS: CurvedEdgeOpsImpl = {
    nearestOnHalfEdgeCurve,
    nearestOnHalfEdgeCurveToRay,
    pointOnFreeformEdgeInterior,
    cutterHitsOnEdge,
    splitCurveAt,
    halfEdgeCurveMidpoint,
    halfEdgeCurveLength,
    splitParamTrim,
    openRimSense,
};
