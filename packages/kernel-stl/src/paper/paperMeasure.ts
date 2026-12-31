/**
 * Measuring a paper fit everywhere, not only at the mesh's corners: the
 * largest distance from any point of a set of triangles (or segments) to
 * another set, as a bound that is never under the true value.
 *
 * A distance to a set changes no faster than the point moves (it is
 * 1-Lipschitz), so over a triangle it is at most its value at the
 * centroid plus the centroid's distance to the triangle's farthest corner.
 * The largest distance is found by branch and bound on that Lipschitz
 * bound (the bound of Piyavskii's method, 1972, applied cell by cell): the
 * cell with the largest bound is split in four at its sides' midpoints (a
 * segment in two) until the largest bound is within `margin` of the
 * largest value seen. Where the caller knows a tighter bound it is used
 * too: a distance to one triangle, or to a plane, is convex, so over a
 * cell it is largest at a corner. The bound is what is returned: never
 * under the true largest distance, at most `margin` over it.
 *
 * Distances to a set of triangles are read from a bounding volume
 * hierarchy (axis-aligned boxes, split at the median of the longest axis),
 * each triangle's nearest point by Ericson's closest-point-on-triangle
 * test (Real-Time Collision Detection, 5.1.5).
 * @internal
 */
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { cross, dot, perpendicular, type V3 } from '../stlMath';
import { distanceTo as distanceToSurface, tighten, type Developable } from './paperSurface';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf, minOf, pushAll } from '@commonplace-technologies/kernel/step-support';

/** A point laid on a flat patch's plane within this share of the set's size of the patch counts as on it. */
const FLAT_SHARE = RESOLUTION_REL;

/** A flat patch of a triangle set: its plane, how far its corners stand off it, the patch laid on it, and its outline. */
interface FlatPatch { normal: V3; d: number; dev: number; hair: number; cover: NearestTree | null; outline: NearestTree | null; convex: boolean }

/** The distance from p to a flat patch of several triangles: off its plane, and across it to its outline where p lies beside it. */
function patchDistance(pa: FlatPatch, p: V3): number {
    const e = dot(pa.normal, p) - pa.d;
    const q: V3 = [p[0] - e * pa.normal[0], p[1] - e * pa.normal[1], p[2] - e * pa.normal[2]];
    const across = pa.cover!.distance(q) <= pa.hair ? 0 : pa.outline!.distance(q);
    return hypot2(e, across) + pa.dev;
}

/** Whether triangles laid on a plane (nine numbers each) cover their convex hull: their areas sum to its area (Andrew's monotone chain). */
function isConvex(flat: number[], normal: V3): boolean {
    const e1 = perpendicular(normal), e2 = cross(normal, e1);
    const pts: [number, number][] = [];
    for (let i = 0; i < flat.length; i += 3) pts.push([dot([flat[i], flat[i + 1], flat[i + 2]], e1), dot([flat[i], flat[i + 1], flat[i + 2]], e2)]);
    let area = 0;
    for (let i = 0; i < pts.length; i += 3) {
        const [a, b, c] = [pts[i], pts[i + 1], pts[i + 2]];
        area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    }
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const turn = (o: [number, number], a: [number, number], b: [number, number]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list: [number, number][]): [number, number][] => {
        const h: [number, number][] = [];
        for (const p of list) { while (h.length >= 2 && turn(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop(); h.push(p); }
        h.pop();
        return h;
    };
    const hull = [...half(pts), ...half(pts.slice().reverse())];
    let hullArea = 0;
    for (let i = 0; i < hull.length; i++) { const a = hull[i], b = hull[(i + 1) % hull.length]; hullArea += a[0] * b[1] - b[0] * a[1]; }
    hullArea = Math.abs(hullArea) / 2;
    // Overlapping triangles would sum past the hull; a patch whose triangles overlap is not taken as convex.
    return hullArea > 0 && Math.abs(hullArea - area) <= RESOLUTION_REL * hullArea;
}

/** The most triangles round a corner the fold bound lays flat at once. */
const FAN_MOST = 12;

/**
 * The convex hull of 2D points, counterclockwise (Andrew's monotone chain).
 * @internal
 */
export function convexHull(pts: [number, number][]): [number, number][] {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const turn = (o: [number, number], a: [number, number], b: [number, number]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list: [number, number][]): [number, number][] => {
        const h: [number, number][] = [];
        for (const q of list) { while (h.length >= 2 && turn(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); }
        h.pop();
        return h;
    };
    return [...half(p), ...half(p.reverse())];
}

/** The distance from (x, y) to a convex polygon given counterclockwise: 0 inside. */
function toConvex(hull: [number, number][], x: number, y: number): number {
    let inside = true, best = Infinity;
    for (let i = 0; i < hull.length; i++) {
        const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length], dx = bx - ax, dy = by - ay;
        if (dx * (y - ay) - dy * (x - ax) < 0) inside = false;
        const l = dx * dx + dy * dy, s = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
        best = Math.min(best, hypot2(x - ax - s * dx, y - ay - s * dy));
    }
    return inside ? 0 : best;
}

/**
 * The measure's margin, as a share of the gap: a distance the paper fit
 * measures is at most this share of the gap over the true one.
 * @internal
 */
export const MEASURE_SHARE = 1 / 32;

/** Leaves of the box tree hold at most this many triangles. */
const LEAF = 4;
/** The most cells a branch and bound splits, unless told otherwise, before it returns its bound as it stands (still never under). */
const MAX_SPLITS = 400_000;

/** The squared distance from p to triangle abc (Ericson, Real-Time Collision Detection, 5.1.5), corners read from `t` at `o`. */
function toTriangle(px: number, py: number, pz: number, t: Float64Array, o: number): number {
    const ax = t[o], ay = t[o + 1], az = t[o + 2], bx = t[o + 3], by = t[o + 4], bz = t[o + 5], cx = t[o + 6], cy = t[o + 7], cz = t[o + 8];
    const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
    let qx: number, qy: number, qz: number;
    const vc = d1 * d4 - d3 * d2;
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); qx = ax + v * abx; qy = ay + v * aby; qz = az + v * abz; }
    else if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz; }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); qx = bx + w * (cx - bx); qy = by + w * (cy - by); qz = bz + w * (cz - bz); }
    else {
        const denom = va + vb + vc;
        // A triangle with no area: its nearest point is a corner or on a side, found above; the corners stand in.
        if (!(denom > 0)) return Math.min(apx * apx + apy * apy + apz * apz, bpx * bpx + bpy * bpy + bpz * bpz, cpx * cpx + cpy * cpy + cpz * cpz);
        const v = vb / denom, w = vc / denom;
        qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
    }
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return dx * dx + dy * dy + dz * dz;
}

