import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { projectPointToRuledUV } from './PointLocation';
import { isArc, isEllipse } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
import { projectToRailPair } from '../math/RailPairEval';

/**
 * Distance from `p` to the surface of a curved face with rails (`ruled`,
 * `developable-bezier`, the `trimmed-rail` such a face keeps by value once
 * its outline is cut, or a `host-patch` on one), or `null` when the
 * surface is not one of those or cannot be inverted at `p`. Read to tell
 * a straight segment lying on such a face (a ruling) from one through
 * space (a chord), by its midpoint. A `trimmed-rail` wall read `null`
 * here, so a chord across a fillet that had been split once was taken
 * into the wall and divided it off its surface (validator rule 21, fuzz
 * hunt bucket 20604ae0d6), where the same chord across the whole fillet
 * was a line.
 * @internal
 */
export function distanceToRailSurface(mesh: HalfEdgeMesh, face: Face, p: Vector3): number | null {
    let host: Face | undefined = face;
    if (host.surface.kind === 'host-patch') host = mesh.faces.get(host.surface.hostFaceId);
    if (!host) return null;
    if (host.surface.kind === 'trimmed-rail') {
        const d = projectToRailPair(host.surface.rails, p).dist;
        return Number.isFinite(d) ? d : null;
    }
    const pr = projectPointToRuledUV(p, host);
    return pr ? Math.sqrt(pr.distSq) : null;
}

/**
 * {@link distanceToRailSurface} at the middle of the wire `w`: a straight
 * one's midpoint, or a planar conic's (an arc or an ellipse drawn in a
 * plane, which lies on a curved wall only where the plane cuts the wall
 * along it). `null` for any other curve (a trim made on the surface) or a
 * surface that cannot be read there.
 * @internal
 */
export function wireMidOffRailSurface(mesh: HalfEdgeMesh, face: Face, w: HalfEdge): number | null {
    const c = w.curve;
    const mid = c.type === 'line'
        ? w.twin!.vertex.position.clone().add(w.vertex.position).multiplyScalar(0.5)
        : isArc(c) ? pointOnArc(c, 0.5) : isEllipse(c) ? pointOnEllipse(c, 0.5) : null;
    return mid ? distanceToRailSurface(mesh, face, mid) : null;
}
