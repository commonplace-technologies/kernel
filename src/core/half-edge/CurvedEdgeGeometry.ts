/**
 * The geometry of an edge whose curve is neither a line nor a circular
 * arc: the four Bezier kinds (`bezier-cubic`, `rational-bezier-cubic`,
 * `bezier-general`, `rational-bezier-general`) and the `surface-trim`.
 *
 * A line is its chord and an arc has closed forms (`ArcMath`), so the
 * kernel and the tools each grew an `if (arc) … else <chord>` fork, and
 * every other curved kind fell into the chord branch: split as if
 * straight, measured as its chord, cut where its chord is cut, sorted
 * round a vertex by its chord. This module is the one place those sites
 * read such an edge's true curve from:
 *
 *  - {@link parametricCurveOf} — the curve as a function of its own
 *    parameter, or `null` when it cannot be evaluated here;
 *  - {@link nearestOnCurve} / {@link nearestOnHalfEdgeCurve} — closest
 *    point (the on-edge tests);
 *  - {@link cutCurveByChords} — where a line or arc cutter crosses it;
 *  - {@link splitCurveAt} — the two pieces of a split (de Casteljau for
 *    the Bezier kinds, the `(u, v)` curve for a trim);
 *  - {@link curveTangentLeaving} — the end tangent (the fan sort);
 *  - {@link halfEdgeCurveLength} / {@link halfEdgeCurveMidpoint} — length
 *    and arc-length midpoint (readouts, snaps).
 *
 * What it does NOT evaluate: a `developed-arc` trim (the decal circle has
 * its own lazy evaluator and is not split — ADR-026 4c-X), a trim with a
 * normal offset, and a trim whose host is missing or has no rails. Those
 * return `null` and the callers skip or refuse; none of them falls back
 * to the chord.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ParametricTrimCurve } from './ParametricTrim';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import { isBezierKind } from './EdgeCurve';
import { surfaceTrimPointsAt, tessellateHalfEdge } from './EdgeTessellation';
import { developedArcImplOrNull } from './DevelopedArcCore';
import type { Cutter } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { surfaceIntersectionNodePoints } from './SurfaceIntersectionCore';
import { ellipseDerivative, ellipseLength, pointOnEllipse } from '../math/EllipseMath';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';
import { isIntersection } from './CurveCarrier';

/**
 * A curve as a function of its own parameter `t ∈ [0, 1]`.
 * @internal
 */
export type ParametricCurve = (t: number) => Vector3;

// The Bézier kinds and their guard live with the curve types (carriers K2);
// re-exported for this module's importers.
export { isBezierKind, type BezierKindCurve } from './EdgeCurve';

/**
 * Is `c` a curve that is neither a line nor a circular arc — the kinds
 * this module exists for?
 * @internal
 */
export function isFreeformCurve(c: EdgeCurve): boolean {
    // ADR-107 — an ellipse is a conic like the arc: its callers have
    // closed forms (`EllipseMath`), so it is not freeform.
    return c.type !== 'line' && c.type !== 'arc' && c.type !== 'ellipse';
}

/**
 * Can `splitCurveAt` split this curve? Lines and arcs are split by
 * `splitEdge` itself; this answers for the freeform kinds: every Bezier
 * kind, an open `uv-line` / `uv-arc` trim with no normal offset, a
 * geodesic or developed arc or ring on the wall (a sweep span, ADR-108
 * D7 and ADR-026 4c-X), and the
 * `surface-intersection` curve two surfaces share (its chart is sliced at
 * a node solved onto both, ADR-108 K7 / ADR-106 Phase 5).
 * @internal
 */
export function isSplittableFreeformCurve(curve: EdgeCurve): boolean {
    if (isBezierKind(curve)) return true;
    if (isIntersection(curve)) return true;
    // A row edge on a `uv-line` or `uv-arc` is cut in its `(u, v)` curve.
    if (curve.type === 'trim-rim') return curve.uvCurve.type !== 'developed-arc';
    if (curve.type !== 'surface-trim') return false;
    // ADR-108 D7 — a geodesic arc or ring is split as a sweep span, and
    // (ADR-026 4c-X) a developed arc or ring likewise.
    return curve.offset === undefined || curve.offset === 0;
}

// ─── The lazy half (CurvedEdgeOps.ts) ───────────────────────────────

/**
 * What `CurvedEdgeOps.ts` provides once loaded.
 * @internal
 */