/** The squared distance from p to segment ab, its ends read from `t` at `o` (a segment is stored as a triangle a, b, b). */
function toSegment(px: number, py: number, pz: number, t: Float64Array, o: number): number {
    const ax = t[o], ay = t[o + 1], az = t[o + 2], dx = t[o + 3] - ax, dy = t[o + 4] - ay, dz = t[o + 5] - az;
    const l = dx * dx + dy * dy + dz * dz;
    const s = l > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l)) : 0;
    const ex = px - ax - s * dx, ey = py - ay - s * dy, ez = pz - az - s * dz;
    return ex * ex + ey * ey + ez * ez;
}

/**
 * A set of triangles (or of segments), nine numbers each (a segment's
 * third corner repeats its second), and the distance from a point to it.
 * @internal
 */
export class NearestTree {
    private readonly t: Float64Array;
    private readonly order: Int32Array;
    /** Per node: box min xyz, max xyz. */
    private box: Float64Array = new Float64Array(0);
    /** Per node: its first triangle and count (a leaf), or -1 and its right child (an inner node, whose left child is the next node). */
    private first: Int32Array = new Int32Array(0);
    private second: Int32Array = new Int32Array(0);
    private stack = new Int32Array(64);
    private readonly near: (px: number, py: number, pz: number, t: Float64Array, o: number) => number;
    private readonly segments: boolean;

    /** Each triangle's flat patch (-1 for a segment set). */
    private readonly patchOf: Int32Array;
    private readonly patches: FlatPatch[] = [];

    /**
     * `segments`, the set is of segments; `flatWithin`, how far a flat
     * patch's corners may stand off its plane (a bound from a patch adds
     * how far they do); 0 takes no patches.
     */
    constructor(corners: ArrayLike<number>, segments = false, flatWithin = 0) {
        this.t = Float64Array.from(corners);
        this.near = segments ? toSegment : toTriangle;
        this.segments = segments;
        const n = this.t.length / 9;
        this.order = Int32Array.from({ length: n }, (_, i) => i);
        this.patchOf = new Int32Array(n).fill(-1);
        if (n > 0) {
            const box: number[] = [], first: number[] = [], second: number[] = [];
            this.build(0, n, box, first, second);
            this.box = Float64Array.from(box); this.first = Int32Array.from(first); this.second = Int32Array.from(second);
        }
        if (!segments && flatWithin > 0 && n > 0) this.findPatches(flatWithin);
    }

