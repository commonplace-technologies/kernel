/**
 * Lawson flips at a face's slivers, so a mesh is not written folded flat.
 *
 * A face the reader joined from many facets can have runs of corners
 * that lie nearly on one line. Triangulated by ear clipping (earcut), it
 * gets slivers across those runs: triangles whose three corners are
 * almost in line, so which way one faces is rounding noise. Two slivers
 * of neighboring faces can then lie back to back along the edge the faces
 * share, and a reader that joins the mesh's triangles again (ours among
 * them) finds one folded flat onto the other and leaves both out: a closed
 * body comes back open (the openNURBS example files' solid handle and
 * fluted cup).
 *
 * A sliver here is a triangle whose height over its longest side is less
 * than `PLANARITY_REL` of that side, the band within which the reader
 * joins facets into one plane: moving a corner within the band can turn
 * such a triangle over. An edge of a
 * sliver inside its face is flipped, as in a Delaunay triangulation, where
 * the two triangles it divides make a quadrilateral whose other diagonal
 * gives them a larger smallest angle and both triangles still face the
 * way the face does. Every flip makes the smallest angle of the two
 * triangles larger, so the flips end. No point moves, no edge of a face's
 * outline changes, and a triangle that is not a sliver, or next to one,
 * is not touched.
 * @internal
 */
import { PLANARITY_REL } from '@commonplace-technologies/kernel/internal';

type V3 = [number, number, number];

/**
 * Flip edges of slivers within faces of `tris` (three corner indices
 * into `positions`, flat `x, y, z`, per triangle) where a flip gives the
 * two triangles it divides a larger smallest angle; `face` is each triangle's face. `tris` is rewritten in
 * place. Returns how many edges were flipped.
 * @internal
 */
export function flipSlivers(tris: number[], positions: ArrayLike<number>, face: ArrayLike<number>): number {
    const n = tris.length / 3;
    const P = (i: number): V3 => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    const corner = (t: number, k: number) => tris[3 * t + (k % 3)];
    const normalOf = (t: number): V3 => triNormal(P(corner(t, 0)), P(corner(t, 1)), P(corner(t, 2)));
    // Each face's normal: its triangles' cross products summed (twice its area along the normal).
    const faceNormal = new Map<number, V3>();
    for (let t = 0; t < n; t++) {
        const c = normalOf(t);
        const s = faceNormal.get(face[t]) ?? [0, 0, 0];
        faceNormal.set(face[t], [s[0] + c[0], s[1] + c[1], s[2] + c[2]]);
    }
    // Directed edge a→b → the triangle that runs it.
    const key = (a: number, b: number) => `${a},${b}`;
    const byEdge = new Map<string, number>();
    const index = (t: number, on: boolean) => {
        for (let k = 0; k < 3; k++) {
            if (on) byEdge.set(key(corner(t, k), corner(t, k + 1)), t);
            else byEdge.delete(key(corner(t, k), corner(t, k + 1)));
        }
    };
    for (let t = 0; t < n; t++) index(t, true);
    // A sliver: an angle narrower than the plane band the reader joins facets within, so that moving a corner
    // within the band can turn the triangle over.
    const isSliver = (t: number): boolean => flatness(P(corner(t, 0)), P(corner(t, 1)), P(corner(t, 2))) < PLANARITY_REL;
    // The flip of `t`'s edge k that gives the larger smallest angle, or null.
    const flipOf = (t: number, k: number): { u: number; t3: number[]; u3: number[]; gain: number } | null => {
        const a = corner(t, k), b = corner(t, k + 1), c = corner(t, k + 2);
        const u = byEdge.get(key(b, a));
        if (u === undefined || u === t || face[u] !== face[t]) return null;
        let d = -1;
        for (let j = 0; j < 3; j++) if (corner(u, j) !== a && corner(u, j) !== b) d = corner(u, j);
        if (d < 0 || d === c || byEdge.has(key(c, d)) || byEdge.has(key(d, c))) return null;
        // (a, b, c) and (b, a, d) become (a, d, c) and (d, b, c).
        const nf = faceNormal.get(face[t])!;
        const [pa, pb, pc, pd] = [P(a), P(b), P(c), P(d)];
        if (dot(triNormal(pa, pd, pc), nf) <= 0 || dot(triNormal(pd, pb, pc), nf) <= 0) return null;
        const before = Math.min(smallestAngle(pa, pb, pc), smallestAngle(pb, pa, pd));
        const after = Math.min(smallestAngle(pa, pd, pc), smallestAngle(pd, pb, pc));
        return after > before ? { u, t3: [a, d, c], u3: [d, b, c], gain: after - before } : null;
    };

    let flips = 0;
    const queue: number[] = [];
    for (let t = 0; t < n; t++) if (isSliver(t)) queue.push(t);
    while (queue.length) {
        const t = queue.pop()!;
        if (!isSliver(t)) continue;
        let best: ReturnType<typeof flipOf> = null;
        for (let k = 0; k < 3; k++) {
            const f = flipOf(t, k);
            if (f && (!best || f.gain > best.gain)) best = f;
        }
        if (!best) continue;
        index(t, false);
        index(best.u, false);
        for (let j = 0; j < 3; j++) { tris[3 * t + j] = best.t3[j]; tris[3 * best.u + j] = best.u3[j]; }
        index(t, true);
        index(best.u, true);
        flips++;
        // Either may still be a sliver.
        queue.push(t, best.u);
    }
    return flips;
}

/** Twice the triangle's area along its normal (not unit). */
function triNormal(a: V3, b: V3, c: V3): V3 {
    const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

function dot(a: V3, b: V3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** The triangle's smallest angle, in radians; 0 where two corners are one point. */
function smallestAngle(a: V3, b: V3, c: V3): number {
    let least = Math.PI;
    for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]] as [V3, V3, V3][]) {
        const u: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v: V3 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        const l = Math.hypot(...u) * Math.hypot(...v);
        if (!(l > 0)) return 0;
        least = Math.min(least, Math.acos(Math.max(-1, Math.min(1, dot(u, v) / l))));
    }
    return least;
}

/** The triangle's height over its longest side, over that side's length: 0 for three corners in line. */
function flatness(a: V3, b: V3, c: V3): number {
    const sides = [[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
    const longest = Math.max(...sides);
    return longest > 0 ? Math.hypot(...triNormal(a, b, c)) / (longest * longest) : 0;
}
