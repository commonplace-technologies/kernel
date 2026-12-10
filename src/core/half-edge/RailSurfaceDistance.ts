import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { projectPointToRuledUV } from './PointLocation';
import { isArc, isEllipse } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
import type { FaceSurface } from './FaceSurface';
import type { GridSurfaceValue } from '../math/GridSurface';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { railHostOf } from './RailHostView';
import { RESIDUAL_REL, scaleFor } from '../math/ScaleRelativeTolerance';

/** The grid surface of a face, as `gridSurfaceOfFace` reads it, without loading the grid code. */
function gridOf(s: FaceSurface): GridSurfaceValue | null {
    if (s.kind === 'trimmed-patch') return s.patch;
    return s.kind === 'tangent-developable' || s.kind === 'rational-bezier-bicubic-patch' || s.kind === 'nurbs-surface-bicubic' ? s : null;
}

/**
 * Distance from `p` to the surface of a curved face with rails (`ruled`,
 * `developable-bezier`, a `host-patch` on one, or a `trimmed-rail` face) or on a grid (a
 * rational Bézier or NURBS patch, a tangent developable, or a
 * `trimmed-patch` on one: a revolved torus or sphere), or `null` when the
 * surface is none of those, cannot be inverted at `p`, or its grid code
 * is not loaded. Read to tell a straight segment lying on such a face (a
 * ruling) from one through space (a chord), by its midpoint.
 * @internal
 */
export function distanceToRailSurface(mesh: HalfEdgeMesh, face: Face, p: Vector3): number | null {
    const grid = gridOf(face.surface);
    if (grid) {
        const impl = gridPatchImplOrNull();
        return impl ? impl.distance(grid, p, RESIDUAL_REL * scaleFor([p])) : null;
    }
    // A `trimmed-rail` face (a wall a draw has already cut) is read on its
    // rail view, as a ruled face is on its own rails.
    let host: Face | null | undefined = face;
    if (host.surface.kind === 'host-patch') host = mesh.faces.get(host.surface.hostFaceId);
    else if (host.surface.kind === 'trimmed-rail') host = railHostOf(host);
    if (!host) return null;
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
