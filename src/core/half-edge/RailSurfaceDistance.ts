import type { Vector3 } from 'three';
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { projectPointToRuledUV } from './PointLocation';

/**
 * Distance from `p` to the surface of a curved face with rails (`ruled`,
 * `developable-bezier`, or a `host-patch` on one), or `null` when the
 * surface is not one of those or cannot be inverted at `p`. Read to tell
 * a straight segment lying on such a face (a ruling) from one through
 * space (a chord), by its midpoint.
 * @internal
 */
export function distanceToRailSurface(mesh: HalfEdgeMesh, face: Face, p: Vector3): number | null {
    let host: Face | undefined = face;
    if (host.surface.kind === 'host-patch') host = mesh.faces.get(host.surface.hostFaceId);
    if (!host) return null;
    const pr = projectPointToRuledUV(p, host);
    return pr ? Math.sqrt(pr.distSq) : null;
}
