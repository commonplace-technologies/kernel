/**
 * A flat face's loops for the STEP B-rep reader (`stepBrep.ts`): which of
 * them is its outer one, by their signed areas about its normal.
 */
import type { Vec3 } from '../ImportIR';
import { vec } from './stepGeometry';
import { maxOf } from '../../../lists';

/**
 * Which of a flat face's loops is its outer one. The loops run with the
 * face on their left, so the outer one winds positively about the face's
 * normal and every hole negatively. The file's FACE_OUTER_BOUND is taken
 * when it agrees; where it marks a hole (NIST STC 06 marks a circular hole
 * the outer bound and the outline a plain FACE_BOUND), the one loop that
 * winds positively is the outer one. Neither settles it: the largest.
 * @internal
 */
export function flatOuterLoop(marked: readonly boolean[], signedAreas: readonly number[]): number {
    const at = marked.indexOf(true);
    if (at >= 0 && signedAreas[at] > 0) return at;
    const positive = signedAreas.flatMap((a, k) => (a > 0 ? [k] : []));
    if (positive.length === 1) return positive[0];
    if (at >= 0) return at;
    const sizes = signedAreas.map(Math.abs);
    return sizes.indexOf(maxOf(sizes));
}

/**
 * Twice the signed area of a polygon about `n`.
 * @internal
 */
export function area2(pts: Vec3[], n: Vec3): number {
    let s: Vec3 = [0, 0, 0];
    for (let i = 0; i < pts.length; i++) s = vec.add(s, vec.cross(pts[i], pts[(i + 1) % pts.length]));
    return vec.dot(s, n);
}
