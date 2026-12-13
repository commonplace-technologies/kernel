/**
 * A face loop's vector area with its curves in, for `extrudeFace`'s
 * direction when the loop's corners alone enclose next to nothing
 * (fuzz hunt bucket 9288e9a557: a thin band on a cylinder).
 */
import { Vector3 } from '../math/linear';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { isArc } from './EdgeCurve';
import { isBezierKind } from './CurvedEdgeGeometry';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import type { HalfEdge } from './HalfEdgeMesh';

/** Points per arc or ellipse edge when a loop's normal is read from its points (ends included). */
const LOOP_NORMAL_CONIC_SAMPLES = 9;

/**
 * Newell's method over a loop's points with its curves in: each edge's start
 * corner, an arc's or ellipse's interior samples, a Bézier's interior control
 * points. That is the loop's vector area (`2·A·n̂` for a flat loop), or null
 * when its length is under `RESOLUTION_REL · L²` (`L` the points' diagonal): a loop no
 * wider than the resolution anywhere, or a closed band whose two rims cancel.
 * @internal
 */
export function curvedLoopVectorArea(edges: HalfEdge[]): Vector3 | null {
    const pts: Vector3[] = [];
    for (const be of edges) {
        const from = be.twin!.vertex.position;
        pts.push(from);
        if (isArc(be.curve) || be.curve.type === 'ellipse') {
            pts.push(...sampleHalfEdgeUniform(be, LOOP_NORMAL_CONIC_SAMPLES).slice(1, -1));
        } else if (isBezierKind(be.curve)) {
            const c = be.curve.controls;
            const forward = c[0].distanceToSquared(from) <= c[0].distanceToSquared(be.vertex.position);
            const inner = c.slice(1, -1);
            pts.push(...(forward ? inner : inner.reverse()));
        }
    }
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
    }
    const l = scaleFor(pts);
    return n.length() > RESOLUTION_REL * l * l ? n : null;
}
