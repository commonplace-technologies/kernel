/**
 * Develop a chart (`paperCharts.ts`) onto the page exactly: each vertex is
 * projected onto the chart's plane, cylinder or cone and that surface is
 * rolled flat, so every length on the surface is the length on the page.
 *
 * A chart that wraps around its axis is cut open along the edges where the
 * unrolling disagrees (its seams: the part glues to itself there). A chart
 * whose flat piece overlaps itself, or flips a triangle, is split in two
 * across its longest extent, and each half is developed again on the same
 * surface, until every piece lies flat without overlap.
 */
import { RESOLUTION_REL, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { PAPER_ANGLE_STEP } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { projectTo, type Developable } from './paperSurface';
import { vtx, type MeshTopology } from './paperMesh';
import { len, cross, dot, sub, unit, type V3 } from '../stlMath';
import type { V2 } from './paperMesh';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf, minOf } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface FlatPiece {
    /** The chart's triangles in this piece. */
    tris: number[];
    /** Flat corners, three per triangle of `tris`, in order. */
    corners: V2[];
    /** Edges inside the piece cut open because it wraps (vertex pairs). */
    seams: [number, number][];
    /** Per triangle side (3 per triangle): whether it is on the cut edge. */
    outline: boolean[];
}

/** A unit vector perpendicular to `a`. */
function perp(a: V3): V3 {
    const t: V3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return unit(cross(a, t));
}

/**
 * The surface's development: `at(p)` gives [angle, distance] coordinates of
 * p projected onto the surface, `flat` turns them into page coordinates,
 * and `period` is the angle around the axis (0 for a plane).
 */
function developer(s: Developable): { at: (p: V3) => V2; flat: (q: V2) => V2; period: number } {
    if (s.kind === 'plane') {
        const u = perp(s.normal), v = cross(s.normal, u);
        return { at: (p) => [dot(p, u), dot(p, v)], flat: (q) => q, period: 0 };
    }
    const e1 = perp(s.axis), e2 = cross(s.axis, e1);
    if (s.kind === 'cylinder') {
        const r = s.radius;
        return {
            at: (p) => { const q = sub(p, s.center); return [libm.atan2(dot(q, e2), dot(q, e1)), dot(q, s.axis)]; },
            flat: ([t, h]) => [r * t, h],
            period: 2 * Math.PI,
        };
    }
    const sa = libm.sin(s.halfAngle), ca = libm.cos(s.halfAngle);
    return {
        at: (p) => {
            const q = sub(p, s.apex), h = dot(q, s.axis);
            const x = dot(q, e1), y = dot(q, e2);
            // Distance from the apex along the generator through p's foot on the cone.
            return [libm.atan2(y, x), Math.max(0, h * ca + hypot2(x, y) * sa)];
        },
        flat: ([t, d]) => [d * libm.cos(t * sa), d * libm.sin(t * sa)],
        period: 2 * Math.PI,
    };
}

/** Generator angles chosen for a surface's slit (`paperSlit.ts`): the triangles are already split along it. */
const slitAngles = new WeakMap<Developable, number>();
/** @internal */
export const slitAlong = (s: Developable, angle: number): void => { slitAngles.set(s, angle); };
/** @internal */
export const slitClear = (s: Developable): void => { slitAngles.delete(s); };

/**
 * The generator a wrapping piece is slit along: its angle, and the half-plane it
 * bounds (origin `o` on the axis, `d` along it from the axis, `n` its normal, toward
 * growing angle). Undefined when `tris` does not wrap.
 * @internal
 */
export function wrapSlit(top: MeshTopology, tris: number[], s: Developable): { angle: number; o: V3; d: V3; n: V3 } | undefined {
    if (s.kind === 'plane') return undefined;
    const u = unroll(top, tris, s);
    if (u.cutAt === undefined) return undefined;
    const e1 = perp(s.axis), e2 = cross(s.axis, e1);
    const d: V3 = [0, 1, 2].map((k) => libm.cos(u.cutAt!) * e1[k] + libm.sin(u.cutAt!) * e2[k]) as V3;
    return { angle: u.cutAt, o: s.kind === 'cylinder' ? s.center : s.apex, d, n: cross(s.axis, d) };
}

const wrapNear = (t: number, ref: number, period: number): number => {
    if (!period) return t;
    while (t - ref > period / 2) t -= period;
    while (ref - t > period / 2) t += period;
    return t;
};

