/**
 * A round rod's wall pushed in past its axis (decision 2026-12-23): the
 * wall's offset toward its axis shrinks the rod to nothing at its radius,
 * so a push of the radius or more is refused `too-far`, its sentence
 * naming the radius as the limit, as a flat face pushed past the back of
 * its part is refused.
 * @module
 */
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { patchOnCylinder } from '../half-edge/CylinderWallSweep';

/**
 * The radius of the rod whose wall `face` is, when pushing it by
 * `distance` (negative: in) takes it to its axis or past it: `face` is a
 * right circular cylinder's wall (a `ruled` or `trimmed-rail` one, or a
 * NURBS patch recognized as one) facing away from its axis, and the push
 * is square to it. Else `null`. Within the approximation tolerance of the
 * radius.
 * @internal
 */
export function rodPushedPastAxis(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3): number | null {
    if (!(distance < 0) || (shear && shear.lengthSq() > 0)) return null;
    const radius = rodRadius(mesh, face);
    if (radius === null) return null;
    return -distance >= radius * (1 - APPROXIMATION_REL) ? radius : null;
}

/** The radius of the cylinder `face` lies on when it faces away from its axis, else `null`. */
function rodRadius(mesh: HalfEdgeMesh, face: Face): number | null {
    const frame = faceFrame(mesh, face);
    if (frame) return frame.kind === 'cone' && Math.abs(frame.slope) <= APPROXIMATION_REL && frame.front === 1 && frame.radius > 0 ? frame.radius : null;
    const patch = patchOnCylinder(mesh, face);
    return patch?.outward ? patch.cylinder.radius : null;
}
