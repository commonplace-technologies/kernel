/**
 * A strip whose rail carries more rim points than its columns: the face
 * across that rail cut it where its own columns cross it (a strip's
 * hole-ring edge split at the host's columns, `RimSamplerSplits.ts`), so
 * the rail's points are the strip's `N` samples with crossings in
 * between. The strip is then zipped along its two rails by `u` rather than
 * cut column by column, so it meets the face across at every point: a
 * strip that gave up there was emitted flat over its boundary, a fan
 * across the curved direction (fuzz-hunt bucket d288001ffe, fifth cause).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { SampledFaceBuilder } from './SampledFace';
import { hypot3 } from '../math/hypot';

/**
 * The `u` of each point of `rim` along `raw`, `raw`'s sample `i` at
 * `u = i/(N−1)`: each point projected onto the nearest segment of `raw`
 * at or after the previous point's (the rim runs along the rail in
 * order). `null` when the ends do not land on the rail's ends.
 * @internal
 */
export function railParams(rim: readonly Vector3[], raw: readonly Vector3[]): number[] | null {
    const segs = raw.length - 1;
    if (segs < 1 || rim.length < 2) return null;
    const out: number[] = [];
    let s = 0;
    for (const p of rim) {
        let best = Infinity, bestU = s / segs, bestS = s;
        for (let k = s; k < segs; k++) {
            const a = raw[k], b = raw[k + 1];
            const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
            const len2 = dx * dx + dy * dy + dz * dz;
            let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const d = hypot3(a.x + dx * t - p.x, a.y + dy * t - p.y, a.z + dz * t - p.z);
            if (d < best) { best = d; bestU = (k + t) / segs; bestS = k; }
        }
        const u = Math.max(bestU, out.length > 0 ? out[out.length - 1] : 0);
        out.push(u);
        s = bestS;
    }
    out[0] = 0;
    out[out.length - 1] = 1;
    return out;
}

/**
 * The `u` of each point of `rim` by arc length along it, `0` at its first
 * point and `1` at its last. `null` when `rim` has no length.
 * @internal
 */
export function lengthParams(rim: readonly Vector3[]): number[] | null {
    if (rim.length < 2) return null;
    const out = [0];
    let total = 0;
    for (let k = 1; k < rim.length; k++) {
        total += hypot3(rim[k].x - rim[k - 1].x, rim[k].y - rim[k - 1].y, rim[k].z - rim[k - 1].z);
        out.push(total);
    }
    if (!(total > 0)) return null;
    return out.map((s) => s / total);
}

/**
 * Zip rails `a` (at `v = 0`) and `b` (at `v = 1`, already run the same
 * way as `a`) with params `ua`, `ub` into `out`: each step advances the
 * rail whose next point has the smaller `u`, in the strip's one-row cell
 * handedness (`(a₀, a₁, b)` and `(a, b₁, b₀)`).
 * @internal
 */
export function zipRails(
    out: SampledFaceBuilder,
    a: readonly Vector3[], ua: readonly number[],
    b: readonly Vector3[], ub: readonly number[],
    orientation: 1 | -1,
): void {
    const pa = (i: number) => out.point(a[i], [ua[i], 0]);
    const pb = (j: number) => out.point(b[j], [ub[j], 1]);
    let i = 0, j = 0;
    while (i < a.length - 1 || j < b.length - 1) {
        const advanceA = j >= b.length - 1 || (i < a.length - 1 && ua[i + 1] <= ub[j + 1]);
        if (advanceA) {
            out.triangle(pa(i), pa(i + 1), pb(j), orientation);
            i++;
        } else {
            out.triangle(pa(i), pb(j + 1), pb(j), orientation);
            j++;
        }
    }
}
