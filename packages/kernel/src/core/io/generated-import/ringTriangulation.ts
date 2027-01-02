/**
 * Triangulating a face's rings (outline, then holes) with earcut so that
 * every ring point is kept: the faces beside it meet it along the edges
 * the source gives them. Used by the import's soup builder and by the
 * unfolding of folded flat patches (`foldedTriangles.ts`).
 * @internal
 */
import { earcut } from '../../math/earcut';
import { PARAM_RESOLUTION } from '../../math/tolerances/basis';
import { spliceAll } from '../../lists';

/**
 * Put back the ring points earcut dropped. Earcut removes a ring point
 * exactly in line with its neighbors (and a repeated one), so the face
 * beside it, which keeps that point, would meet it along an edge this
 * face does not have. Each run of dropped points between two kept ones
 * is fanned back into the triangle on the edge that skipped it.
 * `holeStarts` is earcut's hole index array; `count` the number of points.
 * @internal
 */
export function restoreDroppedRingPoints(tris: number[], count: number, holeStarts: readonly number[]): number[] {
    const used = new Uint8Array(count);
    for (const v of tris) used[v] = 1;
    if (used.every((u) => u === 1)) return tris;
    const out = tris.slice();
    const starts = [0, ...holeStarts, count];
    for (let r = 0; r + 1 < starts.length; r++) {
        const lo = starts[r], n = starts[r + 1] - lo;
        const firstKept = [...Array(n).keys()].find((i) => used[lo + i]);
        if (firstKept === undefined) continue;
        for (let s = 0; s < n;) {
            const a = lo + ((firstKept + s) % n);
            let step = 1;
            const skipped: number[] = [];
            while (step < n && !used[lo + ((firstKept + s + step) % n)]) { skipped.push(lo + ((firstKept + s + step) % n)); step++; }
            const b = lo + ((firstKept + s + step) % n);
            s += step;
            if (!skipped.length || a === b) continue;
            // The triangle that has a→b (or b→a) as an edge.
            for (let t = 0; t < out.length; t += 3) {
                const tri = [out[t], out[t + 1], out[t + 2]];
                let k = -1, forward = true;
                for (let e = 0; e < 3; e++) {
                    if (tri[e] === a && tri[(e + 1) % 3] === b) { k = e; break; }
                    if (tri[e] === b && tri[(e + 1) % 3] === a) { k = e; forward = false; break; }
                }
                if (k < 0) continue;
                const x = tri[(k + 2) % 3];
                const chain = forward ? [a, ...skipped, b] : [b, ...[...skipped].reverse(), a];
                const fan: number[] = [];
                for (let i = 0; i + 1 < chain.length; i++) fan.push(chain[i], chain[i + 1], x);
                spliceAll(out, t, 3, fan);
                break;
            }
        }
    }
    return out;
}

/**
 * Fan each triangle with a ring point inside one of its sides from the
 * corner across. Earcut bridges a hole to the outline or to the next hole
 * along a line, and where holes' sides lie on one line it can lay a side
 * over a point of the other hole: the face across that point meets this
 * face along an edge this face does not have. `flat` is the face's points,
 * projected (`x, y` pairs); only an exact line (to rounding) counts.
 * @internal
 */
export function splitAtPointsOnSides(tris: number[], flat: readonly number[]): number[] {
    const n = flat.length / 2;
    const out: number[] = [];
    const stack: [number, number, number][] = [];
    for (let k = tris.length - 3; k >= 0; k -= 3) stack.push([tris[k], tris[k + 1], tris[k + 2]]);
    // Each split leaves smaller triangles; a guard against rounding that never settles.
    let budget = 4 * n + tris.length;
    while (stack.length) {
        const tri = stack.pop()!;
        let hit: { side: number; on: { i: number; t: number }[] } | null = null;
        for (let e = 0; e < 3 && !hit && budget > 0; e++) {
            const a = tri[e], b = tri[(e + 1) % 3];
            const ax = flat[a * 2], ay = flat[a * 2 + 1], dx = flat[b * 2] - ax, dy = flat[b * 2 + 1] - ay;
            const dd = dx * dx + dy * dy;
            if (dd === 0) continue;
            const on: { i: number; t: number }[] = [];
            for (let i = 0; i < n; i++) {
                if (i === a || i === b) continue;
                const px = flat[i * 2] - ax, py = flat[i * 2 + 1] - ay;
                const t = (px * dx + py * dy) / dd;
                if (t <= SIDE_POINT_REL || t >= 1 - SIDE_POINT_REL) continue;
                const cr = px * dy - py * dx;
                if (cr * cr <= SIDE_POINT_REL * SIDE_POINT_REL * dd * dd) on.push({ i, t });
            }
            if (on.length) hit = { side: e, on: on.sort((x, y) => x.t - y.t) };
        }
        if (!hit) { out.push(...tri); continue; }
        budget--;
        const a = tri[hit.side], b = tri[(hit.side + 1) % 3], x = tri[(hit.side + 2) % 3];
        const chain = [a, ...hit.on.map((h) => h.i), b];
        for (let i = chain.length - 2; i >= 0; i--) stack.push([chain[i], chain[i + 1], x]);
    }
    return out;
}

/**
 * Earcut with every ring point kept (`restoreDroppedRingPoints`, `splitAtPointsOnSides`).
 * @internal
 */
export function triangulateRings(flat: number[], holeIdx: number[]): number[] {
    const restored = restoreDroppedRingPoints(earcut(flat, holeIdx.length ? holeIdx : undefined, 2), flat.length / 2, holeIdx);
    return holeIdx.length ? splitAtPointsOnSides(restored, flat) : restored;
}

/** A point within this share of a side's length of the side's line, strictly between its ends, is on it. */
const SIDE_POINT_REL = PARAM_RESOLUTION;
