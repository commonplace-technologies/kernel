/**
 * The extra cell lines a grid face takes from a FIXED neighbor's samples
 * along a domain side (moved out of `TrimmedPatch.ts`; an earlier fix added
 * the spans `gridLinesFor` keeps its even lines out of).
 * @internal
 */
import type { HalfEdge } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import type { GridSurfaceValue } from '../math/GridSurface';
import { gridLoopUV, type GridExtraLines } from './TrimmedPatch';
import { trimUVsOf, usableTrim } from './ParametricTrimEval';
import { unitOf } from './TrimmedPatchEdgeReads';
import { atPole, gridPoles } from './TrimmedPatchProjection';
import { GRID_UV_SNAP } from './IsoEdgeStraighten';

const SNAP = GRID_UV_SNAP;

/**
 * The extra cell lines a face needs where a FIXED neighbor's samples lie
 * along a domain side: their `u` along `v = 0` / `v = 1`, their `v` along
 * `u = 0` / `u = 1`, so the cell lines meet that side only at samples.
 * @internal
 */
export function fixedSideLines<T>(
    g: GridSurfaceValue,
    loops: readonly (readonly HalfEdge[])[],
    samplesOf: (he: HalfEdge) => readonly T[],
    posOf: (s: T) => Vector3,
    fixed: (he: HalfEdge) => boolean,
): Required<GridExtraLines> {
    const u: number[] = [], v: number[] = [];
    const uFixed: Array<[number, number]> = [], vFixed: Array<[number, number]> = [];
    const poles = gridPoles(g);
    for (const loop of loops) {
        for (const he of loop) {
            if (!fixed(he)) continue;
            const pts = samplesOf(he).map(posOf);
            if (pts.length < 2) continue;
            const trim = usableTrim(he, g);
            const uv = trim ? trimUVsOf(g, trim, pts).map((q) => unitOf(g, q)) : gridLoopUV(g, pts);
            // A cap's pole is on every `u` side.
            const side = (k: 0 | 1, val: number) => uv.every((p, i) => Math.abs(p[k] - val) <= SNAP || (k === 0 && atPole(poles, pts[i])));
            if (side(1, 0) || side(1, 1)) {
                u.push(...uv.map((p) => p[0]));
                const span = monotoneSpan(uv.filter((_, i) => !atPole(poles, pts[i])).map((p) => p[0]));
                if (span) uFixed.push(span);
            } else if (side(0, 0) || side(0, 1)) {
                v.push(...uv.map((p) => p[1]));
                const span = monotoneSpan(uv.map((p) => p[1]));
                if (span) vFixed.push(span);
            }
        }
    }
    return { u, v, uFixed, vFixed };
}

/** `[min, max]` of a run of side coordinates that runs one way (a run
 * across a closed band's seam wraps, and is left without a span), or
 * `null`. */
function monotoneSpan(xs: readonly number[]): [number, number] | null {
    if (xs.length < 2) return null;
    const up = xs[xs.length - 1] >= xs[0];
    for (let i = 1; i < xs.length; i++) if (up ? xs[i] < xs[i - 1] - SNAP : xs[i] > xs[i - 1] + SNAP) return null;
    return up ? [xs[0], xs[xs.length - 1]] : [xs[xs.length - 1], xs[0]];
}
