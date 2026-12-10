/**
 * An imprint edge's curve with its ends put on the vertices it joins,
 * where they miss them by a hair: an arc or an ellipse onto its ends, a charted
 * intersection solved again between them (moved out of `Imprint.ts`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { arcOntoVertices, ellipseOntoVertices } from './ArcOntoEnds';
import { ellipseFitOntoVertices } from './EllipseOntoEnds';
import type { EdgeCurve, PatchIntersectionCurve, SurfaceIntersectionCurve } from './EdgeCurve';
import type { Vertex } from './HalfEdgeMesh';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { tolerateChartEndMiss } from './SplitVertexOffPatch';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';

/**
 * `curve` with its ends put on the vertices it joins, where they miss them by a hair (`ArcOntoEnds`, `EllipseOntoEnds`, `chartOntoEnds`).
 * @internal
 */
export function arcOntoEnds(curve: EdgeCurve, vA: Vertex, vB: Vertex, reach = 0): EdgeCurve {
    if (curve.type === 'patch-intersection' || curve.type === 'surface-intersection') return tolerateChartEndMiss(chartOntoEnds(curve, vA, vB), vA, vB, reach);
    // An ellipse's ends turned along it onto the vertices, then fitted across it for what is left.
    if (curve.type === 'ellipse') return ellipseFitOntoVertices(ellipseOntoVertices(curve, vA.position, vB.position, reach), vA.position, vB.position);
    return curve.type === 'arc' ? arcOntoVertices(curve, vA.position, vB.position, reach) : curve;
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
