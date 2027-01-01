/**
 * Pairing the triangles at an edge more than two of them share, where
 * solids touch along it.
 *
 * A mesh file may write two closed solids that touch along an edge (two
 * blocks edge to edge, a ring resting in a groove) with one set of
 * points: the edge is then used by four triangles, or six. Each solid's
 * two triangles there bound a wedge of its inside, and round the edge the
 * wedges do not overlap: sorted by the angle they leave the edge at, the
 * triangles pair off with their neighbors, each pair one solid's wedge.
 * Paired so, the solids stay apart along the edge (they only touch), and
 * each is closed. Without the pairing the edge is cut and every triangle
 * at it left with an open side.
 * @module
 */
import { hypot3 } from '../../math/hypot';
import * as libm from '../../math/fdlibm';

type V = [number, number, number];

/** A triangle at the edge: the angle it leaves the edge at, its third corner and how far off the edge that is, and which way round the inside lies from it. */
interface Read { t: number; angle: number; corner: number; reach: number; inward: number }

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * For the triangles `ts` of `tris` (three point indices each, into
 * `positions`) that all use the edge from point `a` to point `b`: each
 * triangle's partner, the other side of the wedge of inside it bounds,
 * as its winding says (the inside behind each triangle's front, its
 * corners counterclockwise seen from the front). `null` when the count is
 * odd, one triangle is stated twice (which the build reads as a region
 * stated twice), or neither pairing of neighbors gives every pair an
 * inside between its two triangles (the windings do not say).
 *
 * Where a side of one solid lies on a side of the other, two triangles
 * leave the edge at one angle but for the corners' rounding, `tol`, which
 * puts either of them first. They are read back to back: the one with its
 * inside behind it round the edge, then the one with its inside ahead
 * (Thingi10K 424214).
 * @internal
 */
export function wedgePairs(positions: ArrayLike<number>, tris: ArrayLike<number>, ts: readonly number[], a: number, b: number, tol: number): Map<number, number> | null {
    if (ts.length < 4 || ts.length % 2 !== 0) return null;
    const at = (i: number): V => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    const pa = at(a), pb = at(b);
    const axis = sub(pb, pa);
    const len = hypot3(axis[0], axis[1], axis[2]);
    if (!(len > 0)) return null;
    const e: V = [axis[0] / len, axis[1] / len, axis[2] / len];
    const read: Read[] = [];
    let ref: V | null = null, side: V | null = null;
    for (const t of ts) {
        const c = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]].find((v) => v !== a && v !== b);
        if (c === undefined) return null;
        const pc = at(c);
        const off = sub(pc, pa);
        const along = dot(off, e);
        const u0: V = [off[0] - along * e[0], off[1] - along * e[1], off[2] - along * e[2]];
        const ul = hypot3(u0[0], u0[1], u0[2]);
        if (!(ul > 0)) return null;
        const u: V = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
        if (!ref) { ref = u; side = cross(e, u); }
        const angle = libm.atan2(dot(u, side!), dot(u, ref));
        const p0 = at(tris[t * 3]), p1 = at(tris[t * 3 + 1]), p2 = at(tris[t * 3 + 2]);
        const n = cross(sub(p1, p0), sub(p2, p0));
        // Which way round the edge the inside lies from this triangle: + toward a larger angle.
        const inward = -dot(n, cross(e, u));
        if (inward === 0) return null;
        read.push({ t, angle, corner: c, reach: ul, inward });
    }
    read.sort((x, y) => x.angle - y.angle);
    for (let i = 1; i < read.length; i++) if (read[i].angle === read[i - 1].angle && read[i].corner === read[i - 1].corner) return null;
    return pairOff(backToBack(read, len, tol));
}

/**
 * `read` with each two neighbors at one angle to `tol` that would bound a wedge
 * of no thickness put the other way round, as two solids touching there. An
 * angle is as sure as the corners are over the shorter of the edge (`len`) and
 * the triangle's reach.
 */
function backToBack(read: readonly Read[], len: number, tol: number): Read[] {
    const out = [...read];
    for (let i = 0; i < out.length; i++) {
        const j = (i + 1) % out.length, p = out[i], q = out[j];
        const turn = q.angle - p.angle + (j === 0 ? 2 * Math.PI : 0);
        if (p.inward < 0 || q.inward > 0 || turn * Math.min(len, p.reach, q.reach) > tol) continue;
        out[i] = q;
        out[j] = p;
        i++;
    }
    return out;
}

/** Each triangle's partner, pairing neighbors round the edge so that every pair holds inside between them; else `null`. */
function pairOff(read: readonly Read[]): Map<number, number> | null {
    const m = read.length;
    for (const offset of [0, 1]) {
        const pairs = new Map<number, number>();
        let ok = true;
        for (let i = offset; i < m + offset && ok; i += 2) {
            const p = read[i % m], q = read[(i + 1) % m];
            ok = p.inward > 0 && q.inward < 0;
            pairs.set(p.t, q.t);
            pairs.set(q.t, p.t);
        }
        if (ok) return pairs;
    }
    return null;
}
