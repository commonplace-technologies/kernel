import type { V2 } from './paperMesh';
/**
 * Whether every point of a flat piece (its loops, the largest first; holes
 * and further outlines after it) lies within `gap / 2` of its edge, sampled
 * on a grid of `gap / 8`. A piece whose largest loop has fewer than three
 * corners (a sliver with no area) has no width at all, and is.
 * @internal
 */
export declare function narrowerThan(loops: V2[][], gap: number): boolean;
