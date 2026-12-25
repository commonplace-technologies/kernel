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
import { sampleHalfEdgeUniform, selfLoopArcForward } from './EdgeTessellation';
import { ellipseNormal } from '../math/EllipseMath';
import { isUnitLengthNormal } from './FaceDetection';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

/** Points per arc or ellipse edge when a loop's normal is read from its points (ends included). */
const LOOP_NORMAL_CONIC_SAMPLES = 9;

/**
 * Newell's method over a loop's points with its curves in: each edge's start
 * corner, an arc's or ellipse's interior samples, a Bézier's interior control
 * points. That is the loop's vector area (`2·A·n̂` for a flat loop), or null
 * when its length is under `RESOLUTION_REL · L²` (`L` the points' diagonal): a loop no
 * wider than the resolution anywhere, or a closed band whose two rims cancel.
 */
function curvedLoopVectorArea(edges: HalfEdge[]): Vector3 | null {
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

/**
 * The direction `extrudeFace` moves a face loop along (see
 * `extrudeFaceNormal`): its corners by Newell's method, else the loop with
 * its curves in, else an arc's plane, else the Bézier control points.
 * @internal
 */
export function loopExtrudeNormal(mesh: HalfEdgeMesh, verts: Vertex[], edges: HalfEdge[]): Vector3 {
    let normal = mesh.computePathNormal(verts);
    // Unit or not (ADR-083 Note S): `computePathNormal` returns the raw
    // sub-floor Newell vector for a degenerate loop, which on a large
    // loop is far above 1e-12.
    if (!isUnitLengthNormal(normal.lengthSq()) && edges.length > 2) {
        // Corners that enclose next to nothing on a loop of three or more
        // edges: read the loop with its curves in before trusting an arc's
        // plane. A thin band on a cylinder (two arc rails a hair apart, two
        // short rulings) holds its arcs' plane normal IN the band: moving the
        // cap along it slid the band along itself and left the walls on its
        // rulings with no area. The band's own vector area names its side.
        const n = curvedLoopVectorArea(edges);
        if (n) normal = n.normalize();
        // Still nothing, and not a closed band (whose seam runs along it
        // both ways): a loop no wider than the resolution anywhere. An arc's
        // plane normal lies in such a strip along its short sides (a fillet's
        // ellipse and its copy 3e-11 apart), and the walls on those sides
        // came out with no area (bucket 9288e9a557): it has no side to move.
        else if (!edges.some((be) => be.twin && edges.includes(be.twin))) return new Vector3();
    }
    if (!isUnitLengthNormal(normal.lengthSq())) {
        // Digon/monogon fallback: use an arc edge's plane normal
        // on the outer loop (an ellipse's `U × V`, ADR-107: the same
        // convention, since `U = r·refAxis`, `V = r·(normal × refAxis)`).
        for (const be of edges) {
            if (isArc(be.curve)) {
                normal = be.curve.normal.clone().normalize();
                break;
            }
            if (be.curve.type === 'ellipse') {
                const n = ellipseNormal(be.curve);
                if (n) { normal = n; break; }
            }
        }
        // Curve sense: a whole conic (a monogon disc) is wound the way its
        // half walks it, so the loop's own winding names its side.
        const only = edges.length === 1 ? edges[0] : null;
        if (only && only.twin?.vertex === only.vertex && (only.curve.type === 'arc' || only.curve.type === 'ellipse')) {
            const turns = (only.curve.sweepAngle < 0 ? -1 : 1) * (selfLoopArcForward(only) ? 1 : -1);
            if (turns < 0) normal.negate();
        }
    }
    // Only a loop with a Bézier edge: a loop of straight edges has no control points to add, and its corners
    // already failed the scale-relative floor above. Normalizing their sub-floor vector anyway gave a strip
    // 1e-12 wide a direction, and the extrusion laid its two long walls 1e-12 apart (rule 36, bucket 557c95a16b).
    if (!isUnitLengthNormal(normal.lengthSq()) && edges.some((be) => isBezierKind(be.curve))) {
        // A loop of two or three corners in a line closed by Bézier edges (an imported flat face bounded by
        // B-spline curves): a planar curve's control points lie in its plane, so the loop through them names it.
        const pts: Vector3[] = [];
        for (const be of edges) {
            const from = be.twin!.vertex.position;
            pts.push(from);
            if (!isBezierKind(be.curve)) continue;
            const c = be.curve.controls;
            const forward = c[0].distanceToSquared(from) <= c[0].distanceToSquared(be.vertex.position);
            const inner = c.slice(1, -1);
            pts.push(...(forward ? inner : inner.reverse()));
        }
        const n = new Vector3();
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y);
        }
        if (n.lengthSq() > 0) normal = n.normalize();
    }
    return normal;
}
