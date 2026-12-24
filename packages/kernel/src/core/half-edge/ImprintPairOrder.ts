/**
 * The order `imprintSolids` solves its face pairs in. Any pair whose
 * crossing has no exact form refuses the whole imprint, so the pairs of
 * two freeform faces (a NURBS surface or a trimmed patch, which have no
 * closed-form crossing to chart) go first. Their curves are kept and
 * laid in the all-pairs order, so a result is the same. Only a refusal
 * comes sooner, and where two pairs would each refuse, the first in this
 * order names the reason.
 *
 * ABC 00069097: a push's union of a thread's patch slab with the part
 * solved 1,884 of its 31,842 pairs, over nine minutes, before the one
 * between the moved patch and its neighbor refused.
 * @internal
 */
import type { Face } from './HalfEdgeMesh';

const FREEFORM = new Set(['trimmed-patch', 'nurbs-surface', 'nurbs-surface-bicubic']);

/**
 * Every near pair as `[k, i, j]`: `k` its place in the all-pairs order
 * (`i` over A's faces, then `j` over `near[i]`), freeform pairs first,
 * each part in the all-pairs order. The pairs whose boxes are apart are
 * counted into `stats.pruned`.
 * @internal
 */
export function freeformPairsFirst(near: readonly (readonly number[])[], facesA: readonly Face[], facesB: readonly Face[], stats: { pruned: number }): [number, number, number][] {
    const first: [number, number, number][] = [], rest: [number, number, number][] = [];
    let k = 0;
    for (let i = 0; i < near.length; i++) {
        stats.pruned += facesB.length - near[i].length;
        for (const j of near[i]) (FREEFORM.has(facesA[i].surface.kind) && FREEFORM.has(facesB[j].surface.kind) ? first : rest).push([k++, i, j]);
    }
    return [...first, ...rest];
}
