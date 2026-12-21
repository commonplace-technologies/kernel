/**
 * Which piece of a {@link patchSurface} holds a domain point: the first
 * piece (in list order) whose closed range holds it, else the nearest by
 * the sum of the two axis distances (first on a tie).
 *
 * A surface of many pieces (a NURBS surface decomposed at its knots: ABC
 * 00069286's face × face march read one of about 2,000 pieces per
 * Newton step) indexes them by the grid of their breaks: a point inside
 * reads the at most four cells whose closed range holds it, each holding
 * the first piece that covers it; a point outside, the cells holding it
 * clamped onto the domain. Where the pieces leave a cell uncovered, a point
 * there or outside reads every piece, as a short list (or one with a piece
 * of no width) does.
 * @internal
 */
import type { PatchPiece } from './CurveSurfaceSolve';

/** Pieces a surface has before they are indexed by grid. */
const GRID_MIN_PIECES = 16;

type Range = Pick<PatchPiece, 'u0' | 'u1' | 'v0' | 'v1'>;

function scan(pieces: readonly Range[], u: number, v: number): number {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        const du = Math.max(p.u0 - u, 0, u - p.u1), dv = Math.max(p.v0 - v, 0, v - p.v1);
        const d = du + dv;
        if (d < bestD) { bestD = d; best = i; }
        if (d === 0) break;
    }
    return best;
}

/** Sorted distinct values. */
function breaks(xs: number[]): number[] {
    xs.sort((a, b) => a - b);
    return xs.filter((x, i) => i === 0 || x !== xs[i - 1]);
}

/** Cells `i` of `bs` (between `bs[i]` and `bs[i + 1]`) whose closed range holds `x`: none, one, or two at a break. */
function cellsOf(bs: readonly number[], x: number): [number, number] | null {
    if (!(x >= bs[0] && x <= bs[bs.length - 1])) return null;
    // The first break at or above x.
    let lo = 0, hi = bs.length - 1;
    while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (bs[m] < x) lo = m + 1; else hi = m;
    }
    const n = bs.length - 1;
    if (bs[lo] === x) return [Math.max(0, lo - 1), Math.min(n - 1, lo)];
    return [lo - 1, lo - 1];
}

/** @internal */
export function patchLocator(pieces: readonly Range[]): (u: number, v: number) => number {
    // A piece with no width covers no cell, yet the scan can find it first.
    if (pieces.length < GRID_MIN_PIECES || pieces.some((p) => !(p.u1 > p.u0 && p.v1 > p.v0))) return (u, v) => scan(pieces, u, v);
    const us = breaks(pieces.flatMap((p) => [p.u0, p.u1]));
    const vs = breaks(pieces.flatMap((p) => [p.v0, p.v1]));
    const nu = us.length - 1, nv = vs.length - 1;
    if (nu < 1 || nv < 1 || nu * nv > 64 * pieces.length) return (u, v) => scan(pieces, u, v);
    const at = (bs: readonly number[], x: number) => {
        let lo = 0, hi = bs.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (bs[m] < x) lo = m + 1; else hi = m; }
        return lo;
    };
    const cell = new Int32Array(nu * nv).fill(-1);
    for (let k = pieces.length - 1; k >= 0; k--) {
        const p = pieces[k];
        const i0 = at(us, p.u0), i1 = at(us, p.u1), j0 = at(vs, p.v0), j1 = at(vs, p.v1);
        for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) cell[i * nv + j] = k;
    }
    const full = cell.every((k) => k >= 0);
    return (u, v) => {
        let cu = cellsOf(us, u), cv = cellsOf(vs, v);
        if (!cu || !cv) {
            // Outside the grid (a Newton step past the domain: most of ABC
            // 00069286's reads). With every cell covered, the nearest pieces
            // are those holding the point clamped onto the domain: no piece
            // is nearer in `u` than the domain's edge, nor in `v`.
            if (!full || u !== u || v !== v) return scan(pieces, u, v);
            cu = cellsOf(us, Math.min(us[nu], Math.max(us[0], u)));
            cv = cellsOf(vs, Math.min(vs[nv], Math.max(vs[0], v)));
            if (!cu || !cv) return scan(pieces, u, v);
        }
        let best = -1;
        for (let i = cu[0]; i <= cu[1]; i++) for (let j = cv[0]; j <= cv[1]; j++) {
            const k = cell[i * nv + j];
            if (k < 0) return scan(pieces, u, v);
            if (best < 0 || k < best) best = k;
        }
        return best;
    };
}
