/**
 * Bounded mesh simplification: a triangle mesh to fewer triangles that
 * stand within a stated distance of it, measured both ways at every point.
 *
 * Edges are collapsed in order of the Garland–Heckbert quadric error
 * metric (Garland and Heckbert, "Surface Simplification Using Quadric
 * Error Metrics", 1997): each corner carries the sum of the squared
 * distances to its triangles' planes, and an edge collapses to the point
 * where the two corners' sum is least. Open and sharp edges add
 * constraint planes through the edge, perpendicular to its triangles, so
 * those lines stay put; a corner where such lines meet does not move, and
 * a corner on one moves only along it.
 *
 * A collapse is taken only when it keeps the mesh a mesh and within the
 * bounds: the link condition (the two corners share no neighbor but the
 * third corners of the edge's triangles; Dey, Edelsbrunner, Guha and
 * Nekhayev, 1999), no triangle turned past the sharp angle or squeezed to
 * a sliver, no edge it changes longer than `maxEdge` (unless it was
 * already), and every point it is held to within the budget: the input's
 * corners, triangle centroids and edge midpoints, each held to the result
 * triangle it was last found nearest among those a collapse changed, and
 * points spread over each changed triangle against the input.
 *
 * The result is then measured at every point, both ways, by the branch
 * and bound of `paperMeasure` (input to result, result to input, and the
 * open edges of each to the other's). The budget starts at a share of
 * `maxDeviation`; where the measure finds the result past it, the
 * simplification is run again on a smaller share, and where none holds,
 * the input is returned as it is.
 * @internal
 */
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { cross, dot, len, solveDense, type V3 } from '../stlMath';
import { topology, type TriMesh } from './paperMesh';
import { largestOver, MEASURE_SHARE, NearestTree } from './paperMeasure';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface SimplifySettings {
    /** The largest distance the result may stand from the input, either way, at any point. */
    maxDeviation: number;
    /** No edge a collapse changes may end longer than this, unless it was already. */
    maxEdge: number;
    /** The angle in degrees between two triangles' normals past which an edge is sharp. */
    sharpAngle: number;
    /** Stop once the result has this many triangles or fewer. */
    targetTriangles?: number;
}

/** @internal */
export interface SimplifyRun {
    mesh: TriMesh;
    /** Per input vertex, the result triangle nearest it. */
    corners: Int32Array;
    /** Per input triangle, the result triangle nearest its centroid. */
    triangles: Int32Array;
    /** The largest distance between the input and the result, either way, at any point, and between their open edges: never under the true one. */
    largestDistance: number;
}

/** The shares of `maxDeviation` the collapses are held to, tried in turn until the result measures within the whole of it. */
const BUDGET_SHARES = [0.7, 0.5, 0.35];
/** A constraint plane on an open or sharp edge weighs this many times its edge's length squared. */
const CONSTRAINT_WEIGHT = 100;
/** A collapse may not leave a triangle of quality (4√3 area over the sum of its sides squared; 1 for equilateral) under this, unless it was already. */
const MIN_QUALITY = 0.1;
/** The measure's branch and bound may split this many cells per cell it starts with, and at least `MIN_SPLITS`. */
const SPLITS_PER_CELL = 128;
const MIN_SPLITS = 4096;

/**
 * Simplify `input` within `settings`: the result, the input vertices' and
 * triangles' nearest result triangles, and the measured largest distance.
 * @internal
 */
export function simplifyTriMesh(input: TriMesh, settings: SimplifySettings): SimplifyRun {
    const margin = settings.maxDeviation * MEASURE_SHARE;
    const inputCells = cellsOf(input);
    const inputTree = new NearestTree(inputCells, false, margin / 4);
    for (const share of BUDGET_SHARES) {
        const mesh = collapse(input, settings, share * settings.maxDeviation, inputTree);
        if (mesh.tri.length === input.tri.length) break;
        const measured = distanceBetween(input, inputCells, inputTree, mesh, margin);
        if (measured.largest <= settings.maxDeviation) return finish(input, mesh, measured.tree, measured.largest);
    }
    return finish(input, { pos: Float64Array.from(input.pos), tri: Uint32Array.from(input.tri) }, new NearestTree(inputCells), 0);
}

/** Each triangle's corners, nine numbers each. */
function cellsOf(m: TriMesh): Float64Array {
    const out = new Float64Array(3 * m.tri.length);
    for (let i = 0; i < m.tri.length; i++) for (let c = 0; c < 3; c++) out[3 * i + c] = m.pos[3 * m.tri[i] + c];
    return out;
}