    /**
     * Group triangles joined along sides into flat patches: those whose
     * corners lie within `flatWithin` of the first one's plane. A patch of
     * one triangle is kept too.
     */
    private findPatches(flatWithin: number): void {
        const t = this.t, n = t.length / 9;
        let size = 0;
        for (let i = 0; i < t.length; i += 3) size = Math.max(size, Math.abs(t[i]), Math.abs(t[i + 1]), Math.abs(t[i + 2]));
        // Whether a point laid on a patch's plane is on the patch: within a hair of its triangles laid there.
        const hair = FLAT_SHARE * (size || 1);
        const key = (i: number, c: number): string => `${t[9 * i + 3 * c]},${t[9 * i + 3 * c + 1]},${t[9 * i + 3 * c + 2]}`;
        const bySide = new Map<string, number[]>();
        const sideKey = (i: number, c: number): string => { const a = key(i, c), b = key(i, (c + 1) % 3); return a < b ? `${a}|${b}` : `${b}|${a}`; };
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const k = sideKey(i, c), l = bySide.get(k); if (l) l.push(i); else bySide.set(k, [i]); }
        for (let s0 = 0; s0 < n; s0++) {
            if (this.patchOf[s0] >= 0) continue;
            const o = 9 * s0;
            const u: V3 = [t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]], v: V3 = [t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]];
            const nn = cross(u, v), l = hypot3(nn[0], nn[1], nn[2]);
            if (!(l > 0)) continue;
            const normal: V3 = [nn[0] / l, nn[1] / l, nn[2] / l], d = dot(normal, [t[o], t[o + 1], t[o + 2]]);
            const id = this.patches.length, members: number[] = [];
            const fits = (i: number): boolean => { for (let c = 0; c < 3; c++) if (Math.abs(dot(normal, [t[9 * i + 3 * c], t[9 * i + 3 * c + 1], t[9 * i + 3 * c + 2]]) - d) > flatWithin) return false; return true; };
            const stack = [s0];
            this.patchOf[s0] = id;
            while (stack.length) {
                const i = stack.pop()!;
                members.push(i);
                for (let c = 0; c < 3; c++) for (const j of bySide.get(sideKey(i, c))!) if (this.patchOf[j] < 0 && fits(j)) { this.patchOf[j] = id; stack.push(j); }
            }
            // The patch laid on its plane, and its outline: the sides it holds once.
            const flatCorners: number[] = [], outline: number[] = [];
            let dev = 0;
            for (const i of members) for (let c = 0; c < 3; c++) {
                const p: V3 = [t[9 * i + 3 * c], t[9 * i + 3 * c + 1], t[9 * i + 3 * c + 2]], e = dot(normal, p) - d;
                dev = Math.max(dev, Math.abs(e));
                flatCorners.push(p[0] - e * normal[0], p[1] - e * normal[1], p[2] - e * normal[2]);
            }
            const inPatch = new Set(members);
            members.forEach((i, m) => {
                for (let c = 0; c < 3; c++) {
                    if (bySide.get(sideKey(i, c))!.filter((j) => inPatch.has(j)).length !== 1) continue;
                    const a = 9 * m + 3 * c, b = 9 * m + 3 * ((c + 1) % 3);
                    pushAll(outline, [...flatCorners.slice(a, a + 3), ...flatCorners.slice(b, b + 3), ...flatCorners.slice(b, b + 3)]);
                }
            });
            this.patches.push({
                normal, d, dev, hair,
                cover: members.length > 1 ? new NearestTree(flatCorners) : null,
                outline: members.length > 1 ? new NearestTree(outline, true) : null,
                convex: members.length > 1 && isConvex(flatCorners, normal),
            });
        }
    }

    /**
     * A bound from the flat patch nearest the cell's centroid: where the
     * cell, laid on the patch's plane, lies inside the patch (its centroid
     * on the patch, and farther from the patch's outline than from any of
     * its corners), the distance to the patch is the distance to its plane,
     * which is convex, plus how far the patch's own corners stand off it.
     */
    private flatBound(cell: Float64Array, k: number): number {
        if (!this.patches.length) return Infinity;
        let cx = 0, cy = 0, cz = 0;
        for (let c = 0; c < k; c++) { cx += cell[3 * c]; cy += cell[3 * c + 1]; cz += cell[3 * c + 2]; }
        cx /= k; cy /= k; cz /= k;
        const j = this.nearest([cx, cy, cz]).index, pa = j >= 0 ? this.patches[this.patchOf[j]] : undefined;
        if (!pa?.cover || !pa.outline) return Infinity;
        const e = pa.normal[0] * cx + pa.normal[1] * cy + pa.normal[2] * cz - pa.d;
        const q: V3 = [cx - e * pa.normal[0], cy - e * pa.normal[1], cz - e * pa.normal[2]];
        if (pa.cover.distance(q) > pa.hair) return Infinity;
        let r = 0, far = 0;
        for (let c = 0; c < k; c++) {
            r = Math.max(r, hypot3(cell[3 * c] - cx, cell[3 * c + 1] - cy, cell[3 * c + 2] - cz));
            far = Math.max(far, Math.abs(pa.normal[0] * cell[3 * c] + pa.normal[1] * cell[3 * c + 1] + pa.normal[2] * cell[3 * c + 2] - pa.d));
        }
        if (pa.outline.distance(q) <= r) return Infinity;
        return far + pa.dev;
    }

    get size(): number { return this.order.length; }

    private build(lo: number, hi: number, box: number[], first: number[], second: number[]): number {
        const node = first.length, t = this.t, ord = this.order;
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for (let i = lo; i < hi; i++) for (let k = 0; k < 3; k++) {
            const o = 9 * ord[i] + 3 * k;
            x0 = Math.min(x0, t[o]); y0 = Math.min(y0, t[o + 1]); z0 = Math.min(z0, t[o + 2]);
            x1 = Math.max(x1, t[o]); y1 = Math.max(y1, t[o + 1]); z1 = Math.max(z1, t[o + 2]);
        }
        box.push(x0, y0, z0, x1, y1, z1);
        first.push(lo); second.push(hi - lo);
        if (hi - lo <= LEAF) return node;
        const ax = x1 - x0 >= y1 - y0 && x1 - x0 >= z1 - z0 ? 0 : y1 - y0 >= z1 - z0 ? 1 : 2;
        const key = (i: number): number => t[9 * i + ax] + t[9 * i + 3 + ax] + t[9 * i + 6 + ax];
        const part = Array.from(ord.subarray(lo, hi)).sort((a, b) => key(a) - key(b));
        ord.set(part, lo);
        const mid = (lo + hi) >> 1;
        this.build(lo, mid, box, first, second);
        const right = this.build(mid, hi, box, first, second);
        first[node] = -1; second[node] = right;
        return node;
    }

    /** The squared distance from p to node n's box. */
    private boxDist2(n: number, px: number, py: number, pz: number): number {
        const b = this.box, o = 6 * n;
        const dx = Math.max(b[o] - px, 0, px - b[o + 3]), dy = Math.max(b[o + 1] - py, 0, py - b[o + 4]), dz = Math.max(b[o + 2] - pz, 0, pz - b[o + 5]);
        return dx * dx + dy * dy + dz * dz;
    }

    /** The distance from p to the nearest triangle; `Infinity` for an empty set. */
    distance(p: V3): number {
        return this.nearest(p).distance;
    }

    /** The distance from p to triangle `i` alone. */
    distanceTo(p: V3, i: number): number {
        return Math.sqrt(this.near(p[0], p[1], p[2], this.t, 9 * i));
    }

    /**
     * A bound on the largest distance from a point of a cell (its corners, `k` of them, at the start of
     * `cell`) to the set: the distance to one triangle is convex, so over the cell it is largest at a
     * corner, and the set is no farther than any one of its triangles. The triangles tried are those
     * nearest the corners, then their flat patches; it stops once the bound is at or under `settled`.
     */
    cellBound(cell: Float64Array, k: number, settled = -Infinity): number {
        const tried: number[] = [];
        for (let c = 0; c < k; c++) { const j = this.nearest([cell[3 * c], cell[3 * c + 1], cell[3 * c + 2]]).index; if (j >= 0 && !tried.includes(j)) tried.push(j); }
        let best = Infinity;
        const patches = new Set<number>();
        for (const j of tried) {
            let far = 0;
            for (let c = 0; c < k && far < best; c++) far = Math.max(far, Math.sqrt(this.near(cell[3 * c], cell[3 * c + 1], cell[3 * c + 2], this.t, 9 * j)));
            best = Math.min(best, far);
            if (this.patchOf[j] >= 0) patches.add(this.patchOf[j]);
        }
        if (best <= settled) return best;
        // A convex flat patch is a convex set too: the distance to it is largest at a corner of the cell.
        for (const id of patches) {
            const pa = this.patches[id];
            if (!pa.convex) continue;
            let far = 0;
            for (let c = 0; c < k && far < best; c++) far = Math.max(far, patchDistance(pa, [cell[3 * c], cell[3 * c + 1], cell[3 * c + 2]]));
            best = Math.min(best, far);
        }
        if (best <= settled) return best;
        best = Math.min(best, this.flatBound(cell, k));
        return best <= settled || this.segments ? best : Math.min(best, this.foldBound(cell, k, tried, settled));
    }

    /** Per triangle corner, its corner's id (corners equal in all three numbers share one); built when first asked. */
    private cornerId: Int32Array | null = null;
    /** Per corner id, the triangles that have it. */
    private fans: number[][] = [];

    private corners(): Int32Array {
        if (this.cornerId) return this.cornerId;
        const t = this.t, ids = new Map<string, number>(), out = new Int32Array(t.length / 3);
        for (let c = 0; c < out.length; c++) {
            const key = `${t[3 * c]},${t[3 * c + 1]},${t[3 * c + 2]}`;
            let id = ids.get(key);
            if (id === undefined) { id = this.fans.length; ids.set(key, id); this.fans.push([]); }
            out[c] = id;
            this.fans[id].push(Math.floor(c / 3));
        }
        return (this.cornerId = out);
    }

    /**
     * A bound for a cell that lies over the fold between triangles of a
     * curved set, which no one triangle or flat patch settles: a few
     * triangles that meet (those nearest the cell's corners, or the fan of
     * a corner they share) laid on their mean plane. Where they lie there
     * without overlap and cover their convex hull, every point of that hull
     * is within `dev` (how far their corners stand off the plane) of the
     * set, and the distance to the hull, a convex set, is largest at a
     * corner of the cell.
     */
    private foldBound(cell: Float64Array, k: number, tried: number[], settled: number): number {
        if (tried.length < 2) return Infinity;
        const id = this.corners();
        const sets: number[][] = [tried];
        const shared = new Map<number, number>();
        for (const j of tried) for (let c = 0; c < 3; c++) shared.set(id[3 * j + c], (shared.get(id[3 * j + c]) ?? 0) + 1);
        for (const [v, n] of shared) if (n >= 2 && this.fans[v].length <= FAN_MOST) sets.push(this.fans[v]);
        let best = Infinity;
        for (const set of sets) {
            best = Math.min(best, this.laidBound(cell, k, set, best));
            if (best <= settled) break;
        }
        return best;
    }

    /** The fold bound from one set of triangles (`foldBound`); `Infinity` where they do not cover their hull, laid flat. */
    private laidBound(cell: Float64Array, k: number, set: number[], enough: number): number {
        const t = this.t, n: V3 = [0, 0, 0];
        for (const j of set) {
            const o = 9 * j, nn = cross([t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]], [t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]]);
            // Area-weighted, each turned to the first's side: a fan folded past a right angle is not flat enough to use.
            const s = dot(nn, n) < 0 ? -1 : 1;
            n[0] += s * nn[0]; n[1] += s * nn[1]; n[2] += s * nn[2];
        }
        const nl = hypot3(n[0], n[1], n[2]);
        if (!(nl > 0)) return Infinity;
        const normal: V3 = [n[0] / nl, n[1] / nl, n[2] / nl];
        let d = 0;
        for (const j of set) for (let c = 0; c < 3; c++) d += dot(normal, [t[9 * j + 3 * c], t[9 * j + 3 * c + 1], t[9 * j + 3 * c + 2]]);
        d /= 3 * set.length;
        const flat: number[] = [];
        let dev = 0;
        for (const j of set) for (let c = 0; c < 3; c++) {
            const o = 9 * j + 3 * c, e = dot(normal, [t[o], t[o + 1], t[o + 2]]) - d;
            dev = Math.max(dev, Math.abs(e));
            flat.push(t[o] - e * normal[0], t[o + 1] - e * normal[1], t[o + 2] - e * normal[2]);
        }
        if (dev >= enough || !isConvex(flat, normal)) return Infinity;
        const e1 = perpendicular(normal), e2 = cross(normal, e1);
        const pts: [number, number][] = [];
        for (let i = 0; i < flat.length; i += 3) pts.push([flat[i] * e1[0] + flat[i + 1] * e1[1] + flat[i + 2] * e1[2], flat[i] * e2[0] + flat[i + 1] * e2[1] + flat[i + 2] * e2[2]]);
        const hull = convexHull(pts);
        let far = 0;
        for (let c = 0; c < k && far + dev < enough; c++) {
            const p: V3 = [cell[3 * c], cell[3 * c + 1], cell[3 * c + 2]], e = dot(normal, p) - d;
            far = Math.max(far, hypot2(e, toConvex(hull, dot(p, e1), dot(p, e2))));
        }
        return far + dev;
    }

    /** Whether some triangle lies within `r` of p: the nearest search, stopped at the first one found. */
    within(p: V3, r: number): boolean {
        if (this.order.length === 0) return false;
        const px = p[0], py = p[1], pz = p[2], r2 = r * r, first = this.first, second = this.second, t = this.t, ord = this.order;
        let top = 0, stack = this.stack;
        stack[top++] = 0;
        while (top > 0) {
            const n = stack[--top];
            if (this.boxDist2(n, px, py, pz) > r2) continue;
            if (first[n] >= 0) {
                for (let i = first[n], e = i + second[n]; i < e; i++) if (this.near(px, py, pz, t, 9 * ord[i]) <= r2) return true;
                continue;
            }
            const l = n + 1, rt = second[n];
            if (top + 2 > stack.length) { const grown = new Int32Array(2 * stack.length); grown.set(stack); this.stack = stack = grown; }
            if (this.boxDist2(l, px, py, pz) < this.boxDist2(rt, px, py, pz)) { stack[top++] = rt; stack[top++] = l; } else { stack[top++] = l; stack[top++] = rt; }
        }
        return false;
    }

    /** The nearest triangle to p and its distance; index -1 and `Infinity` for an empty set. */
    nearest(p: V3): { distance: number; index: number } {
        if (this.order.length === 0) return { distance: Infinity, index: -1 };
        const px = p[0], py = p[1], pz = p[2], first = this.first, second = this.second, t = this.t, ord = this.order;
        let best = Infinity, index = -1, top = 0, stack = this.stack;
        stack[top++] = 0;
        while (top > 0) {
            const n = stack[--top];
            if (this.boxDist2(n, px, py, pz) >= best) continue;
            if (first[n] >= 0) {
                for (let i = first[n], e = i + second[n]; i < e; i++) {
                    const d = this.near(px, py, pz, t, 9 * ord[i]);
                    if (d < best) { best = d; index = ord[i]; }
                }
                continue;
            }
            const l = n + 1, r = second[n];
            if (top + 2 > stack.length) { const grown = new Int32Array(2 * stack.length); grown.set(stack); this.stack = stack = grown; }
            // Nearer child last, so it is searched first.
            if (this.boxDist2(l, px, py, pz) < this.boxDist2(r, px, py, pz)) { stack[top++] = r; stack[top++] = l; } else { stack[top++] = l; stack[top++] = r; }
        }
        return { distance: Math.sqrt(best), index };
    }
}

