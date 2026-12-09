/**
 * Flat fins in a recombined boundary: fragments in one plane whose two
 * sides cancel, found before the boundary is welded and zipped.
 *
 * Where an operand has two shells placed face to face (an STL whose
 * parts are stacked, Thingi10K 40921) the BSP keeps both touching faces,
 * one facing each way. A cut through them leaves the pair hanging on the
 * cut's wall: a fin, two faces on the same corners back to back.
 * `cancelFins` and `cancelFlatShells` (AssembleBrep.ts) remove such a pair
 * only when its triangles match corner for corner, or when it is closed on
 * its own. A fin hanging on an edge is not closed on its own when the two
 * sides were split differently along that edge (one side has a corner on
 * it the other does not), and it assembled into a solid with a fin, which
 * validator rule 36 refuses.
 *
 * A set of fragments in one plane encloses no material when its oriented
 * boundary cancels: every edge, split at every corner of the set lying on
 * it, is used once each way. Such a set is dropped before the weld, and
 * the crack zip (`resolveTJunctions`) then closes the faces it hung on.
 * Both sides must be present (fragments facing each way), so a real flat
 * face, which faces one way only, is never tested; and their planes must
 * be one plane over the group's extent, not only within the tolerance at
 * its corners (a thin fold between two planes is no fin, `onePlane`).
 *
 * @module
 */
import type { BspPolygon } from './BspTree';
import { createVertexWeld } from './VertexWeld';
import { hypot3 } from '../math/hypot';

/** A coplanar group past this many corners is not tested (a fin is a handful of fragments). */
const MAX_GROUP_VERTICES = 4096;

/**
 * The indices in `polygons` of every fragment that belongs to a flat fin.
 * `weldEpsilon` is the assembly's weld; `tolerance` the distance within
 * which a corner lies in a plane or on an edge.
 * @internal
 */
export function flatFinFragments(polygons: readonly BspPolygon[], weldEpsilon: number, tolerance: number): number[] {
    const n = polygons.length;
    if (n < 2) return [];
    const weld = createVertexWeld(weldEpsilon);
    const idx = polygons.map((p) => p.vertices.map(weld.indexOf));
    const pos = weld.positions;
    const unit = polygons.map((p) => {
        const len = p.normal.length();
        return len > 0 ? [p.normal.x / len, p.normal.y / len, p.normal.z / len] : null;
    });
    const offPlane = (p: number, v: number): number => {
        const u = unit[p]!;
        const o = polygons[p].vertices[0];
        return Math.abs(u[0] * (pos[3 * v] - o.x) + u[1] * (pos[3 * v + 1] - o.y) + u[2] * (pos[3 * v + 2] - o.z));
    };
    const coplanar = (p: number, q: number): boolean =>
        unit[p] !== null && unit[q] !== null
        && idx[q].every((v) => offPlane(p, v) <= tolerance)
        && idx[p].every((v) => offPlane(q, v) <= tolerance);

    // Fragments joined when they share a corner and lie in one plane.
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (i: number): number => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
    };
    const byVertex = new Map<number, number[]>();
    for (let p = 0; p < n; p++) {
        if (idx[p].length < 3 || !unit[p]) continue;
        for (const v of new Set(idx[p])) {
            const on = byVertex.get(v);
            if (on) on.push(p); else byVertex.set(v, [p]);
        }
    }
    for (const on of byVertex.values()) {
        for (let i = 0; i < on.length; i++) {
            for (let j = i + 1; j < on.length; j++) {
                const p = on[i], q = on[j];
                if (find(p) !== find(q) && coplanar(p, q)) parent[find(p)] = find(q);
            }
        }
    }
    const groups = new Map<number, number[]>();
    for (const p of byVertex.size ? new Set([...byVertex.values()].flat()) : []) {
        const r = find(p);
        const g = groups.get(r);
        if (g) g.push(p); else groups.set(r, [p]);
    }

    const fins: number[] = [];
    for (const g of groups.values()) {
        if (g.length < 2) continue;
        const u0 = unit[g[0]]!;
        if (!g.some((p) => { const u = unit[p]!; return u[0] * u0[0] + u[1] * u0[1] + u[2] * u0[2] < 0; })) continue;
        const all = [...new Set(g.flatMap((p) => idx[p]))];
        if (all.length > MAX_GROUP_VERTICES) continue;
        if (!onePlane(g.map((p) => unit[p]!), all, pos, tolerance)) continue;
        // Corners within the tolerance are one corner: the two sides of a
        // fin are cut by different planes, and their readings of one
        // corner can differ by more than the weld (Thingi10K 40921: 5.5e-6
        // apart on a weld of 1e-6).
        const rep = new Map<number, number>();
        const verts: number[] = [];
        for (const v of all) {
            const same = verts.find((w) => hypot3(pos[3 * v] - pos[3 * w], pos[3 * v + 1] - pos[3 * w + 1], pos[3 * v + 2] - pos[3 * w + 2]) <= tolerance);
            rep.set(v, same ?? v);
            if (same === undefined) verts.push(v);
        }
        if (cancels(g.map((p) => idx[p].map((v) => rep.get(v)!)), verts, pos, tolerance)) fins.push(...g);
    }
    return fins.sort((a, b) => a - b);
}

