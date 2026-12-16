/**
 * An imprint edge's curve with its ends put on the vertices it joins,
 * where they miss them by a hair: an arc or an ellipse onto its ends, a charted
 * intersection solved again between them (moved out of `Imprint.ts`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { ellipseFromArc, pointOnEllipse } from '../math/EllipseMath';
import { arcOntoVertices, ellipseOntoVertices } from './ArcOntoEnds';
import { curveEndTolerance } from './CurveEndChecks';
import { ellipseFitOntoVertices } from './EllipseOntoEnds';
import type { EdgeCurve, PatchIntersectionCurve, SurfaceIntersectionCurve } from './EdgeCurve';
import type { Vertex } from './HalfEdgeMesh';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { tolerateChartEndMiss } from './SplitVertexOffPatch';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { setVertexTolerance } from './ToleranceOps';

/**
 * `curve` with its ends put on the vertices it joins, where they miss them by a hair (`ArcOntoEnds`, `EllipseOntoEnds`, `chartOntoEnds`).
 * @internal
 */
export function arcOntoEnds(curve: EdgeCurve, vA: Vertex, vB: Vertex, reach = 0): EdgeCurve {
    if (curve.type === 'patch-intersection' || curve.type === 'surface-intersection') return tolerateChartEndMiss(chartOntoEnds(curve, vA, vB), vA, vB, reach);
    // An ellipse's ends turned along it onto the vertices, then fitted across it for what is left.
    if (curve.type === 'ellipse') return tolerateConicEndMiss(ellipseFitOntoVertices(ellipseOntoVertices(curve, vA.position, vB.position, reach), vA.position, vB.position), vA, vB, reach);
    return curve.type === 'arc' ? tolerateConicEndMiss(arcOntoVertices(curve, vA.position, vB.position, reach), vA, vB, reach) : curve;
}

/**
 * An arc or an ellipse put between `vA` and `vB` whose end still misses
 * its vertex once turned and fitted onto it: the vertex lies off the
 * conic, across it, where the imprint matched the conic's end to it
 * within `reach` (its band). A conic cannot reach a point off it, and the
 * vertex is a corner the other edges at it hold, so the miss, within
 * `reach`, becomes the vertex's tolerance (ADR-126 D8), as
 * `tolerateChartEndMiss` does for a charted edge. The verb fuzzer (fuzz
 * hunt 13ba2c012f): a cylinder wall 1e-6 off a box's side, its circle on
 * that side ending on the bottom edge 7e-7 from the box's corner, where
 * the imprint put it, past validator rule 31's band of 7e-9. Returns `curve`.
 */
function tolerateConicEndMiss(curve: EdgeCurve, vA: Vertex, vB: Vertex, reach: number): EdgeCurve {
    if (!(reach > 0) || vA === vB) return curve;
    const e = curve.type === 'ellipse' ? curve : curve.type === 'arc' ? ellipseFromArc(curve) : null;
    if (!e) return curve;
    const first = pointOnEllipse(e, 0), last = pointOnEllipse(e, 1);
    const forward = first.distanceToSquared(vA.position) + last.distanceToSquared(vB.position)
        <= first.distanceToSquared(vB.position) + last.distanceToSquared(vA.position);
    const pairs: Array<[Vertex, Vector3]> = forward ? [[vA, first], [vB, last]] : [[vB, first], [vA, last]];
    for (const [v, end] of pairs) {
        const miss = v.position.distanceTo(end);
        if (miss > curveEndTolerance([v.position, end]) && miss <= reach && miss > (v.tol ?? 0)) setVertexTolerance(v, miss);
    }
    return curve;
}

/**
 * A charted intersection edge (`patch-intersection`, `surface-intersection`)
 * whose solved ends missed the vertices it was put between, solved again
 * with its ends on them where they lie on both its surfaces (each kind's
 * `slice`); else as it was. Where the curve meets an edge tangentially the
 * crossing is found only to the square root of rounding (OCCT
 * `bcommon_simple` A2: a sphere's great circle tangent to a box's edge at
 * its corner, ~2e-8), and the vertex there is where both surfaces meet.
 */
function chartOntoEnds(curve: PatchIntersectionCurve | SurfaceIntersectionCurve, vA: Vertex, vB: Vertex): EdgeCurve {
    const ends = chartEnds(curve);
    if (!ends) return curve;
    const [first, last] = ends;
    const forward = first.distanceToSquared(vA.position) + last.distanceToSquared(vB.position)
        <= first.distanceToSquared(vB.position) + last.distanceToSquared(vA.position);
    const [p0, p1] = forward ? [vA.position, vB.position] : [vB.position, vA.position];
    if (first.equals(p0) && last.equals(p1)) return curve;
    const out = curve.type === 'patch-intersection'
        ? patchIntersectionImplOrNull()?.slice(curve, 0, 1, [p0, p1])
        : surfaceIntersectionImplOrNull()?.slice(curve, 0, 1, [p0, p1]);
    return out ?? curve;
}

/** A charted edge's two end points, `t = 0` first. */
function chartEnds(curve: PatchIntersectionCurve | SurfaceIntersectionCurve): [Vector3, Vector3] | null {
    if (curve.type === 'patch-intersection') return [curve.points[0], curve.points[curve.points.length - 1]];
    const pts = surfaceIntersectionImplOrNull()?.pointsAt(curve, [0, 1]);
    return pts && pts.length === 2 ? [pts[0], pts[1]] : null;
}