/** A binary max-heap of cells keyed by their bound. */
class CellHeap {
    private readonly k: number[] = [];
    private readonly c: Float64Array[] = [];
    get size(): number { return this.k.length; }
    top(): number { return this.k[0]; }
    push(key: number, cell: Float64Array): void {
        const k = this.k, c = this.c;
        let i = k.length;
        k.push(key); c.push(cell);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (k[p] >= k[i]) break;
            [k[p], k[i]] = [k[i], k[p]]; [c[p], c[i]] = [c[i], c[p]];
            i = p;
        }
    }
    pop(): Float64Array {
        const k = this.k, c = this.c, out = c[0];
        const lk = k.pop()!, lc = c.pop()!;
        if (k.length) {
            k[0] = lk; c[0] = lc;
            for (let i = 0; ;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < k.length && k[l] > k[m]) m = l;
                if (r < k.length && k[r] > k[m]) m = r;
                if (m === i) break;
                [k[m], k[i]] = [k[i], k[m]]; [c[m], c[i]] = [c[i], c[m]];
                i = m;
            }
        }
        return out;
    }
}

/**
 * The largest value of `f` (a distance to some set: it must change no
 * faster than the point moves) over a set of triangles (nine numbers
 * each) or segments (six each, with `segments`).
 * @internal
 */