/** Unroll `tris` (one connected set) on `s`: corners per triangle, and the edges where the unrolling disagrees. */
function unroll(top: MeshTopology, tris: number[], s: Developable): { corners: V2[]; seams: [number, number][]; outline: boolean[]; cutAt?: number } {
    const m = top.mesh, dev = developer(s);
    const index = new Map<number, number>();
    tris.forEach((t, i) => index.set(t, i));
    const coord: (V2 | undefined)[] = new Array(3 * tris.length);
    const raw = (v: number): V2 => dev.at(vtx(m, v));
    const seen = new Uint8Array(tris.length);
    for (let start = 0; start < tris.length; start++) {
        if (seen[start]) continue;
        seen[start] = 1;
        const t0 = tris[start];
        const a = raw(m.tri[3 * t0]);
        coord[3 * start] = a;
        for (let k = 1; k < 3; k++) { const q = raw(m.tri[3 * t0 + k]); coord[3 * start + k] = [wrapNear(q[0], a[0], dev.period), q[1]]; }
        const queue = [start];
        for (let qi = 0; qi < queue.length; qi++) {
            const i = queue[qi], t = tris[i];
            for (let k = 0; k < 3; k++) {
                const tw = top.twin[3 * t + k];
                if (tw < 0) continue;
                const u = Math.floor(tw / 3), j = index.get(u);
                if (j === undefined || seen[j]) continue;
                seen[j] = 1; queue.push(j);
                // Shared corners carry over; the third is wrapped near them.
                const known = new Map<number, V2>();
                for (let c = 0; c < 3; c++) known.set(m.tri[3 * t + c], coord[3 * i + c]!);
                let ref = 0, n = 0;
                for (let c = 0; c < 3; c++) {
                    const kv = known.get(m.tri[3 * u + c]);
                    if (kv) { coord[3 * j + c] = kv; ref += kv[0]; n++; }
                }
                for (let c = 0; c < 3; c++) {
                    if (coord[3 * j + c]) continue;
                    const q = raw(m.tri[3 * u + c]);
                    coord[3 * j + c] = [wrapNear(q[0], ref / (n || 1), dev.period), q[1]];
                }
            }
        }
    }
    const bfs = layout(top, tris, index, coord as V2[]);
    if (!dev.period || !bfs.seams.length) return { corners: coord.map((q) => dev.flat(q!)), ...bfs };
    // A piece that wraps its axis is slit where the BFS met itself, which wanders across the mesh.
    // Slit it instead along one generator: the angle the fewest triangles straddle, every corner
    // at its angle from there, so the slit follows a straight line up to a triangle's width.
    const bins = 360, count = new Int32Array(bins), th = new Map<number, number>();
    const ang = (v: number): number => { let a = th.get(v); if (a === undefined) th.set(v, (a = raw(v)[0])); return a; };
    for (const t of tris) {
        const a0 = ang(m.tri[3 * t]), as = [a0, wrapNear(ang(m.tri[3 * t + 1]), a0, dev.period), wrapNear(ang(m.tri[3 * t + 2]), a0, dev.period)];
        const lo = minOf(as), hi = maxOf(as);
        for (let b = Math.floor(((lo + Math.PI) / (2 * Math.PI)) * bins); b <= Math.floor(((hi + Math.PI) / (2 * Math.PI)) * bins); b++) count[((b % bins) + bins) % bins]++;
    }
    let cb = 0;
    for (let b = 1; b < bins; b++) if (count[b] < count[cb]) cb = b;
    const cutAt = slitAngles.get(s) ?? -Math.PI + ((cb + 0.5) / bins) * 2 * Math.PI;
    const from = (a: number): number => { while (a < cutAt) a += dev.period; while (a >= cutAt + dev.period) a -= dev.period; return a; };
    const gen: V2[] = new Array(3 * tris.length);
    tris.forEach((t, i) => {
        // A triangle across the slit stays whole, on the side of its corner farthest from the slit
        // (a corner on the slit itself goes to its neighbors' side).
        const as = [0, 1, 2].map((k) => from(ang(m.tri[3 * t + k])));
        let a0 = as[0];
        if (slitAngles.has(s)) for (const a of as) if (Math.abs(a - cutAt - dev.period / 2) < Math.abs(a0 - cutAt - dev.period / 2)) a0 = a;
        for (let k = 0; k < 3; k++) gen[3 * i + k] = [Math.abs(as[k] - a0) > dev.period / 2 ? wrapNear(as[k], a0, dev.period) : as[k], raw(m.tri[3 * t + k])[1]];
    });
    const g = layout(top, tris, index, gen), corners = gen.map((q) => dev.flat(q));
    const length = (ss: [number, number][]): number => ss.reduce((x, [a, b]) => x + len(sub(vtx(m, a), vtx(m, b))), 0);
    if (length(g.seams) < length(bfs.seams) && !overlaps(corners, g.outline) && !stretched(top, tris, corners, s)) return { corners, ...g, cutAt };
    return { corners: coord.map((q) => dev.flat(q!)), ...bfs, cutAt };
}

