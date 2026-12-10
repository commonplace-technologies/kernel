/**
 * Whether a revolved patch takes its `u` cell lines from a fixed
 * neighbor's samples alone (ADR-028 R4 slice 3, `gridLinesFor`).
 * @internal
 */
import type { GridSurfaceValue } from '../math/GridSurface';
import { GRID_UV_SNAP } from './IsoEdgeStraighten';

/**
 * `true` when `g` is a revolved patch and the fixed runs along its `u`
 * sides ({@link ./FixedSideLines.ts}) reach across the whole side, so the
 * wall's samples can stand in for the patch's own `u` lines. A run over
 * part of a side cannot: a push by 2e-6 beside a torus quarter left a
 * strip 2e-6 wide along one of its sides, and the patch was cut into one
 * cell 2e-6 wide and one over the whole quarter turn, whose triangles
 * folded over the patch (fuzz hunt bucket d288001ffe (#121), a third
 * cause). There the patch keeps its even lines outside the run
 * (`outsideFixedSpans`).
 * A side run that wraps a seam records no span: read as before, whole.
 * @internal
 */
export function uLinesFromWall(
    g: GridSurfaceValue,
    extra: { u: readonly number[]; uFixed?: readonly (readonly [number, number])[] },
): boolean {
    if (g.kind !== 'rational-bezier-bicubic-patch' || extra.u.length === 0) return false;
    if (!extra.uFixed || extra.uFixed.length === 0) return true;
    let reach = 0;
    for (const [a, b] of [...extra.uFixed].sort((p, q) => p[0] - q[0])) {
        if (a > reach + GRID_UV_SNAP) return false;
        reach = Math.max(reach, b);
    }
    return reach >= 1 - GRID_UV_SNAP;
}