export interface Largest {
    /** A bound on the largest value: never under it, and at most `margin` over it unless the splits ran out (then `bound − seen` says how far). */
    bound: number;
    /** The largest value seen, and where. */
    seen: number;
    at: V3;
}

/**
 * `segments`, the cells are segments (six numbers each), not triangles;
 * `enough`, a value the search need only decide the largest is over or
 * not; `bound`, a second bound on `f` over a cell (its corners at the
 * start of `cell`, `k` of them), as tight as the caller knows one, which
 * it need not tighten past `settled`; `splits`, how many cells it may
 * split.
 * @internal
 */
export interface LargestOptions {
    segments?: boolean;
    enough?: number;
    bound?: (cell: Float64Array, k: number, settled: number) => number;
    /** The most cells to split; past it the bound is returned as it stands, still never under, maybe more than `margin` over. */
    splits?: number;
    /**
     * Split a triangle in two across its longest side (Rivara's
     * longest-edge bisection) rather than in four at its sides' midpoints:
     * for long thin cells, such as a curved face's fill, which the split in
     * four keeps as thin, needing a power of four more cells to shrink.
     */
    bisect?: boolean;
}

/**
 * The largest value of a 1-Lipschitz `f` over the cells, to within
 * `margin`. With `enough`, stops as soon as it is decided whether the
 * largest value is over `enough` (a value seen over it) or not (the bound
 * at or under it).
 * @internal
 */
