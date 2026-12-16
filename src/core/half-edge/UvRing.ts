/**
 * Rings in a surface's unit `(u, v)` domain (`TrimmedPatch.ts`): signed
 * area and the even-odd point test.
 * @internal
 */
import type { UvPoint } from '../math/RuledStripTrim';

/**
 * The signed area of a ring: positive when it runs counter-clockwise.
 * @internal
 */
export { shoelaceAreaUv as ringArea } from '../math/PlanarPolygon';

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