/** Seams (edges whose two triangles disagree on a shared corner) and the outline (every side with no neighbor in the piece, and both sides of a seam). */
function layout(top: MeshTopology, tris: number[], index: Map<number, number>, coord: V2[]): { seams: [number, number][]; outline: boolean[] } {
    const m = top.mesh;
    const seams: [number, number][] = [];
    const outline: boolean[] = new Array(3 * tris.length).fill(false);
    tris.forEach((t, i) => {
        for (let k = 0; k < 3; k++) {
            const tw = top.twin[3 * t + k];
            const j = tw < 0 ? undefined : index.get(Math.floor(tw / 3));
            if (j === undefined) { outline[3 * i + k] = true; continue; }
            const v = m.tri[3 * t + k], w = m.tri[3 * t + (k + 1) % 3];
            let split = false;
            for (let c = 0; c < 3; c++) {
                const x = m.tri[3 * tris[j] + c];
                if (x !== v && x !== w) continue;
                const p = coord[3 * i + (x === v ? k : (k + 1) % 3)], q = coord[3 * j + c];
                if (Math.abs(p[0] - q[0]) > RESOLUTION_REL) split = true;
            }
            if (split) { outline[3 * i + k] = true; if (tris[j] > t) seams.push([v, w]); }
        }
    });
    return { seams, outline };
}

/**
 * Whether a flat piece's outline crosses itself. `outline` marks the
 * triangle sides that are on the piece's cut edge (all sides when absent).
 * Interior triangles may fold over by up to the gap where the surface
 * departs from the mesh; only the cut edge decides whether the piece can
 * be cut from one sheet.
 * @internal
 */
function overlaps(corners: V2[], outline?: boolean[]): boolean {
    const n = corners.length / 3;
    if (!n) return false;
    const area = (i: number): number => {
        const [a, b, c] = [corners[3 * i], corners[3 * i + 1], corners[3 * i + 2]];
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    };
    let total = 0;
    for (let i = 0; i < n; i++) total += area(i);
    // With no outline given, a flipped triangle is an overlap on its own. With
    // one, slivers that flip where a scan's noise departs from the surface are
    // allowed, but not a fold: more than 1% of the area turned over.
    let flipped = 0, abs = 0;
    for (let i = 0; i < n; i++) {
        const a = area(i) * Math.sign(total);
        abs += Math.abs(a);
        if (a < 0) flipped -= a;
        if (!outline && a < -RESOLUTION_REL * Math.abs(total)) return true;
    }
    if (flipped > 0.01 * abs) return true;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, edge = 0;
    for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) {
            const p = corners[3 * i + c], q = corners[3 * i + (c + 1) % 3];
            minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
            edge += hypot2(q[0] - p[0], q[1] - p[1]);
        }
    }
    // Triangles that share no corner position must not cross: test edges on a grid.
    const cell = Math.max(edge / (3 * n), UNIT_ZERO) * 2;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
        const xs = [0, 1, 2].map((c) => corners[3 * i + c][0]), ys = [0, 1, 2].map((c) => corners[3 * i + c][1]);
        const x0 = Math.floor((minOf(xs) - minX) / cell), x1 = Math.floor((maxOf(xs) - minX) / cell);
        const y0 = Math.floor((minOf(ys) - minY) / cell), y1 = Math.floor((maxOf(ys) - minY) / cell);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
            const k = `${x},${y}`, g = grid.get(k);
            if (g) g.push(i); else grid.set(k, [i]);
        }
    }
    const eps = PAPER_ANGLE_STEP * Math.max(maxX - minX, maxY - minY);
    const same = (p: V2, q: V2): boolean => Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) <= eps;
    const orient = (a: V2, b: V2, c: V2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const crosses = (p: V2, q: V2, r: V2, s: V2): boolean => {
        if (same(p, r) || same(p, s) || same(q, r) || same(q, s)) return false;
        const e = eps * eps;
        const d1 = orient(r, s, p), d2 = orient(r, s, q), d3 = orient(p, q, r), d4 = orient(p, q, s);
        return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
    };
    const tested = new Set<number>();
    for (const list of grid.values()) {
        for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
            const i = Math.min(list[x], list[y]), j = Math.max(list[x], list[y]);
            const pair = i * n + j;
            if (tested.has(pair)) continue;
            tested.add(pair);
            for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
                if (outline && !(outline[3 * i + a] && outline[3 * j + b])) continue;
                if (crosses(corners[3 * i + a], corners[3 * i + (a + 1) % 3], corners[3 * j + b], corners[3 * j + (b + 1) % 3])) return true;
            }
        }
    }
    return false;
}

