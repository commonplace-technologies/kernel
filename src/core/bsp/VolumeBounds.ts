/**
 * A check that a Boolean's result is the right size: the volume a union,
 * intersection or difference of two solids must lie between, read off
 * the operands' volumes. The exact engine holds its result to it before
 * it returns (`ExactBoolean`): a shell facing the wrong way passes the
 * validator, and a void counted as material falls outside. The BSP engine
 * holds its recombined triangles to it too (`MeshBoolean`, measured by
 * {@link polygonsVolume}): its classification is sound only on operands
 * that each bound one volume, and on one that does not (a flat flange
 * folded back onto its face, fuzz finds) it can close a valid solid of
 * the wrong size.
 *
 * The kernel only.
 * @internal
 */
import { BOOLEAN_VOLUME_BOUND_REL } from '../math/tolerances/halfEdge';
import type { BspPolygon } from './BspTree';
import type { BooleanOp } from './Recombine';

/**
 * Why a Boolean's result volume `v` cannot be right for operands of
 * volumes `va` and `vb`, or `null`: a union holds at least the larger and
 * at most their sum, an intersection at most the smaller, a difference at
 * most `va` and at least `va − vb`, each within
 * `BOOLEAN_VOLUME_BOUND_REL` of `va + vb` (all measured on triangles). A
 * shell facing the wrong way (a void counted as material) falls outside.
 * @internal
 */
export function volumeOutOfBounds(op: BooleanOp, va: number, vb: number, v: number): string | null {
    const slack = BOOLEAN_VOLUME_BOUND_REL * (Math.abs(va) + Math.abs(vb));
    const [lo, hi] = op === 'union' ? [Math.max(va, vb), va + vb]
        : op === 'intersection' ? [0, Math.min(va, vb)]
            : [va - vb, va];
    if (v >= lo - slack && v <= hi + slack) return null;
    return `The ${op} of solids of volume ${va.toPrecision(6)} and ${vb.toPrecision(6)} measures ${v.toPrecision(6)}, outside [${lo.toPrecision(6)}, ${hi.toPrecision(6)}].`;
}

/**
 * The volume a closed soup of polygons bounds (`∑ ⅙ (v0 × v1) · v2` over
 * each polygon's fan, about the soup's first corner), as the BSP engine
 * sees an operand or its result: both sides of `volumeOutOfBounds`
 * measured on the same triangles the classification read, so an operand
 * whose own surface measure is off (a band closed by its seam) is held to
 * what was cut.
 * @internal
 */
export function polygonsVolume(polys: readonly BspPolygon[]): number {
    const o = polys[0]?.vertices[0];
    if (!o) return 0;
    let v6 = 0;
    for (const { vertices: vs } of polys) {
        const ax = vs[0].x - o.x, ay = vs[0].y - o.y, az = vs[0].z - o.z;
        for (let k = 1; k + 1 < vs.length; k++) {
            const bx = vs[k].x - o.x, by = vs[k].y - o.y, bz = vs[k].z - o.z;
            const cx = vs[k + 1].x - o.x, cy = vs[k + 1].y - o.y, cz = vs[k + 1].z - o.z;
            v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        }
    }
    return v6 / 6;
}
