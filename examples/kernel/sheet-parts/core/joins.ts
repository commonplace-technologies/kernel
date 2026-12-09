/**
 * The cut path of a flat part: its outline with a glue flap on one side of
 * each seam. The flap goes on alternate parts seam by seam (odd seams on
 * the lower-numbered region), so neither part of a pair carries them all.
 * A flap is a trapezoid outside the side, its base a score line, its ends
 * chamfered at 45° (shorter on a short side).
 */
import type { Seam } from './outline';
import { type V2 } from './vec';

export interface JoinOptions {
    /** Flap depth in model units; 0 for no flaps. */
    flapDepth: number;
}

export interface CutPath {
    /** The closed line the cutter follows. */
    cut: V2[];
    /** Lines scored or marked, not cut: flap bases. */
    score: [V2, V2][];
}

export function flapOwner(seam: Seam, region: number): boolean {
    const [r, s] = seam.regions;
    if (r === s) return true;
    const low = Math.min(r, s);
    return seam.label % 2 === 1 ? region === low : region !== low;
}

export function cutPath(flat: V2[], seamOfSide: number[], seams: Seam[], region: number, opts: JoinOptions): CutPath {
    const n = flat.length;
    const cut: V2[] = [];
    const score: [V2, V2][] = [];
    for (let i = 0; i < n; i++) {
        const a = flat[i], b = flat[(i + 1) % n];
        cut.push(a);
        const s = seamOfSide[i];
        if (s < 0 || opts.flapDepth <= 0) continue;
        const seam = seams[s];
        if (seam.regions[0] === seam.regions[1]) {
            // A slit's two sides are both on this part: flaps on the first half of its sides only.
            const sides = seamOfSide.flatMap((x, k) => (x === s ? [k] : []));
            if (sides.indexOf(i) >= sides.length / 2) continue;
        } else if (!flapOwner(seam, region)) continue;
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
        if (l < 1e-9) continue;
        const ux = dx / l, uy = dy / l, ox = uy, oy = -ux;
        const d = Math.min(opts.flapDepth, l / 3);
        cut.push([a[0] + ox * d + ux * d, a[1] + oy * d + uy * d], [b[0] + ox * d - ux * d, b[1] + oy * d - uy * d]);
        score.push([a, b]);
    }
    return { cut, score };
}

/** Area centroid of a closed outline (for the part number). */
export function centroid(pts: V2[]): V2 {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        const c = p[0] * q[1] - q[0] * p[1];
        a += c; cx += (p[0] + q[0]) * c; cy += (p[1] + q[1]) * c;
    }
    if (Math.abs(a) < 1e-12) return pts[0] ?? [0, 0];
    return [cx / (3 * a), cy / (3 * a)];
}
