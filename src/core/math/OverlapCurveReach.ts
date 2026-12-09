/**
 * A boundary curve of one face that keeps clear of the other face's
 * surface, read before the overlap clip (`FaceFaceIntersection.buildOverlap`)
 * projects every sample of it onto that surface.
 * @internal
 */
import type { Vector3 } from './linear';
import { hypot3 } from './hypot';

/** Samples of the curve read against the box. */
const REACH_SAMPLES = 64;

/**
 * Is the curve `P(s)`, `s ∈ [0, 1]`, off a surface held in `box` by more
 * than `band` all along? Read as the clip's own guard reads it
 * (`mayBeInside`): off by more than the band plus twice the chord at both
 * ends of a step, off all the way between; the distance to the box is no
 * more than the distance to the surface. A wall's clip against a large
 * patch's boundary (ABC 00060833: 2,880 cutter walls lying on side patches
 * of 162 edges) then projects only the few edges near the wall.
 * @internal
 */
export function keepsClearOf(P: (s: number) => Vector3, box: { lo: readonly number[]; hi: readonly number[] }, band: number): boolean {
    const off = (p: Vector3): number => {
        const dx = Math.max(box.lo[0] - p.x, 0, p.x - box.hi[0]);
        const dy = Math.max(box.lo[1] - p.y, 0, p.y - box.hi[1]);
        const dz = Math.max(box.lo[2] - p.z, 0, p.z - box.hi[2]);
        return hypot3(dx, dy, dz);
    };
    let prev = P(0), prevOff = off(prev);
    for (let i = 1; i <= REACH_SAMPLES; i++) {
        const p = P(i / REACH_SAMPLES), d = off(p);
        if (!(Math.min(prevOff, d) > band + 2 * prev.distanceTo(p))) return false;
        prev = p; prevOff = d;
    }
    return true;
}
