/**
 * A round rod's wall pushed in past its axis (decision 2026-12-23): the
 * wall's offset toward its axis shrinks the rod to nothing at its radius,
 * so a push that reaches the axis or goes past it is refused `too-far`,
 * its sentence naming the radius as the limit. The push stops short of
 * the axis: the rod is never removed.
 * @module
 */
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { patchOnCylinder } from '../half-edge/CylinderWallSweep';

/**
 * The rod whose wall `face` is, when pushing it by `distance` (negative:
 * in) goes past the farthest push that leaves a rod: `face` is a right
 * circular cylinder's wall (a `ruled` or `trimmed-rail` one, or a NURBS
 * patch recognized as one) facing away from its axis, and the push is
 * square to it. `radius` is the rod's; `limit`, the farthest push in, is
 * the radius less twice the approximation tolerance of it, so a push of
 * exactly `limit` leaves a rod and builds, and the rod is never removed.
 * Else `null`.
 * @internal
 */
export function rodPushedPastAxis(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3): { radius: number; limit: number } | null {
    if (!(distance < 0) || (shear && shear.lengthSq() > 0)) return null;
    const radius = rodRadius(mesh, face);
    if (radius === null) return null;
    const limit = radius * (1 - 2 * APPROXIMATION_REL);
    return -distance > limit ? { radius, limit } : null;
}

/** The radius of the cylinder `face` lies on when it faces away from its axis, else `null`. */
function rodRadius(mesh: HalfEdgeMesh, face: Face): number | null {
    const frame = faceFrame(mesh, face);
    if (frame) return frame.kind === 'cone' && Math.abs(frame.slope) <= APPROXIMATION_REL && frame.front === 1 && frame.radius > 0 ? frame.radius : null;
    const patch = patchOnCylinder(mesh, face);
    return patch?.outward ? patch.cylinder.radius : null;
}