/** The open edges of a mesh as segments stored as triangles a, b, b (as `NearestTree` reads segments). */
function openEdges(m: TriMesh): number[] {
    const top = topology(m), out: number[] = [];
    for (let h = 0; h < top.twin.length; h++) {
        if (top.twin[h] >= 0) continue;
        const a = m.tri[h], b = m.tri[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];
        const pa = [m.pos[3 * a], m.pos[3 * a + 1], m.pos[3 * a + 2]], pb = [m.pos[3 * b], m.pos[3 * b + 1], m.pos[3 * b + 2]];
        pushAll(out, [...pa, ...pb, ...pb]);
    }
    return out;
}

/** The largest distance between two meshes at any point, both ways, and between their open edges, as a bound never under the true one. */
function distanceBetween(input: TriMesh, inputCells: Float64Array, inputTree: NearestTree, result: TriMesh, margin: number): { largest: number; tree: NearestTree } {
    const resultCells = cellsOf(result), resultTree = new NearestTree(resultCells, false, margin / 4);
    const over = (cells: ArrayLike<number>, tree: NearestTree, segments: boolean): number => {
        const n = cells.length / 9;
        if (n === 0) return 0;
        // Segments are kept as a, b, b; the branch and bound reads six numbers each.
        const read = segments ? Float64Array.from({ length: 6 * n }, (_, i) => cells[9 * Math.floor(i / 6) + (i % 6)]) : cells;
        return largestOver(read, (p) => tree.distance(p), margin, {
            segments, splits: Math.max(MIN_SPLITS, SPLITS_PER_CELL * n),
            bound: (c, k, settled) => tree.cellBound(c, k, settled),
        }).bound;
    };
    let largest = Math.max(over(inputCells, resultTree, false), over(resultCells, inputTree, false));
    const inOpen = openEdges(input), outOpen = openEdges(result);
    if (inOpen.length || outOpen.length) {
        if (!inOpen.length || !outOpen.length) largest = Infinity;
        else largest = Math.max(largest, over(inOpen, new NearestTree(outOpen, true), true), over(outOpen, new NearestTree(inOpen, true), true));
    }
    return { largest, tree: resultTree };
}

function finish(input: TriMesh, mesh: TriMesh, tree: NearestTree, largestDistance: number): SimplifyRun {
    const nV = input.pos.length / 3, nT = input.tri.length / 3;
    const corners = new Int32Array(nV), triangles = new Int32Array(nT);
    for (let v = 0; v < nV; v++) corners[v] = tree.nearest([input.pos[3 * v], input.pos[3 * v + 1], input.pos[3 * v + 2]]).index;
    for (let t = 0; t < nT; t++) {
        const c: V3 = [0, 0, 0];
        for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) c[j] += input.pos[3 * input.tri[3 * t + k] + j] / 3;
        triangles[t] = tree.nearest(c).index;
    }
    return { mesh, corners, triangles, largestDistance };
}

/** A symmetric 4×4 quadric as its ten distinct entries: aa ab ac ad bb bc bd cc cd dd. */
function addPlane(q: Float64Array, o: number, n: V3, d: number, w: number): void {
    const [a, b, c] = n;
    q[o] += w * a * a; q[o + 1] += w * a * b; q[o + 2] += w * a * c; q[o + 3] += w * a * d;
    q[o + 4] += w * b * b; q[o + 5] += w * b * c; q[o + 6] += w * b * d;
    q[o + 7] += w * c * c; q[o + 8] += w * c * d; q[o + 9] += w * d * d;
}

function quadricCost(q: ArrayLike<number>, p: V3): number {
    const [x, y, z] = p;
    return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x
        + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y
        + q[7] * z * z + 2 * q[8] * z + q[9];
}

/** Quality of triangle abc: 4√3 area over the sum of its sides squared (1 for equilateral, 0 for a sliver). */
function quality(a: V3, b: V3, c: V3): number {
    const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const s = d2(a, b) + d2(b, c) + d2(c, a);
    return s > 0 ? (2 * Math.sqrt(3) * len(n)) / s : 0;
}