export function largestOver(cells: ArrayLike<number>, f: (p: V3) => number, margin: number, opts: LargestOptions = {}): Largest {
    const seg = !!opts.segments, w = seg ? 6 : 9, n = Math.floor(cells.length / w);
    const heap = new CellHeap();
    let seen = -Infinity, at: V3 = [0, 0, 0];
    const look = (p: V3): number => {
        const v = f(p);
        if (v > seen) { seen = v; at = p; }
        return v;
    };
    // A cell carries its corners; its key is its centroid's value plus the centroid's distance to its farthest corner.
    const add = (cell: Float64Array): void => {
        const k = seg ? 2 : 3;
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < k; i++) { cx += cell[3 * i]; cy += cell[3 * i + 1]; cz += cell[3 * i + 2]; }
        cx /= k; cy /= k; cz /= k;
        let r = 0;
        for (let i = 0; i < k; i++) r = Math.max(r, hypot3(cell[3 * i] - cx, cell[3 * i + 1] - cy, cell[3 * i + 2] - cz));
        const lipschitz = look([cx, cy, cz]) + r;
        // The caller's bound costs more; a cell the Lipschitz bound already settles does without it.
        const settled = lipschitz <= seen + margin || (opts.enough !== undefined && lipschitz <= opts.enough);
        heap.push(opts.bound && !settled ? Math.min(lipschitz, opts.bound(cell, k, Math.max(seen + margin, opts.enough ?? -Infinity))) : lipschitz, cell);
    };
    for (let i = 0; i < n; i++) {
        const cell = Float64Array.from({ length: w }, (_, j) => cells[w * i + j]);
        for (let c = 0; c < w / 3; c++) look([cell[3 * c], cell[3 * c + 1], cell[3 * c + 2]]);
        add(cell);
    }
    if (!heap.size) return { bound: 0, seen: 0, at };
    const budget = opts.splits ?? MAX_SPLITS;
    for (let splits = 0; heap.size && splits < budget; splits++) {
        const bound = heap.top();
        if (bound <= seen + margin) break;
        if (opts.enough !== undefined && (seen > opts.enough || bound <= opts.enough)) break;
        const c = heap.pop();
        const mid = (i: number, j: number): number[] => [(c[3 * i] + c[3 * j]) / 2, (c[3 * i + 1] + c[3 * j + 1]) / 2, (c[3 * i + 2] + c[3 * j + 2]) / 2];
        const corner = (i: number): number[] => [c[3 * i], c[3 * i + 1], c[3 * i + 2]];
        if (seg) {
            const m = mid(0, 1);
            look(m as V3);
            add(Float64Array.from([...corner(0), ...m])); add(Float64Array.from([...m, ...corner(1)]));
        } else if (opts.bisect) {
            // Longest-edge bisection: a long thin cell narrows toward well-shaped ones.
            const side = (i: number, j: number): number => hypot3(c[3 * i] - c[3 * j], c[3 * i + 1] - c[3 * j + 1], c[3 * i + 2] - c[3 * j + 2]);
            const l = [side(0, 1), side(1, 2), side(2, 0)], e = l[0] >= l[1] && l[0] >= l[2] ? 0 : l[1] >= l[2] ? 1 : 2;
            const a = e, b = (e + 1) % 3, o = (e + 2) % 3, m = mid(a, b);
            look(m as V3);
            add(Float64Array.from([...corner(a), ...m, ...corner(o)]));
            add(Float64Array.from([...m, ...corner(b), ...corner(o)]));
        } else {
            const ab = mid(0, 1), bc = mid(1, 2), ca = mid(2, 0);
            for (const m of [ab, bc, ca]) look(m as V3);
            add(Float64Array.from([...corner(0), ...ab, ...ca]));
            add(Float64Array.from([...ab, ...corner(1), ...bc]));
            add(Float64Array.from([...ca, ...bc, ...corner(2)]));
            add(Float64Array.from([...ab, ...bc, ...ca]));
        }
    }
    return { bound: Math.max(seen, heap.size ? heap.top() : seen), seen, at };
}

