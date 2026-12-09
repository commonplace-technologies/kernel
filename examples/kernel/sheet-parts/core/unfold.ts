/**
 * Lays a patch flat: its triangles are rotated about the chords they share
 * into one plane, by a breadth-first walk of the triangles' adjacency tree
 * from the largest. Each new corner is placed from its two distances to
 * the chord's ends (the two circles' intersection), on the far side of the
 * chord from the triangle already laid. Lengths and angles are kept
 * exactly; the outline can still cross itself, which `selfCrossings` finds.
 */
import type { Patch } from './patch';
import { cross, dist, dot, sub, unit, type V2, type V3 } from './vec';

export interface Fold {
    /** Polygon indices of the chord's ends. */
    a: number;
    b: number;
    /** Signed fold angle in radians: positive is a valley seen from the outside, negative a mountain. */
    angle: number;
}

export interface FlatPart {
    /** 2D position of each polygon point, the outside facing up (counterclockwise outline). */
    flat: V2[];
    folds: Fold[];
}

function placeThird(pa: V2, pb: V2, la: number, lb: number, side: number): V2 {
    const d = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    if (d === 0) return [pa[0], pa[1]];
    const x = (la * la - lb * lb + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, la * la - x * x));
    const ux = (pb[0] - pa[0]) / d, uy = (pb[1] - pa[1]) / d;
    return [pa[0] + ux * x - side * uy * h, pa[1] + uy * x + side * ux * h];
}

export function unfoldPatch(points: V3[], patch: Patch): FlatPart {
    const tris = patch.triangles;
    const n = points.length;
    const byChord = new Map<number, number[]>();
    tris.forEach((t, ti) => {
        for (let e = 0; e < 3; e++) {
            const a = t[e], b = t[(e + 1) % 3];
            const key = Math.min(a, b) * n + Math.max(a, b);
            (byChord.get(key) ?? byChord.set(key, []).get(key)!).push(ti);
        }
    });
    const normalOf = (t: [number, number, number]): V3 => {
        const [i, j, k] = t;
        const c = unit(cross(sub(points[j], points[i]), sub(points[k], points[i])));
        return [patch.sense * c[0], patch.sense * c[1], patch.sense * c[2]];
    };
    const flat: (V2 | null)[] = new Array(n).fill(null);
    let first = 0, biggest = -1;
    tris.forEach((t, ti) => {
        const a = dist(points[t[0]], points[t[1]]) * dist(points[t[0]], points[t[2]]);
        if (a > biggest) { biggest = a; first = ti; }
    });
    // Lay the first triangle with the outside up: increasing indices run counterclockwise when sense is +1.
    const [i0, j0, k0] = tris[first];
    flat[i0] = [0, 0];
    flat[j0] = [dist(points[i0], points[j0]), 0];
    flat[k0] = placeThird(flat[i0]!, flat[j0]!, dist(points[i0], points[k0]), dist(points[j0], points[k0]), patch.sense);
    const folds: Fold[] = [];
    const done = new Set([first]);
    const queue = [first];
    while (queue.length) {
        const ti = queue.shift()!;
        const t = tris[ti];
        for (let e = 0; e < 3; e++) {
            const a = t[e], b = t[(e + 1) % 3];
            const key = Math.min(a, b) * n + Math.max(a, b);
            for (const ui of byChord.get(key) ?? []) {
                if (done.has(ui)) continue;
                done.add(ui);
                const u = tris[ui];
                const w = u.find((x) => x !== a && x !== b)!;
                const c = t.find((x) => x !== a && x !== b)!;
                const pa = flat[a]!, pb = flat[b]!, pc = flat[c]!;
                const sideOfC = Math.sign((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])) || 1;
                flat[w] = placeThird(pa, pb, dist(points[a], points[w]), dist(points[b], points[w]), -sideOfC);
                const n1 = normalOf(t), n2 = normalOf(u);
                const axis = unit(sub(points[b], points[a]));
                const sin = dot(cross(n1, n2), axis), cos = dot(n1, n2);
                // Seen from outside, turning away from the viewer across the chord is a mountain.
                const toW = sub(points[w], points[a]);
                const valley = dot(n1, toW) > 0;
                const ang = Math.abs(Math.atan2(sin, cos));
                folds.push({ a, b, angle: valley ? ang : -ang });
                queue.push(ui);
            }
        }
    }
    return { flat: flat.map((p) => p ?? [0, 0]), folds };
}

/** Pairs of outline sides that cross (sides sharing a corner are skipped). */
export function selfCrossings(flat: V2[]): number {
    const n = flat.length;
    const seg = (i: number): [V2, V2] => [flat[i], flat[(i + 1) % n]];
    const orient = (a: V2, b: V2, c: V2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let count = 0;
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const [p, q] = seg(i), [r, s] = seg(j);
        const eps = 1e-9 * (1 + Math.abs(p[0]) + Math.abs(p[1]));
        const d1 = orient(r, s, p), d2 = orient(r, s, q), d3 = orient(p, q, r), d4 = orient(p, q, s);
        if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) count++;
    }
    return count;
}

/** Signed area of a 2D outline (positive counterclockwise). */
export function signedArea(flat: V2[]): number {
    let a = 0;
    for (let i = 0; i < flat.length; i++) { const p = flat[i], q = flat[(i + 1) % flat.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return a / 2;
}