const d2 = (a: V3, b: V3): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** A binary min-heap of candidate collapses. */
class CollapseHeap {
    private cost: number[] = [];
    private item: number[][] = [];
    get size(): number { return this.cost.length; }
    push(cost: number, item: number[]): void {
        const c = this.cost, it = this.item;
        let i = c.length;
        c.push(cost); it.push(item);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (c[p] <= c[i]) break;
            [c[p], c[i]] = [c[i], c[p]]; [it[p], it[i]] = [it[i], it[p]];
            i = p;
        }
    }
    pop(): number[] {
        const c = this.cost, it = this.item, top = it[0];
        const lastC = c.pop()!, lastI = it.pop()!;
        if (c.length) {
            c[0] = lastC; it[0] = lastI;
            for (let i = 0; ;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < c.length && c[l] < c[m]) m = l;
                if (r < c.length && c[r] < c[m]) m = r;
                if (m === i) break;
                [c[m], c[i]] = [c[i], c[m]]; [it[m], it[i]] = [it[i], it[m]];
                i = m;
            }
        }
        return top;
    }
}

/** The collapses, held to `budget`; the result as a compact mesh (the input's own triangles when none was taken). */
function collapse(input: TriMesh, settings: SimplifySettings, budget: number, inputTree: NearestTree): TriMesh {
    const top = topology(input), nV = top.nV, nT = top.nT;
    const pos = Float64Array.from(input.pos), tri = Int32Array.from(input.tri), alive = new Uint8Array(nT).fill(1);
    const at = (v: number): V3 => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
    let size = 0;
    for (let i = 0; i < pos.length; i++) size = Math.max(size, Math.abs(pos[i]));
    // Twice a triangle's area under this is no area at all.
    const noArea = RESOLUTION_REL * Math.max(size, 1) ** 2;
    const cosTurn = libm.cos((settings.sharpAngle * Math.PI) / 180);
    const ring: number[][] = Array.from({ length: nV }, () => []);
    for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) ring[tri[3 * t + k]].push(t);

    // Feature edges (open, sharp, shared by more than two) and locked corners (on an edge shared by more than two, or a flipped one).
    const feature: Set<number>[] = Array.from({ length: nV }, () => new Set());
    const locked = new Uint8Array(nV);
    for (const [a, b] of top.nonManifold) { locked[a] = locked[b] = 1; feature[a].add(b); feature[b].add(a); }
    const q = new Float64Array(10 * nV);
    for (let t = 0; t < nT; t++) {
        const n: V3 = [top.normal[3 * t], top.normal[3 * t + 1], top.normal[3 * t + 2]];
        const a = at(tri[3 * t]);
        if (top.area[t] > 0) for (let k = 0; k < 3; k++) addPlane(q, 10 * tri[3 * t + k], n, -dot(n, a), top.area[t]);
        for (let k = 0; k < 3; k++) {
            const h = 3 * t + k, u = tri[h], v = tri[3 * t + (k + 1) % 3], tw = top.twin[h];
            if (tw >= 0 && tri[tw] === u) { locked[u] = locked[v] = 1; }
            const sharp = tw < 0 || dot(n, [top.normal[3 * Math.floor(tw / 3)], top.normal[3 * Math.floor(tw / 3) + 1], top.normal[3 * Math.floor(tw / 3) + 2]]) < cosTurn;
            if (!sharp || !(top.area[t] > 0)) continue;
            feature[u].add(v); feature[v].add(u);
            // A plane through the edge, perpendicular to this triangle, holds the edge's line.
            const pu = at(u), e: V3 = [pos[3 * v] - pu[0], pos[3 * v + 1] - pu[1], pos[3 * v + 2] - pu[2]];
            const m = cross(e, n), lm = len(m);
            if (!(lm > 0)) continue;
            const mu: V3 = [m[0] / lm, m[1] / lm, m[2] / lm], w = CONSTRAINT_WEIGHT * dot(e, e);
            addPlane(q, 10 * u, mu, -dot(mu, pu), w); addPlane(q, 10 * v, mu, -dot(mu, pu), w);
        }
    }

    // Points held to the result: each input corner, each input triangle's centroid and each input edge's
    // midpoint, owned by a live triangle.
    const held: number[] = Array.from(input.pos);
    const owned: number[][] = Array.from({ length: nT }, () => []);
    for (let v = 0; v < nV; v++) if (ring[v].length) owned[ring[v][0]].push(v);
    for (let t = 0; t < nT; t++) {
        const c = [0, 0, 0];
        for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) c[j] += pos[3 * tri[3 * t + k] + j] / 3;
        owned[t].push(held.length / 3); pushAll(held, c);
        for (let k = 0; k < 3; k++) {
            const h = 3 * t + k;
            if (top.twin[h] >= 0 && top.twin[h] < h) continue;
            const u = tri[h], v = tri[3 * t + (k + 1) % 3];
            owned[t].push(held.length / 3);
            held.push((pos[3 * u] + pos[3 * v]) / 2, (pos[3 * u + 1] + pos[3 * v + 1]) / 2, (pos[3 * u + 2] + pos[3 * v + 2]) / 2);
        }
    }
    const samples = Float64Array.from(held);

    const stamp = new Int32Array(nV);
    const heap = new CollapseHeap();
    const neighbors = (v: number): Set<number> => {
        const out = new Set<number>();
        for (const t of ring[v]) for (let k = 0; k < 3; k++) if (tri[3 * t + k] !== v) out.add(tri[3 * t + k]);
        return out;
    };
    const isCorner = (v: number): boolean => locked[v] === 1 || (feature[v].size !== 0 && feature[v].size !== 2);
    /** Where edge ab would collapse to, with `a` the corner kept; null where the rules forbid it. */
    const plan = (a0: number, b0: number): { a: number; b: number; p: V3; cost: number } | null => {
        let a = a0, b = b0;
        const along = feature[a].has(b);
        if (feature[a].size && feature[b].size && !along) return null;
        if (isCorner(a) && isCorner(b)) return null;
        if (isCorner(b) || (feature[b].size && !feature[a].size)) [a, b] = [b, a];
        const qs = new Float64Array(10);
        for (let i = 0; i < 10; i++) qs[i] = q[10 * a + i] + q[10 * b + i];
        let cands: V3[];
        if (isCorner(a)) { if (feature[b].size && !(feature[b].size === 2 && along)) return null; cands = [at(a)]; }
        else if (feature[a].size && !feature[b].size) cands = [at(a)];
        else {
            const pa = at(a), pb = at(b);
            cands = [pa, pb, [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2]];
            if (!feature[a].size) {
                const x = solveDense([qs[0], qs[1], qs[2], qs[1], qs[4], qs[5], qs[2], qs[5], qs[7]], [-qs[3], -qs[6], -qs[8]], 3);
                if (x && x.every(Number.isFinite)) cands.push([x[0], x[1], x[2]]);
            }
        }
        let best: V3 = cands[0], cost = Infinity;
        for (const c of cands) { const e = quadricCost(qs, c); if (e < cost) { cost = e; best = c; } }
        return { a, b, p: best, cost: Math.max(cost, 0) };
    };
    const offer = (u: number, v: number): void => {
        const c = plan(u, v);
        if (c) heap.push(c.cost, [c.a, c.b, c.p[0], c.p[1], c.p[2], stamp[c.a], stamp[c.b]]);
    };
    for (let v = 0; v < nV; v++) for (const w of neighbors(v)) if (v < w) offer(v, w);

    let live = nT;
    const target = settings.targetTriangles ?? 0;
    while (heap.size && live > target) {
        const [a, b, px, py, pz, sa, sb] = heap.pop();
        if (stamp[a] !== sa || stamp[b] !== sb || !ring[a].length || !ring[b].length) continue;
        const removed = tryCollapse(a, b, [px, py, pz]);
        if (removed < 0) continue;
        live -= removed;
        stamp[a]++; stamp[b]++;
        for (const w of neighbors(a)) offer(a, w);
    }

    /** Collapse b into a at p if every check holds; the triangles removed, or -1. */
    function tryCollapse(a: number, b: number, p: V3): number {
        const shared = ring[a].filter((t) => ring[b].includes(t));
        if (shared.length === 0 || shared.length > 2) return -1;
        const third = new Set<number>();
        for (const t of shared) for (let k = 0; k < 3; k++) { const v = tri[3 * t + k]; if (v !== a && v !== b) third.add(v); }
        const na = neighbors(a), nb = neighbors(b);
        let common = 0;
        for (const v of na) if (nb.has(v)) common++;
        if (common !== third.size) return -1;
        const changed = [...ring[a], ...ring[b].filter((t) => !ring[a].includes(t))].filter((t) => !shared.includes(t));
        if (!changed.length) return -1;
        // No two triangles left on the same three corners.
        const keyOf = (t: number): string => [0, 1, 2].map((k) => (tri[3 * t + k] === b ? a : tri[3 * t + k])).sort((x, y) => x - y).join(',');
        const keys = new Set<string>();
        for (const t of changed) { const k = keyOf(t); if (keys.has(k)) return -1; keys.add(k); }
        const corners = new Float64Array(9 * changed.length);
        for (let i = 0; i < changed.length; i++) {
            const t = changed[i], before: V3[] = [], after: V3[] = [];
            for (let k = 0; k < 3; k++) {
                const v = tri[3 * t + k], was = at(v), now = v === a || v === b ? p : was;
                before.push(was); after.push(now);
                corners.set(now, 9 * i + 3 * k);
            }
            const n0 = cross([before[1][0] - before[0][0], before[1][1] - before[0][1], before[1][2] - before[0][2]], [before[2][0] - before[0][0], before[2][1] - before[0][1], before[2][2] - before[0][2]]);
            const m1 = cross([after[1][0] - after[0][0], after[1][1] - after[0][1], after[1][2] - after[0][2]], [after[2][0] - after[0][0], after[2][1] - after[0][1], after[2][2] - after[0][2]]);
            const l0 = len(n0), l1 = len(m1);
            if (!(l1 > noArea)) return -1;
            if (l0 > 0 && dot(n0, m1) < cosTurn * l0 * l1) return -1;
            const q1 = quality(after[0], after[1], after[2]);
            if (q1 < MIN_QUALITY && q1 < quality(before[0], before[1], before[2])) return -1;
            for (let k = 0; k < 3; k++) {
                const v = tri[3 * t + k];
                if (v !== a && v !== b) continue;
                for (let j = 0; j < 3; j++) {
                    if (j === k) continue;
                    const l = Math.sqrt(d2(after[k], after[j]));
                    if (l > settings.maxEdge && l > Math.sqrt(d2(before[k], before[j]))) return -1;
                }
            }
            // The changed triangle against the input: its moved corner, side midpoints, centroid, and the points halfway from its corners to its centroid.
            const [x, y, z] = after;
            const mid = (u: V3, w: V3): V3 => [(u[0] + w[0]) / 2, (u[1] + w[1]) / 2, (u[2] + w[2]) / 2];
            const c: V3 = [(x[0] + y[0] + z[0]) / 3, (x[1] + y[1] + z[1]) / 3, (x[2] + y[2] + z[2]) / 3];
            for (const s of [p, mid(x, y), mid(y, z), mid(z, x), c, mid(x, c), mid(y, c), mid(z, c)]) if (!inputTree.within(s, budget)) return -1;
        }
        // The input points held by the triangles the collapse touches, against the changed triangles.
        const local = new NearestTree(corners);
        const moves: [number, number][] = [];
        for (const t of [...changed, ...shared]) for (const s of owned[t]) {
            const near = local.nearest([samples[3 * s], samples[3 * s + 1], samples[3 * s + 2]]);
            if (near.distance > budget) return -1;
            moves.push([s, changed[near.index]]);
        }
        // Commit.
        for (const t of [...changed, ...shared]) owned[t] = [];
        for (const [s, t] of moves) owned[t].push(s);
        for (const t of shared) {
            alive[t] = 0;
            for (let k = 0; k < 3; k++) { const v = tri[3 * t + k]; if (v !== a && v !== b) ring[v] = ring[v].filter((u) => u !== t); }
        }
        for (const t of ring[b]) for (let k = 0; k < 3; k++) if (tri[3 * t + k] === b) tri[3 * t + k] = a;
        ring[a] = changed; ring[b] = [];
        pos[3 * a] = p[0]; pos[3 * a + 1] = p[1]; pos[3 * a + 2] = p[2];
        for (let i = 0; i < 10; i++) q[10 * a + i] += q[10 * b + i];
        for (const w of feature[b]) { feature[w].delete(b); if (w !== a) { feature[w].add(a); feature[a].add(w); } }
        feature[a].delete(b); feature[b].clear();
        if (locked[b]) locked[a] = 1;
        return shared.length;
    }

    // Compact: live triangles, the corners they use.
    const keep = new Int32Array(nV).fill(-1), outPos: number[] = [], outTri: number[] = [];
    for (let t = 0; t < nT; t++) {
        if (!alive[t]) continue;
        for (let k = 0; k < 3; k++) {
            const v = tri[3 * t + k];
            if (keep[v] < 0) { keep[v] = outPos.length / 3; outPos.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); }
            outTri.push(keep[v]);
        }
    }
    return { pos: Float64Array.from(outPos), tri: Uint32Array.from(outTri) };
}

