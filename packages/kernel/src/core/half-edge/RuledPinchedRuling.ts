/**
 * A ruled face's `∂S/∂u` where its rails' derivatives cancel: a pinched
 * ruling, where the face turns about the ruling (a skin between two arcs
 * of a cylinder that run opposite ways, read halfway up the ruling where
 * they meet).
 *
 * There `(1 − v)·A′(u) ± v·B′` is the difference of two vectors of equal
 * length, and what is left of it is rounding: its direction, and so the
 * face's normal, depends on where the face stands (a Move of the solid
 * turned it by a right angle, and the radial ring about the ruling read
 * the face on the other side of a wall; fuzz hunt bucket 9c5e6c17f3,
 * run 78). The face then leaves the ruling along its second derivative,
 * which a one-sided difference toward the inside of the face reads: from
 * `u` forward on the first half, back on the second (each `S_u` plus or
 * minus half a step of `S_uu`, so the normal turns with the face).
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { RULED_DIFF_STEP } from '../math/tolerances/halfEdge';

/**
 * Whether `dSdu` is what is left of two rail derivatives that cancel:
 * shorter than {@link APPROXIMATION_REL} of the parts it sums.
 *
 * @internal
 */
export function railDerivativesCancel(dSdu: Vector3, partA: Vector3, partB: Vector3): boolean {
    const parts = partA.length() + partB.length();
    return parts > 0 && dSdu.length() <= APPROXIMATION_REL * parts;
}

/**
 * `∂S/∂u` at `(u, v)` read by a one-sided difference toward the inside of
 * the face, for `S(u, v) = (1 − v)·A(u) + v·B(u_B)`, `u_B = 1 − u` when
 * `flipB`. `null` when a rail cannot be sampled.
 *
 * @internal
 */
export function pinchedRulingPartial(railA: HalfEdge, railB: HalfEdge, flipB: boolean, u: number, v: number): Vector3 | null {
    const h = u < 0.5 ? RULED_DIFF_STEP : -RULED_DIFF_STEP;
    const at = (s: number): Vector3 | null => {
        const a = sampleHalfEdgeAtParameters(railA, [s])[0];
        const b = sampleHalfEdgeAtParameters(railB, [flipB ? 1 - s : s])[0];
        return a && b ? new Vector3().addScaledVector(a, 1 - v).addScaledVector(b, v) : null;
    };
    const here = at(u);
    const there = at(Math.min(1, Math.max(0, u + h)));
    return here && there ? there.sub(here).divideScalar(h) : null;
}
