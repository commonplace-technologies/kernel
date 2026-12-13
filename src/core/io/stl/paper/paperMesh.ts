/**
 * A triangle mesh read from a file, welded by position, with the twin of
 * each half-edge. Half-edge `h = 3t + k` runs from corner `k` of triangle
 * `t` to corner `k + 1`.
 */
import { hypot3 } from '../../../math/hypot';
import { cross, dot, len, type V3 } from '../stlMath';

/**
 * A point on the page.
 * @internal
 */
export type V2 = [number, number];

/** @internal */
export interface TriMesh {
    /** `x, y, z` per vertex. */
    pos: Float64Array;
    /** Three vertex indices per triangle. */
    tri: Uint32Array;
}

/** @internal */
export interface MeshTopology {
    mesh: TriMesh;
    nV: number;
    nT: number;
    /** The opposite half-edge, or -1 on an open edge (and on an edge shared by more than two triangles). */
    twin: Int32Array;
    /** Unit normal per triangle. */
    normal: Float64Array;
    area: Float64Array;
    /** Edges used by more than two triangles (vertex pairs). */
    nonManifold: [number, number][];
    /** Edges whose two triangles run the same way along them: one of the two faces is flipped. */
    flipped: number;
    /** Edges with one triangle only. */
    open: number;
}

/** @internal */
export const vtx = (m: TriMesh, i: number): V3 => [m.pos[3 * i], m.pos[3 * i + 1], m.pos[3 * i + 2]];
/** @internal */
export const heFrom = (top: MeshTopology, h: number): number => top.mesh.tri[h];
/** @internal */
export const heTo = (top: MeshTopology, h: number): number => top.mesh.tri[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];
/**
 * The half-edge after `h` in its triangle.
 * @internal
 */
export const heNext = (h: number): number => 3 * Math.floor(h / 3) + ((h % 3) + 1) % 3;

/** @internal */
export function topology(mesh: TriMesh): MeshTopology {
    const nV = mesh.pos.length / 3, nT = mesh.tri.length / 3;
    const twin = new Int32Array(3 * nT).fill(-1);
    const byEdge = new Map<number, number[]>();
    for (let h = 0; h < 3 * nT; h++) {
        const a = mesh.tri[h], b = mesh.tri[heNext(h)];
        const key = Math.min(a, b) * nV + Math.max(a, b);
        const list = byEdge.get(key);
        if (list) list.push(h); else byEdge.set(key, [h]);
    }
    const nonManifold: [number, number][] = [];
    let flipped = 0, open = 0;
    for (const [key, hs] of byEdge) {
        if (hs.length === 1) { open++; continue; }
        if (hs.length > 2) { nonManifold.push([Math.floor(key / nV), key % nV]); continue; }
        const [h0, h1] = hs;
        if (mesh.tri[h0] === mesh.tri[h1]) flipped++;
        twin[h0] = h1; twin[h1] = h0;
    }
    const normal = new Float64Array(3 * nT), area = new Float64Array(nT);
    for (let t = 0; t < nT; t++) {
        const a = vtx(mesh, mesh.tri[3 * t]), b = vtx(mesh, mesh.tri[3 * t + 1]), c = vtx(mesh, mesh.tri[3 * t + 2]);
        const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        const l = len(n);
        area[t] = l / 2;
        if (l > 0) { normal[3 * t] = n[0] / l; normal[3 * t + 1] = n[1] / l; normal[3 * t + 2] = n[2] / l; }
    }
    return { mesh, nV, nT, twin, normal, area, nonManifold, flipped, open };
}

/** @internal */
export const triNormal = (top: MeshTopology, t: number): V3 => [top.normal[3 * t], top.normal[3 * t + 1], top.normal[3 * t + 2]];

/** @internal */
export interface Regions {
    /** Region of each triangle. */
    of: Int32Array;
    count: number;
}

/**
 * Split at sharp and open edges.
 * @internal
 */
export function sharpRegions(top: MeshTopology, sharpDeg: number): Regions {
    const cosLimit = Math.cos((sharpDeg * Math.PI) / 180);
    const of = new Int32Array(top.nT).fill(-1);
    let count = 0;
    const stack: number[] = [];
    for (let s = 0; s < top.nT; s++) {
        if (of[s] >= 0) continue;
        of[s] = count; stack.push(s);
        while (stack.length) {
            const t = stack.pop()!;
            for (let k = 0; k < 3; k++) {
                const tw = top.twin[3 * t + k];
                if (tw < 0) continue;
                const u = Math.floor(tw / 3);
                if (of[u] >= 0) continue;
                if (dot(triNormal(top, t), triNormal(top, u)) < cosLimit) continue;
                of[u] = count; stack.push(u);
            }
        }
        count++;
    }
    return { of, count };
}

/**
 * Fold slivers into a neighbor: a region under `minShare` of the model's
 * area joins the neighbor it shares the longest border with. Fine fillets cross the sharp-edge angle in many
 * small steps; this keeps them from becoming parts of their own.
 * @internal
 */
export function mergeSmall(top: MeshTopology, regions: Regions, minShare: number): Regions {
    const of = Int32Array.from(regions.of);
    let total = 0;
    for (let t = 0; t < top.nT; t++) total += top.area[t];
    for (let pass = 0; pass < 8; pass++) {
        const area = new Float64Array(regions.count), count = new Int32Array(regions.count);
        for (let t = 0; t < top.nT; t++) { area[of[t]] += top.area[t]; count[of[t]]++; }
        let changed = false;
        const order = [...area.keys()].filter((r) => count[r] > 0).sort((a, b) => area[a] - area[b]);
        for (const r of order) {
            if (count[r] === 0 || area[r] >= minShare * total) continue;
            const shared = new Map<number, number>();
            for (let t = 0; t < top.nT; t++) {
                if (of[t] !== r) continue;
                for (let k = 0; k < 3; k++) {
                    const tw = top.twin[3 * t + k];
                    if (tw < 0) continue;
                    const s = of[Math.floor(tw / 3)];
                    if (s === r) continue;
                    const a = top.mesh.tri[3 * t + k], b = top.mesh.tri[3 * t + (k + 1) % 3];
                    const l = hypot3(top.mesh.pos[3 * a] - top.mesh.pos[3 * b], top.mesh.pos[3 * a + 1] - top.mesh.pos[3 * b + 1], top.mesh.pos[3 * a + 2] - top.mesh.pos[3 * b + 2]);
                    shared.set(s, (shared.get(s) ?? 0) + l);
                }
            }
            let to = -1, most = 0;
            for (const [s, l] of shared) if (l > most) { most = l; to = s; }
            if (to < 0) continue;
            for (let t = 0; t < top.nT; t++) if (of[t] === r) of[t] = to;
            area[to] += area[r]; count[to] += count[r]; area[r] = 0; count[r] = 0;
            changed = true;
        }
        if (!changed) break;
    }
    // Renumber densely.
    const map = new Map<number, number>();
    for (let t = 0; t < top.nT; t++) { if (!map.has(of[t])) map.set(of[t], map.size); of[t] = map.get(of[t])!; }
    return { of, count: map.size };
}

