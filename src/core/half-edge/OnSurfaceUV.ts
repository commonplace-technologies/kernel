/**
 * The ruled inversion with its distance checked, for the
 * sub-region push (`SubRegionExtrude.ts`).
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceOuterScale } from './PointLocation';
import { TRIM_ON_SURFACE_REL } from '../math/tolerances/halfEdge';

/**
 * `p`'s `(u, v)` on `face`, or `null` when the nearest surface point is
 * further than {@link TRIM_ON_SURFACE_REL} of the face's extent: the
 * inversion's `distSq` was unchecked, and a corner off the surface aimed
 * the wall-depth ray along a normal of somewhere else.
 * @internal
 */
export function onSurfaceUV(host: HalfEdgeMesh, face: Face, p: Vector3): { u: number; v: number } | null {
    const uv = host.projectPointToRuledUV(p, face);
    if (!uv) return null;
    const band = TRIM_ON_SURFACE_REL * faceOuterScale(host, face);
    return uv.distSq <= band * band ? uv : null;
}
