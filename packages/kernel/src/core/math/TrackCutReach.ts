/**
 * Which sampled crossings of a region piece's implicit curve can be the
 * piece's own (`trackCuts` in FaceFaceIntersection).
 *
 * A segment piece is clipped against by its whole line, an arc piece by
 * its whole circle: the track's crossings of either away from the piece
 * change nothing (the region's side changes only on its boundary), yet
 * each was bisected to rounding, every step a new point of the track
 * (often a Newton solve onto both surfaces). On a face whose outline has
 * thousands of segments (ABC 00060821's carve, 3,564 pieces) most of a
 * track's crossings were of lines far from their segments.
 *
 * A crossing sampled between `lo` and `hi` lies within the box of the
 * track's points there, padded by twice their distance (the reach
 * `mayBeInside` already allows a track between samples). It can be the
 * piece's only when that box meets the piece's bounds.
 * @internal
 */
import type { P2, Piece2, PieceBounds } from './FaceTrimRegion';
import { pieceBox } from './FaceTrimRegion';
import { hypot2 } from './hypot';

/**
 * `keep(lo, hi)` for the piece shifted by `sh` in x, or `undefined` when the piece has no bounds.
 * @internal
 */
export function pieceReach(
    p: Piece2, sh: number, q: (s: number) => P2,
): ((lo: number, hi: number) => boolean) | undefined {
    const b = pieceBox(p);
    if (!b) return undefined;
    const x0 = b.x0 + sh, x1 = b.x1 + sh;
    return (lo, hi) => {
        const a = q(lo), c = q(hi);
        const pad = 2 * hypot2(c[0] - a[0], c[1] - a[1]);
        return Math.min(a[0], c[0]) - pad <= x1 && Math.max(a[0], c[0]) + pad >= x0
            && Math.min(a[1], c[1]) - pad <= b.y1 && Math.max(a[1], c[1]) + pad >= b.y0;
    };
}

/** Samples of a track for {@link trackReaches}: the grid `signChanges` and the sampled split read first. */
const REACH_SAMPLES = 64;

/**
 * Can the track between `s0` and `s1` cross a piece whose crossings are
 * not solved in closed form (`bounds`, `null` for a piece or loop with no
 * bounds), with the region's x period `shifts`? When it cannot, the
 * sampled split of the clip finds no change the closed-form cuts do not:
 * on ABC 00060821 the plane sections of a face whose outline has a few
 * Bézier pieces among thousands of segments were each sampled through
 * the whole outline's containment, far from every Bézier.
 * @internal
 */
export function trackReaches(
    q: (s: number) => P2, s0: number, s1: number, bounds: ReadonlyArray<PieceBounds | null>, shifts: readonly number[],
): boolean {
    if (bounds.some((b) => b === null)) return true;
    let a = q(s0);
    for (let i = 1; i <= REACH_SAMPLES; i++) {
        const c = q(s0 + ((s1 - s0) * i) / REACH_SAMPLES);
        const pad = 2 * hypot2(c[0] - a[0], c[1] - a[1]);
        const xl = Math.min(a[0], c[0]) - pad, xh = Math.max(a[0], c[0]) + pad;
        const yl = Math.min(a[1], c[1]) - pad, yh = Math.max(a[1], c[1]) + pad;
        for (const b of bounds) {
            if (yl > b!.y1 || yh < b!.y0) continue;
            for (const sh of shifts) if (xl <= b!.x1 + sh && xh >= b!.x0 + sh) return true;
        }
        a = c;
    }
    return false;
}