/** The distance from the origin to a 2D triangle (or segment, `k` = 2) whose corners are `x[i], y[i]`. */
function originTo2D(x: number[], y: number[], k: number): number {
    if (k === 3) {
        const s0 = x[0] * y[1] - y[0] * x[1], s1 = x[1] * y[2] - y[1] * x[2], s2 = x[2] * y[0] - y[2] * x[0];
        if ((s0 >= 0 && s1 >= 0 && s2 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0)) return 0;
    }
    let best = Infinity;
    for (let i = 0; i < k; i++) {
        const j = (i + 1) % k, dx = x[j] - x[i], dy = y[j] - y[i], l = dx * dx + dy * dy;
        const t = l > 0 ? Math.max(0, Math.min(1, -(x[i] * dx + y[i] * dy) / l)) : 0;
        best = Math.min(best, hypot2(x[i] + t * dx, y[i] + t * dy));
        if (k === 2) break;
    }
    return best;
}

/**
 * A bound on the largest distance from a point of a cell (`k` corners at
 * the start of `cell`) to a plane, cylinder or cone, by closed forms: to a
 * plane the distance is convex (largest at a corner); to a cylinder it is
 * |r − R|, r the distance to the axis, which is convex, so r is largest at
 * a corner and least at the cell's nearest point to the axis seen down
 * the axis; to a cone, on the side of its apex the cone opens to, it is
 * |ρ cos α − h sin α| (ρ the distance to the axis, h the height along
 * it), whose inside is convex, bounded the same way. A cell that may reach
 * behind a cone's apex gets no bound here.
 * @internal
 */
export function surfaceCellBound(s: Developable, cell: Float64Array, k: number): number {
    if (s.kind === 'plane') {
        let far = 0;
        for (let c = 0; c < k; c++) far = Math.max(far, Math.abs(s.normal[0] * cell[3 * c] + s.normal[1] * cell[3 * c + 1] + s.normal[2] * cell[3 * c + 2] - s.d));
        return far;
    }
    const base = s.kind === 'cylinder' ? s.center : s.apex, a = s.axis;
    const e1 = perpendicular(a), e2 = cross(a, e1);
    const x: number[] = [], y: number[] = [], h: number[] = [], r: number[] = [];
    for (let c = 0; c < k; c++) {
        const q: V3 = [cell[3 * c] - base[0], cell[3 * c + 1] - base[1], cell[3 * c + 2] - base[2]];
        x.push(dot(q, e1)); y.push(dot(q, e2)); h.push(dot(q, a)); r.push(hypot2(x[c], y[c]));
    }
    const least = originTo2D(x, y, k);
    if (s.kind === 'cylinder') return Math.max(maxOf(r) - s.radius, s.radius - least, 0);
    const ca = libm.cos(s.halfAngle), sa = libm.sin(s.halfAngle);
    // In front of the apex throughout: h cos α + ρ sin α ≥ 0 at every point of the cell.
    if (ca * minOf(h) + sa * least < 0) return Infinity;
    let most = -Infinity;
    for (let c = 0; c < k; c++) most = Math.max(most, r[c] * ca - h[c] * sa);
    // g = ρ cos α − h sin α is convex, so it lies above its tangent plane at the centroid: its least over the cell
    // is at least that plane's least, at a corner. Where the centroid is on the axis, the cruder bound.
    let gx = 0, gy = 0, gh = 0;
    for (let c = 0; c < k; c++) { gx += x[c] / k; gy += y[c] / k; gh += h[c] / k; }
    const gr = hypot2(gx, gy);
    let least2 = ca * least - sa * maxOf(h);
    if (gr > 0) {
        let tangent = Infinity;
        for (let c = 0; c < k; c++) tangent = Math.min(tangent, gr * ca - gh * sa + (ca * ((x[c] - gx) * gx + (y[c] - gy) * gy)) / gr - sa * (h[c] - gh));
        least2 = Math.max(least2, tangent);
    }
    return Math.max(most, -least2, 0);
}