export interface CurvedEdgeOpsImpl {
    nearestOnHalfEdgeCurve(he: HalfEdge, p: Vector3, mesh?: HalfEdgeMesh): { t: number; s: number; point: Vector3; distance: number } | null;
    nearestOnHalfEdgeCurveToRay(he: HalfEdge, rayOrigin: Vector3, rayDirection: Vector3, mesh?: HalfEdgeMesh): { t: number; point: Vector3 } | null;
    pointOnFreeformEdgeInterior(he: HalfEdge, p: Vector3, tol: number, mesh?: HalfEdgeMesh): { t: number; point: Vector3; distance: number } | null | false;
    cutterHitsOnEdge(
        cutter: Cutter,
        he: HalfEdge,
        mesh: HalfEdgeMesh,
        tol: number,
        segmentIntersection: (p1: Vector3, p2: Vector3, p3: Vector3, p4: Vector3) => { point: Vector3; t1: number } | null,
    ): Array<{ point: Vector3; tCutter: number }>;
    halfEdgeCurveLength(he: HalfEdge, mesh?: HalfEdgeMesh): number;
    halfEdgeCurveMidpoint(he: HalfEdge, mesh?: HalfEdgeMesh): Vector3 | null;
    splitCurveAt(he: HalfEdge, position: Vector3, mesh: HalfEdgeMesh): FreeformSplit | null;
    /** `he`'s usable trim cut where `p` is, its run up to `p` first (`splitTrimAt`), or `null`. */
    splitParamTrim(he: HalfEdge, p: Vector3): [ParametricTrimCurve, ParametricTrimCurve] | null;
    /** A self-loop rail's sense off its wall's far rim split into open arcs, or `null`. */
    openRimSense(face: Face, side: HalfEdge): boolean | null;
}

/**
 * A freeform curve cut in two at parameter `t`: `first` spans `[0, t]` and
 * `second` `[t, 1]`. `point`, when given, is where the cut is on the
 * curve, and the new vertex goes there rather than at the position asked
 * for (the curve two surfaces share must end exactly on its vertices).
 * @internal
 */
export interface FreeformSplit {
    t: number;
    first: EdgeCurve;
    second: EdgeCurve;
    firstAtOrigin: boolean;
    point?: Vector3;
}

/**
 * The lazy half, or `null` while it loads (the load is started). It rides
 * in the developed-arc chunk; `await loadDevelopedArcEvaluator()` to be
 * sure of it.
 * @internal
 */
export function curvedEdgeOpsOrNull(): CurvedEdgeOpsImpl | null {
    return developedArcImplOrNull()?.curvedEdge ?? null;
}

/**
 * The point of `he`'s freeform curve closest to `p`. `t` is the curve's
 * own parameter; `s` is the fraction walked from the half-edge's origin.
 * `null` when the curve is a line or an arc, cannot be evaluated, or the
 * lazy half has not loaded.
 * @internal
 */
export function nearestOnHalfEdgeCurve(
    he: HalfEdge,
    p: Vector3,
    mesh?: HalfEdgeMesh,
): { t: number; s: number; point: Vector3; distance: number } | null {
    return curvedEdgeOpsOrNull()?.nearestOnHalfEdgeCurve(he, p, mesh) ?? null;
}

/**
 * The point of `he`'s freeform curve closest to a ray, or `null` (as
 * {@link nearestOnHalfEdgeCurve}).
 * @internal
 */
export function nearestOnHalfEdgeCurveToRay(
    he: HalfEdge,
    rayOrigin: Vector3,
    rayDirection: Vector3,
    mesh?: HalfEdgeMesh,
): { t: number; point: Vector3 } | null {
    return curvedEdgeOpsOrNull()?.nearestOnHalfEdgeCurveToRay(he, rayOrigin, rayDirection, mesh) ?? null;
}

/**
 * Is `p` on the interior of `he`'s freeform curve? `null` when the curve
 * cannot be evaluated or the lazy half has not loaded: the caller skips
 * the edge rather than test a chord.
 * @internal
 */
export function pointOnFreeformEdgeInterior(
    he: HalfEdge,
    p: Vector3,
    tol: number,
    mesh?: HalfEdgeMesh,
): { t: number; point: Vector3; distance: number } | null | false {
    const ops = curvedEdgeOpsOrNull();
    return ops ? ops.pointOnFreeformEdgeInterior(he, p, tol, mesh) : null;
}

/**
 * The split of a freeform edge at the point of its curve nearest
 * `position` (see `CurvedEdgeOps`), or `null`: the curve cannot be split,
 * or the lazy half has not loaded.
 * @internal
 */
export function splitCurveAt(
    he: HalfEdge,
    position: Vector3,
    mesh: HalfEdgeMesh,
): FreeformSplit | null {
    return curvedEdgeOpsOrNull()?.splitCurveAt(he, position, mesh) ?? null;
}