/**
 * Connected sets of `tris` (across shared edges).
 * @internal
 */
export function components(top: MeshTopology, tris: number[]): number[][] {
    const inSet = new Set(tris), seen = new Set<number>(), out: number[][] = [];
    for (const s of tris) {
        if (seen.has(s)) continue;
        const comp = [s]; seen.add(s);
        for (let qi = 0; qi < comp.length; qi++) {
            const t = comp[qi];
            for (let k = 0; k < 3; k++) {
                const tw = top.twin[3 * t + k];
                if (tw < 0) continue;
                const u = Math.floor(tw / 3);
                if (inSet.has(u) && !seen.has(u)) { seen.add(u); comp.push(u); }
            }
        }
        out.push(comp);
    }
    return out;
}

/** Split `tris` in two across their longest extent (by triangle centroids), as connected pieces. */
function bisect(top: MeshTopology, tris: number[]): number[][] {
    const m = top.mesh;
    const cs = tris.map((t): V3 => {
        const a = vtx(m, m.tri[3 * t]), b = vtx(m, m.tri[3 * t + 1]), c = vtx(m, m.tri[3 * t + 2]);
        return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    });
    let best = 0, axis = 0;
    for (let k = 0; k < 3; k++) {
        const vs = cs.map((c) => c[k]);
        const span = maxOf(vs) - minOf(vs);
        if (span > best) { best = span; axis = k; }
    }
    const sorted = cs.map((c) => c[axis]).sort((a, b) => a - b);
    const mid = sorted[Math.floor(sorted.length / 2)];
    const lo = tris.filter((_, i) => cs[i][axis] < mid), hi = tris.filter((_, i) => cs[i][axis] >= mid);
    if (!lo.length || !hi.length) return [tris.slice(0, tris.length >> 1), tris.slice(tris.length >> 1)];
    return [...components(top, lo), ...components(top, hi)];
}

/**
 * Whether some triangle came out stretched: a flat side more than a quarter
 * longer or shorter than the same side between the corners' places on the
 * surface. Where the surface's axis runs through a triangle (near a cone's
 * apex, or a thin cylinder), its corners' angles about the axis jump and no
 * single turn lays it flat.
 * @internal
 */
function stretched(top: MeshTopology, tris: number[], corners: V2[], s: Developable): boolean {
    const m = top.mesh, at = new Map<number, V3>();
    const on = (v: number): V3 => { let q = at.get(v); if (!q) at.set(v, (q = projectTo(s, vtx(m, v)))); return q; };
    const d3 = new Float64Array(3), d2 = new Float64Array(3);
    for (let i = 0; i < tris.length; i++) {
        for (let k = 0; k < 3; k++) {
            const a = on(m.tri[3 * tris[i] + k]), b = on(m.tri[3 * tris[i] + (k + 1) % 3]);
            const fa = corners[3 * i + k], fb = corners[3 * i + (k + 1) % 3];
            d3[k] = hypot3(b[0] - a[0], b[1] - a[1], b[2] - a[2]); d2[k] = hypot2(fb[0] - fa[0], fb[1] - fa[1]);
        }
        // Measured against the triangle's size too: a sliver's short side is all rounding.
        const size = d3[0] + d3[1] + d3[2];
        for (let k = 0; k < 3; k++) if (Math.abs(d2[k] - d3[k]) > 0.25 * d3[k] + 0.02 * size + RESOLUTION_REL) return true;
    }
    return false;
}

/**
 * Whether `tris` (one connected set) lie flat on `s` as one piece, outline uncrossed and nothing stretched.
 * @internal
 */
export function liesFlat(top: MeshTopology, tris: number[], s: Developable): boolean {
    const { corners, outline } = unroll(top, tris, s);
    return !overlaps(corners, outline) && !stretched(top, tris, corners, s);
}

/**
 * Develop one chart: its triangles on its surface, split until no piece overlaps itself.
 * @internal
 */
export function developChart(top: MeshTopology, tris: number[], s: Developable, maxDepth = 12): FlatPiece[] {
    const out: FlatPiece[] = [];
    const go = (ts: number[], depth: number): void => {
        for (const comp of components(top, ts)) {
            const { corners, seams, outline } = unroll(top, comp, s);
            if (comp.length > 1 && depth < maxDepth && (overlaps(corners, outline) || stretched(top, comp, corners, s))) {
                for (const half of bisect(top, comp)) go(half, depth + 1);
            } else out.push({ tris: comp, corners, seams, outline });
        }
    };
    go(tris, 0);
    return out;
}