/**
 * Whether the fragments' planes are one plane across the group: each
 * plane's normal turns from the first's (either way) by no more than the
 * tolerance over the group's extent. Corners alone cannot tell on a thin
 * group: two triangles of different planes meeting at a sharp fold read
 * every corner within the tolerance of both planes (ABC 0007-00079111's
 * box cut: two triangles 0.85 degrees apart, 8e-5 wide on a 5.8e-3
 * base, joined to their neighbors by slivers through corners 1e-6
 * apart), and dropping them opened the fold. A fin's two sides are one
 * face of each shell, in one plane.
 */
function onePlane(units: readonly (readonly number[])[], verts: readonly number[], pos: readonly number[], tolerance: number): boolean {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of verts) {
        for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], pos[3 * v + k]);
            hi[k] = Math.max(hi[k], pos[3 * v + k]);
        }
    }
    const extent = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const u0 = units[0];
    return units.every((u) => hypot3(u[1] * u0[2] - u[2] * u0[1], u[2] * u0[0] - u[0] * u0[2], u[0] * u0[1] - u[1] * u0[0]) * extent <= tolerance);
}

/**
 * Whether the loops' directed edges, each split at every one of `verts`
 * lying inside it (within `tolerance`), are used once each way.
 */
function cancels(loops: readonly (readonly number[])[], verts: readonly number[], pos: readonly number[], tolerance: number): boolean {
    const balance = new Map<string, number>();
    for (const loop of loops) {
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i], b = loop[(i + 1) % loop.length];
            if (a === b) continue;
            const ax = pos[3 * a], ay = pos[3 * a + 1], az = pos[3 * a + 2];
            const dx = pos[3 * b] - ax, dy = pos[3 * b + 1] - ay, dz = pos[3 * b + 2] - az;
            const len2 = dx * dx + dy * dy + dz * dz;
            if (!(len2 > 0)) continue;
            const len = Math.sqrt(len2);
            const inside: [number, number][] = [];
            for (const c of verts) {
                if (c === a || c === b) continue;
                const wx = pos[3 * c] - ax, wy = pos[3 * c + 1] - ay, wz = pos[3 * c + 2] - az;
                const s = (wx * dx + wy * dy + wz * dz) / len;
                if (s <= tolerance || s >= len - tolerance) continue;
                const ox = wy * dz - wz * dy, oy = wz * dx - wx * dz, oz = wx * dy - wy * dx;
                if (hypot3(ox, oy, oz) / len <= tolerance) inside.push([s, c]);
            }
            inside.sort((x, y) => x[0] - y[0]);
            const chain = [a, ...inside.map(([, c]) => c), b];
            for (let k = 0; k + 1 < chain.length; k++) {
                const p = chain[k], q = chain[k + 1];
                if (p === q) continue;
                const key = p < q ? `${p}|${q}` : `${q}|${p}`;
                balance.set(key, (balance.get(key) ?? 0) + (p < q ? 1 : -1));
            }
        }
    }
    for (const c of balance.values()) if (c !== 0) return false;
    return balance.size > 0;
}