// ─── Tangent ────────────────────────────────────────────────────────

/** Parameter step of the trim's finite-difference end tangent. */
const TRIM_TANGENT_STEP = 1 / 1024;

/**
 * The direction in which a freeform curve leaves its end at `from`: not
 * normalized, and `null` when the curve is a line or an arc, cannot be
 * evaluated, or is degenerate there (the caller falls back to the chord).
 *
 * A Bezier of any kind leaves `P₀` toward the first control point that
 * is not `P₀` (the weights of a rational curve scale that derivative,
 * they do not turn it). A trim is differenced on its host.
 * @internal
 */
export function curveTangentLeaving(curve: EdgeCurve, from: Vector3, mesh?: HalfEdgeMesh): Vector3 | null {
    if (curve.type === 'ellipse') {
        // ADR-107 — the exact end tangent, `±P′(t)`.
        const atStart = pointOnEllipse(curve, 0).distanceToSquared(from) <= pointOnEllipse(curve, 1).distanceToSquared(from);
        const d = atStart ? ellipseDerivative(curve, 0) : ellipseDerivative(curve, 1).negate();
        return d.lengthSq() > 0 ? d : null;
    }
    if (isBezierKind(curve)) {
        const c = curve.controls;
        const n = c.length - 1;
        const atStart = c[0].distanceToSquared(from) <= c[n].distanceToSquared(from);
        const scaleSq = c[0].distanceToSquared(c[n]);
        for (let k = 1; k <= n; k++) {
            const end = atStart ? c[0] : c[n];
            const next = atStart ? c[k] : c[n - k];
            const step = new Vector3().subVectors(next, end);
            if (step.lengthSq() > TOLERANCES.zeroVectorLength * TOLERANCES.zeroVectorLength * Math.max(1, scaleSq)) {
                return step;
            }
        }
        return null;
    }
    if (curve.type !== 'surface-trim' || !mesh) return null;
    const pts = surfaceTrimPointsAt(curve, mesh, [0, 1, TRIM_TANGENT_STEP, 1 - TRIM_TANGENT_STEP]);
    if (!pts) return null;
    const atStart = pts[0].distanceToSquared(from) <= pts[1].distanceToSquared(from);
    const step = atStart ? pts[2].sub(pts[0]) : pts[3].sub(pts[1]);
    return step.lengthSq() > 0 ? step : null;
}

/**
 * The direction in which a chart curve (`surface-intersection`,
 * `patch-intersection`) leaves its end at `from`: the step to the first
 * node away from that end, not normalized; `null` for any other kind or
 * when every node sits at the end.
 *
 * ADR-106 — the chart's nodes are on the curve. A node at the end itself
 * is skipped: a curve cut where it crosses a closed band's seam ends with
 * the crossing twice (`u = 1` and `u = 0`, one point), and the step
 * between the two is rounding noise pointing anywhere (NIST CTC 04).
 * So is a node within the end snap of it (relative to the chart's reach).
 * @internal
 */
export function chartStepLeaving(curve: EdgeCurve, from: Vector3): Vector3 | null {
    if (curve.type !== 'surface-intersection' && curve.type !== 'patch-intersection') return null;
    const pts = curve.type === 'surface-intersection' ? surfaceIntersectionNodePoints(curve) : curve.points;
    const n = pts.length;
    if (n < 2) return null;
    const atStart = pts[0].distanceToSquared(from) <= pts[n - 1].distanceToSquared(from);
    const end = atStart ? pts[0] : pts[n - 1];
    // A node within the end snap of the end, relative to the chart's own
    // reach, is a copy of the end: a loop split where it passes one point
    // twice ends at the two passes' mean, a hair off the node it was cut
    // at (OCCT ZE8), and that hair points anywhere.
    let reach = 0;
    for (const p of pts) reach = Math.max(reach, p.distanceTo(end));
    const zero = Math.max(ZERO_LENGTH_REL * Math.max(Math.abs(end.x), Math.abs(end.y), Math.abs(end.z)), TOLERANCES.imprintEndSnapRel * reach);
    for (let k = 1; k < n; k++) {
        const step = (atStart ? pts[k] : pts[n - 1 - k]).clone().sub(end);
        if (step.lengthSq() > zero * zero) return step;
    }
    return null;
}

// ─── Length and midpoint ────────────────────────────────────────────

