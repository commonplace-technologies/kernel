/**
 * MeshEdgePick — picking the edge at a point.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { CHECK_LOCAL_READS, halfEdgesNearBox } from './LocalReach';
import { Vector3, Line3 } from '../math/linear';
import { closestPointOnLine } from '../math/PinnedThreeMath';
import { toVector3, type Vec3Like, type Vec3Out } from '../math/Vec3Like';
import { isArc } from './EdgeCurve';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestOnHalfEdgeCurve } from './CurvedEdgeGeometry';
import { isFirstHalfOfPair } from './CanonicalHalfEdge';
import type { HalfEdgeMesh, HalfEdge } from './HalfEdgeMesh';

/** @internal */
export function findEdgeAtPoint(mesh: HalfEdgeMesh, pointIn: Vec3Like, tolerance: number = 0.1): HalfEdge | null {
    const point = toVector3(pointIn);
    // The edges near the point, through the spatial index, in the
    // mesh's order (`LocalReach.ts`); every edge when it cannot say.
    const near = tolerance >= 0 && Number.isFinite(tolerance)
        ? halfEdgesNearBox(mesh, point.clone().subScalar(tolerance), point.clone().addScalar(tolerance))
        : null;
    const found = edgeAtPointAmong(mesh, near ?? mesh.halfEdges.values(), point, tolerance);
    if (near && CHECK_LOCAL_READS) {
        const whole = edgeAtPointAmong(mesh, mesh.halfEdges.values(), point, tolerance);
        if (whole !== found) throw new Error(`findEdgeAtPoint: the local read found ${found?.id ?? 'none'}, the whole mesh ${whole?.id ?? 'none'}`);
    }
    return found;
}

/** @internal */
export function edgeAtPointAmong(mesh: HalfEdgeMesh, edges: Iterable<HalfEdge>, point: Vector3, tolerance: number): HalfEdge | null {
    const line = new Line3();
    const closest = new Vector3();
    let minDistSq = tolerance * tolerance;
    let foundEdge: HalfEdge | null = null;

    // Which half is returned is observable — insertion order, not ids.
    const seenPairs = new Set<HalfEdge>();
    for (const edge of edges) {
        if (!isFirstHalfOfPair(edge, seenPairs)) continue;

        const start = edge.twin ? edge.twin.vertex.position : null;
        const end = edge.vertex.position;
        if (!start) continue;

        let distSq: number;
        if (edge.curve.type === 'line') {
            line.start.copy(start);
            line.end.copy(end);
            closestPointOnLine(line, point, true, closest);
            distSq = closest.distanceToSquared(point);
        } else {
            // A curved edge is found where its CURVE is. A point on
            // its chord is not on it, and the caller splits what mesh
            // returns.
            const d = distanceToCurvedEdge(mesh, edge, point);
            if (d === null) continue;
            distSq = d * d;
        }

        if (distSq < minDistSq) {
            minDistSq = distSq;
            foundEdge = edge;
        }
    }
    return foundEdge;
}

/**
 * Distance from `point` to a CURVED edge's own curve: closed form for
 * an arc, the nearest point of the curve for a Bezier or a trim.
 * `null` when the curve cannot be evaluated (a developed-circle ring,
 * a trim whose host is gone): the edge is then not offered at all,
 * never tested as its chord. `splitEdge` could not split it either.
 *
 * @internal
 */
export function distanceToCurvedEdge(mesh: HalfEdgeMesh, edge: HalfEdge, point: Vector3): number | null {
    if (isArc(edge.curve)) return nearestPointOnArc(edge.curve, point).distance;
    if (edge.curve.type === 'ellipse') return nearestPointOnEllipse(edge.curve, point).distance;
    const near = nearestOnHalfEdgeCurve(edge, point, mesh);
    return near ? near.distance : null;
}

/**
 * The point of `edge` nearest `point`, on its true curve: the segment
 * for a line, the arc or ellipse itself, the nearest point of a Bezier
 * or a trim. `null` when the curve cannot be evaluated (as
 * {@link findEdgeAtPoint} skips such an edge).
 *
 * A caller that splits an edge found NEAR a point (within
 * `findEdgeAtPoint`'s tolerance) splits it here: `splitEdge` cuts an
 * arc or ellipse at the point's angle and puts the new vertex at the
 * point given, so a point off the curve left the sub-arcs' ends off
 * their vertex (found by the tool fuzzer, `offset-disc-and-chord-arc-gap`).
 *
 * @internal
 */
export function nearestPointOnEdge(mesh: HalfEdgeMesh, edge: HalfEdge, pointIn: Vec3Like): Vec3Out | null {
    const point = toVector3(pointIn);
    if (!edge.twin) return null;
    if (edge.curve.type === 'line') {
        const line = new Line3(edge.twin.vertex.position.clone(), edge.vertex.position.clone());
        return closestPointOnLine(line, point, true, new Vector3());
    }
    if (isArc(edge.curve)) return nearestPointOnArc(edge.curve, point).point;
    if (edge.curve.type === 'ellipse') return nearestPointOnEllipse(edge.curve, point).point;
    return nearestOnHalfEdgeCurve(edge, point, mesh)?.point ?? null;
}
