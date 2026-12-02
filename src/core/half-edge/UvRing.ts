/**
 * Rings in a surface's unit `(u, v)` domain (`TrimmedPatch.ts`): signed
 * area and the even-odd point test.
 * @internal
 */
import type { UvPoint } from '../math/RuledStripTrim';

/**
 * The signed area of `r`: positive when it runs counter-clockwise.
 * @internal
 */
export function ringArea(r: readonly UvPoint[]): number {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
        const p = r[i], q = r[(i + 1) % r.length];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
}

/**
 * Is `(u, v)` inside `ring` (even-odd)?
 * @internal
 */
export function uvInRing(u: number, v: number, ring: readonly UvPoint[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ui, vi] = ring[i];
        const [uj, vj] = ring[j];
        if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
    }
    return inside;
}