/**
 * The length of `he` ALONG ITS CURVE: the chord for a line, `r·|sweep|`
 * for an arc, and for every other kind a dense chord sum of the curve
 * (`CurvedEdgeOps.halfEdgeCurveLength`). Until the lazy half has loaded,
 * the sum of the edge's render tessellation, which follows the curve to
 * the render tolerance. A curve that cannot be resolved at all (a trim
 * with no mesh and no host bound) reads as its chord.
 * @internal
 */
export function halfEdgeCurveLength(he: HalfEdge, mesh?: HalfEdgeMesh): number {
    if (!he.twin) return 0;
    const curve = he.curve;
    if (curve.type === 'arc') return curve.radius * Math.abs(curve.sweepAngle);
    // ADR-107 — an elliptic integral, by quadrature (no closed form).
    if (curve.type === 'ellipse') return ellipseLength(curve);
    if (curve.type !== 'line') {
        const ops = curvedEdgeOpsOrNull();
        if (ops) return ops.halfEdgeCurveLength(he, mesh);
        const pts = edgeDrawPolyline(he, mesh);
        let length = 0;
        for (let i = 1; i < pts.length; i++) length += pts[i].distanceTo(pts[i - 1]);
        return length;
    }
    return he.twin.vertex.position.distanceTo(he.vertex.position);
}

/**
 * The point half-way ALONG a freeform edge (by arc length), or `null` for
 * a line or an arc (their callers have closed forms), for a curve that
 * cannot be evaluated, and until the lazy half has loaded: it serves the
 * midpoint snap, which needs the lazy half's nearest point anyway.
 * @internal
 */
export function halfEdgeCurveMidpoint(he: HalfEdge, mesh?: HalfEdgeMesh): Vector3 | null {
    return curvedEdgeOpsOrNull()?.halfEdgeCurveMidpoint(he, mesh) ?? null;
}

/**
 * The polyline a freeform edge is tested and drawn with, origin to
 * destination, or `null` when the edge is a line or an arc or its curve
 * cannot be resolved (never the chord in its place).
 * @internal
 */
export function freeformEdgePolyline(
    he: HalfEdge,
    mesh?: HalfEdgeMesh,
    maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION,
): Vector3[] | null {
    if (!he.twin || !isFreeformCurve(he.curve)) return null;
    if (he.curve.type === 'surface-trim' && !mesh) return null;
    try {
        const pts = tessellateHalfEdge(he, maxDeviation, mesh);
        // An open trim that did not resolve comes back as its two ends.
        if (he.curve.type === 'surface-trim' && pts.length <= 2) return null;
        return pts;
    } catch {
        return null;
    }
}

/**
 * The polyline ANY edge is drawn, picked and indexed along, origin to
 * destination: its two ends for a line, its tessellation for an arc,
 * {@link freeformEdgePolyline} for a Bezier or a trim. A curve that
 * cannot be resolved (a trim with no mesh, or whose host is gone) comes
 * back as its two ends, the only points of it there are.
 *
 * The one reading for everything that shows or tests an edge by its
 * shape and is not the edge overlay itself: selection highlights,
 * instance outlines, screen-space picks, the marquee, the spatial index.
 * @internal
 */
export function edgeDrawPolyline(
    he: HalfEdge,
    mesh?: HalfEdgeMesh,
    maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION,
): Vector3[] {
    const dest = he.vertex.position;
    const origin = he.twin ? he.twin.vertex.position : dest;
    const ends = () => [origin.clone(), dest.clone()];
    if (!he.twin || he.curve.type === 'line') return ends();
    if (he.curve.type === 'arc' || he.curve.type === 'ellipse') {
        const pts = tessellateHalfEdge(he, maxDeviation);
        return pts.length >= 2 ? pts : ends();
    }
    return freeformEdgePolyline(he, mesh, maxDeviation) ?? ends();
}

/**
 * An arc's unit tangent at `from`, turned toward its center by the angle
 * it turns over a step of `ANGULAR_RESOLUTION` × the point's own scale:
 * the direction of the chord to a point that close. Edges leaving a
 * vertex along one line (a circle touching a rim from inside, OCCT J1)
 * then sort by how they bend, which is how they part; any other two
 * directions differ by far more than the bend.
 * @internal
 */
export function bentTowardCenter(tan: Vector3, arc: ArcCurve, from: Vector3): Vector3 {
    const t = tan.clone().normalize();
    const step = ANGULAR_RESOLUTION * Math.max(1, Math.abs(from.x), Math.abs(from.y), Math.abs(from.z));
    const toCenter = arc.center.clone().sub(from);
    const r2 = toCenter.lengthSq();
    if (!(r2 > 0)) return t;
    return t.addScaledVector(toCenter, step / (2 * r2));
}
