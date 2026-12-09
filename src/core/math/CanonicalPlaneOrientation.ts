/**
 * Canonical orientation of an unoriented plane normal.
 *
 * A plane's normal LINE is geometry; which of its two directions is "up"
 * is a convention. Most kernel sites inherit that convention from
 * something already oriented — a face loop, a host face, a solid's
 * outward side. An **all-wire vertex fan** has none of those: the fan's
 * rotation sense (the cyclic order of its outgoing edges) is a free
 * choice. The one requirement is that EVERY fan in the same plane make
 * the same choice, because the face cycles of a planar embedding are
 * only the bounded regions when the rotation system is consistent — a
 * vertex rotating clockwise next to one rotating counter-clockwise
 * threads its `.next` walks around the outside instead of round the
 * cell between them, and the closing edge finds no face.
 *
 * Deriving the sign from the fan itself (e.g. the cross product of the
 * first two non-collinear outgoing edges in whatever order the rotation
 * walk surfaces them) is NOT such a choice: mirror-image fans — the two
 * ends of a ladder rung — cross their edges in opposite senses and
 * rotate opposite ways. So the sign must be a function of the plane
 * alone, and this module supplies one.
 *
 * **The rule.** Orient the normal so that its first significant
 * component, in the order Z, Y, X, is positive: horizontal planes face
 * +Z (the kernel's Z-up architectural convention), vertical planes face
 * +Y, and planes containing both the Z and the Y axes face +X. Any rule
 * that depends only on the plane is consistent; this one also agrees
 * with the z=0 sketch-plane arrangement sync (ADR-080), which winds its
 * faces counter-clockwise about +Z.
 *
 * **"Significant".** The rule is necessarily discontinuous somewhere
 * (the two orientations of the projective plane of normal lines admit no
 * continuous choice), so the question is only WHERE the seam falls. A
 * component that is exactly zero in principle comes back as roundoff —
 * a vertical wall's normal carries a `z` of ~1e-16 — and reading its
 * sign would flip fan-to-fan across the same wall. So a component counts
 * only when it exceeds {@link LINEAR_REL}: a unit normal's component is a
 * length ratio (a plane with normal-`z` equal to `c` rises `c·L` over an
 * extent `L`), and a rise below `LINEAR_REL · L` is inside the kernel's
 * own scale-relative coincidence band — the plane IS vertical to the
 * precision anything else in the kernel can distinguish. The seam thus
 * sits on planes tilted by ~1e-6 rad from an axis-containing plane,
 * which no authored geometry lands on by accident, rather than on the
 * axis-aligned and 45° walls that roundoff would otherwise split.
 *
 * @internal
 */
import type { Vector3 } from './linear';
import { LINEAR_REL } from './ScaleRelativeTolerance';

/**
 * Flip `normal` in place, if needed, so it points along the canonical
 * direction of its normal line (see the module doc). `normal` must be a
 * unit vector. A normal with no significant component (degenerate input)
 * is left untouched.
 *
 * @returns the same `normal` instance, for chaining.
 * @internal
 */
export function canonicalizePlaneNormal(normal: Vector3): Vector3 {
    for (const c of [normal.z, normal.y, normal.x]) {
        if (Math.abs(c) > LINEAR_REL) {
            if (c < 0) normal.negate();
            return normal;
        }
    }
    return normal;
}
