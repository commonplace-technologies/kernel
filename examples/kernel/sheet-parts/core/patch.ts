/**
 * A developable patch spanning a closed polygon in space: the lowest-cost
 * triangulation of the polygon that adds no inner points. With no inner
 * points, every triangle can be unfolded about the chords it shares, so
 * the patch always lies flat (it may overlap itself; `unfold.ts` checks).
 *
 * The search is optimal polygon triangulation by dynamic programming
 * (Klincsek, 1980), extended to polygons in space as Barequet and Sharir
 * (1995) do, with one more index so that the bend between neighboring
 * triangles can be charged: `S(a, b | c)` is the cheapest triangulation of
 * the sub-polygon `a..b` given that the triangle beyond the chord `ab` has
 * its apex at `c`. O(n⁴) time and O(n³) memory for n points.
 *
 * Costs, each weighted by the caller:
 * - `fit`: how far a triangle turns from the surface it replaces: its
 *   area times the mean of `1 − cos` between its normal and the model's
 *   normals at its three corners.
 * - `bend`: how much the sheet bends at a chord: the chord's length times
 *   the angle between the two triangles' normals.
 */
import { angle, cross, dist, dot, len, sub, type V3 } from './vec';

export interface PatchWeights {
    fit: number;
    bend: number;
}

export interface Patch {
    /** Triangles as polygon indices, each in increasing order (so all face the same way as the polygon). */
    triangles: [number, number, number][];
    cost: number;
    /** +1 when the increasing-index orientation faces the same way as the model's normals, −1 when opposite. */
    sense: 1 | -1;
}

/** The most points a polygon may have (memory grows as n³). */
export const MAX_POINTS = 90;

export function spanPolygon(points: V3[], normals: V3[], weights: PatchWeights): Patch {
    const n = points.length;
    if (n < 3) throw new Error('A part needs at least three points.');
    if (n > MAX_POINTS) throw new Error(`A part may have at most ${MAX_POINTS} points.`);
    const idx = (i: number, j: number, k: number): number => (i * n + j) * n + k;

    // Normals of every increasing triple; which way they face is settled by a fan's agreement with the model.
    const tn = new Float64Array(3 * n * n * n);
    const tArea = new Float64Array(n * n * n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
        const c = cross(sub(points[j], points[i]), sub(points[k], points[i]));
        const l = len(c), at = idx(i, j, k);
        tArea[at] = l / 2;
        if (l > 1e-14) { tn[3 * at] = c[0] / l; tn[3 * at + 1] = c[1] / l; tn[3 * at + 2] = c[2] / l; }
    }
    let agree = 0;
    for (let j = 1; j + 1 < n; j++) {
        const at = idx(0, j, j + 1);
        const nt: V3 = [tn[3 * at], tn[3 * at + 1], tn[3 * at + 2]];
        agree += tArea[at] * (dot(nt, normals[0]) + dot(nt, normals[j]) + dot(nt, normals[j + 1]));
    }
    const sense: 1 | -1 = agree >= 0 ? 1 : -1;
    const normalOf = (i: number, j: number, k: number): V3 => {
        const s = [i, j, k].sort((x, y) => x - y);
        const at = idx(s[0], s[1], s[2]);
        return [sense * tn[3 * at], sense * tn[3 * at + 1], sense * tn[3 * at + 2]];
    };
    const triCost = new Float64Array(n * n * n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
        const at = idx(i, j, k);
        const nt: V3 = [sense * tn[3 * at], sense * tn[3 * at + 1], sense * tn[3 * at + 2]];
        if (len(nt) === 0) { triCost[at] = 0; continue; }
        const away = (3 - dot(nt, normals[i]) - dot(nt, normals[j]) - dot(nt, normals[k])) / 3;
        triCost[at] = weights.fit * tArea[at] * away;
    }
    const bendCost = (a: number, b: number, m: number, c: number): number => {
        if (weights.bend === 0) return 0;
        return weights.bend * dist(points[a], points[b]) * angle(normalOf(a, m, b), normalOf(a, b, c));
    };

    // S(a, b | c) for every chord a < b with b − a ≥ 2 and apex c outside a..b; and the m it chose.
    const S = new Float64Array(n * n * n).fill(Infinity);
    const choice = new Int16Array(n * n * n).fill(-1);
    const get = (a: number, b: number, c: number): number => (b - a < 2 ? 0 : S[idx(a, b, c)]);
    for (let span = 2; span <= n - 2; span++) {
        for (let a = 0; a + span < n; a++) {
            const b = a + span;
            for (let c = 0; c < n; c++) {
                if (c >= a && c <= b) continue;
                let best = Infinity, bm = -1;
                for (let m = a + 1; m < b; m++) {
                    const v = triCost[idx(a, m, b)] + bendCost(a, b, m, c) + get(a, m, b) + get(m, b, a);
                    if (v < best) { best = v; bm = m; }
                }
                S[idx(a, b, c)] = best; choice[idx(a, b, c)] = bm;
            }
        }
    }
    // The whole polygon: the triangle on the closing chord (0, n − 1) has no triangle beyond it.
    let best = Infinity, top = -1;
    for (let m = 1; m < n - 1; m++) {
        const v = triCost[idx(0, m, n - 1)] + get(0, m, n - 1) + get(m, n - 1, 0);
        if (v < best) { best = v; top = m; }
    }
    const triangles: [number, number, number][] = [[0, top, n - 1]];
    const stack: [number, number, number][] = [[0, top, n - 1], [top, n - 1, 0]];
    while (stack.length) {
        const [a, b, c] = stack.pop()!;
        if (b - a < 2) continue;
        const m = choice[idx(a, b, c)];
        triangles.push([a, m, b]);
        stack.push([a, m, b], [m, b, a]);
    }
    return { triangles, cost: best, sense };
}

/** The total cost of a given triangulation, scored the same way (for checking the search against brute force). */
export function scoreTriangulation(points: V3[], normals: V3[], weights: PatchWeights, triangles: [number, number, number][], sense: 1 | -1): number {
    const nrm = (t: [number, number, number]): V3 => {
        const [i, j, k] = [...t].sort((x, y) => x - y);
        const c = cross(sub(points[j], points[i]), sub(points[k], points[i]));
        const l = len(c);
        return l > 1e-14 ? [sense * c[0] / l, sense * c[1] / l, sense * c[2] / l] : [0, 0, 0];
    };
    let total = 0;
    const byChord = new Map<string, number[]>();
    triangles.forEach((t, ti) => {
        const [i, j, k] = [...t].sort((x, y) => x - y);
        const nt = nrm(t);
        const area = len(cross(sub(points[j], points[i]), sub(points[k], points[i]))) / 2;
        if (len(nt) > 0) total += weights.fit * area * (3 - dot(nt, normals[i]) - dot(nt, normals[j]) - dot(nt, normals[k])) / 3;
        for (const [a, b] of [[i, j], [j, k], [i, k]]) {
            if (b - a === 1 || (a === 0 && b === points.length - 1)) continue;
            const key = `${a},${b}`;
            (byChord.get(key) ?? byChord.set(key, []).get(key)!).push(ti);
        }
    });
    for (const [key, ts] of byChord) {
        if (ts.length !== 2) continue;
        const [a, b] = key.split(',').map(Number);
        total += weights.bend * dist(points[a], points[b]) * angle(nrm(triangles[ts[0]]), nrm(triangles[ts[1]]));
    }
    return total;
}
