/**
 * The darts of a vertex fan in a tangent frame, for the exact angular
 * order of `ExactAngularOrder.ts`. The fan
 * sorts of `HalfEdgeMesh` (`legacyTangentPlaneSortAndRelink`, the sector
 * placement of wires in `sectorCycleSortAndRelink`, and
 * `tryOpenBoundaryFanSort`) order darts by this, not by `Math.atan2` of
 * rounded projections.
 *
 * A straight dart's direction is the exact difference of its two stored
 * endpoints. A curved dart's is its computed outgoing tangent
 * (`outgoingEdgeDirection`), a vector of doubles taken as given: the
 * tangent has no exact form, but its order against the others is then
 * still decided exactly, so the sort is a consistent total order.
 *
 * The wires placed at a corner of a solid (`placeWiresAtSolidCorner`) are
 * ordered the same way, in the plane of the face they lie in.
 *
 * What stays a band, and why: whether a wire lies IN a face (its plane
 * within the planarity band, strictly inside the wedge by
 * `sinThetaDegeneracy`: `wireFaceSector`, `WedgeSide.wireInWedge`,
 * `CurvedFanSort`) is a tolerance on rounded or imported geometry, not a
 * sign; `CurvedFanSort` and `RadialAngles` read tangents and normals of
 * curved faces, which are computed approximations, and `RadialAngles`
 * ties faces that leave an edge tangent to each other on purpose
 * (`radialAngleTie`, ADR-110 D2).
 */
import type { Vector3 } from '../math/linear';
import {
    exactChord,
    exactOfVector,
    ExactPlaneFrame,
    type ExactDirection,
    type ProjectedDirection,
} from '../math/ExactAngularOrder';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { outgoingEdgeDirection } from './FanGeometry';

/**
 * The direction in which `edge` leaves `v`, exactly for a straight edge.
 * @internal
 */
export function exactDartDirection(mesh: HalfEdgeMesh, v: Vertex, edge: HalfEdge): ExactDirection {
    if (edge.curve.type === 'line' && edge.vertex !== v) return exactChord(v.position, edge.vertex.position);
    return exactOfVector(outgoingEdgeDirection(mesh, v, edge));
}

/**
 * The fan at `v` projected on the tangent frame `(tangentU, tangentV)`:
 * each dart's projection, computed once.
 * @internal
 */
export function fanProjector(
    mesh: HalfEdgeMesh,
    v: Vertex,
    tangentU: Vector3,
    tangentV: Vector3,
): (edge: HalfEdge) => ProjectedDirection {
    const frame = new ExactPlaneFrame(tangentU, tangentV);
    const memo = new Map<HalfEdge, ProjectedDirection>();
    return (edge) => {
        let p = memo.get(edge);
        if (!p) {
            p = frame.project(exactDartDirection(mesh, v, edge));
            memo.set(edge, p);
        }
        return p;
    };
}