/**
 * The nearest point of a plane, cylinder or cone to p (on a cylinder's
 * axis, any point of its circle there; on a cone, the nearest point of the
 * ruling through p's side of the axis, the apex behind it).
 * @internal
 */
export function shadowOn(s: Developable, p: V3): V3 {
    if (s.kind === 'plane') { const e = dot(s.normal, p) - s.d; return [p[0] - e * s.normal[0], p[1] - e * s.normal[1], p[2] - e * s.normal[2]]; }
    if (s.kind === 'cone') {
        const q: V3 = [p[0] - s.apex[0], p[1] - s.apex[1], p[2] - s.apex[2]], h = dot(q, s.axis);
        let r: V3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
        let l = hypot3(r[0], r[1], r[2]);
        if (!(l > 0)) { r = perpendicular(s.axis); l = 1; }
        const g: V3 = [0, 1, 2].map((i) => libm.cos(s.halfAngle) * s.axis[i] + (libm.sin(s.halfAngle) * r[i]) / l) as V3;
        const t = Math.max(0, dot(q, g));
        return [s.apex[0] + t * g[0], s.apex[1] + t * g[1], s.apex[2] + t * g[2]];
    }
    const q: V3 = [p[0] - s.center[0], p[1] - s.center[1], p[2] - s.center[2]], h = dot(q, s.axis);
    let r: V3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
    let l = hypot3(r[0], r[1], r[2]);
    if (!(l > 0)) { r = perpendicular(s.axis); l = 1; }
    return [0, 1, 2].map((i) => s.center[i] + h * s.axis[i] + (s.radius * r[i]) / l) as V3;
}

/**
 * How much the nearest-point map onto a plane or cylinder can stretch a
 * cell (`k` corners at the start of `cell`): 1 onto a plane; onto a
 * cylinder, its radius over the cell's least distance to the axis (at
 * least 1), `Infinity` where the cell reaches the axis.
 * @internal
 */
export function shadowStretch(s: Developable & { kind: 'plane' | 'cylinder' }, cell: Float64Array, k: number): number {
    if (s.kind === 'plane') return 1;
    const e1 = perpendicular(s.axis), e2 = cross(s.axis, e1), x: number[] = [], y: number[] = [];
    for (let c = 0; c < k; c++) {
        const q: V3 = [cell[3 * c] - s.center[0], cell[3 * c + 1] - s.center[1], cell[3 * c + 2] - s.center[2]];
        x.push(dot(q, e1)); y.push(dot(q, e2));
    }
    const least = originTo2D(x, y, k);
    return least > 0 ? Math.max(1, s.radius / least) : Infinity;
}

/**
 * The largest distance from a point of triangle abc to a plane, cylinder
 * or cone: by its closed form where it has one, else by the branch and
 * bound, to within `margin`, decided against `enough`.
 * @internal
 */
export function triangleGap(s: Developable, a: V3, b: V3, c: V3, margin: number, enough?: number): number {
    const cell = Float64Array.of(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    const exact = surfaceCellBound(s, cell, 3);
    return Number.isFinite(exact) ? exact : largestOver(cell, (q) => distanceToSurface(s, q), margin, { enough }).bound;
}

/**
 * Hold a surface to the gap over every point of some triangles (nine
 * numbers each), not only the points it was fitted on: where a point lies
 * past the gap, refit by the minimax fit on the points and the farthest
 * point found, one more a round (Remez's first algorithm), until every
 * point is within the gap or `rounds` run out. The surface within the gap
 * (`fits`), or the last one tried and how far off it is.
 * @internal
 */
export function holdToGap(s: Developable, cells: ArrayLike<number>, points: V3[], gap: number, margin: number, rounds: number): { surface: Developable; gap: number; fits: boolean } {
    const past = (x: Developable): Largest => largestOver(cells, (q) => distanceToSurface(x, q), margin, { enough: gap, bound: (c, k) => surfaceCellBound(x, c, k) });
    let far = past(s);
    if (far.bound <= gap) return { surface: s, gap: far.bound, fits: true };
    const pts = points.slice();
    for (let round = 0; round < rounds; round++) {
        pts.push(far.at);
        const f = tighten(s, pts);
        if (f.gap > gap) break;
        s = f.surface;
        far = past(s);
        if (far.bound <= gap) return { surface: s, gap: far.bound, fits: true };
    }
    return { surface: s, gap: far.bound, fits: false };
}
