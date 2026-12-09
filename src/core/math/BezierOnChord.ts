/**
 * A Bézier boundary piece that is a line segment written as a curve.
 * @module
 */
import type { P2 } from './FaceTrimRegion';
import { hypot2 } from './hypot';
import { FLOAT64_EPSILON } from './tolerances/basis';

/**
 * Do a Bézier's control points (in a plane frame) lie on its chord from
 * `a` to `b`, in order from one end (either way round), to rounding? Such
 * a piece (a straight edge stored as a cubic, as a swept wall's rail) is
 * the segment `a`–`b`: its crossings with a curve are solved in closed
 * form, not sampled, so a short stretch of a long section inside a face
 * near its corner is not missed (ABC 00063470).
 * @internal
 */
export function controlsOnChord(pts: readonly P2[], weights: readonly number[], a: P2, b: P2): boolean {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const L = hypot2(ex, ey);
    if (!(L > 0) || weights.some((w) => !(w > 0))) return false;
    const eps = 64 * FLOAT64_EPSILON * Math.max(1, Math.abs(a[0]), Math.abs(a[1]), Math.abs(b[0]), Math.abs(b[1]));
    const along = pts.map((p) => ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (L * L));
    if (along[0] > 0.5) along.reverse();
    let prev = -eps;
    for (let i = 0; i < pts.length; i++) {
        const off = Math.abs((pts[i][0] - a[0]) * ey - (pts[i][1] - a[1]) * ex) / L;
        if (off > eps || along[i] < prev - eps || along[i] > 1 + eps) return false;
        prev = along[i];
    }
    return true;
}
