/**
 * A triangle mesh read from a file, welded by position, with the twin of
 * each half-edge. Half-edge `h = 3t + k` runs from corner `k` of triangle
 * `t` to corner `k + 1`.
 */
import { cross, len, type V3 } from './vec';

export interface TriMesh {
    /** `x, y, z` per vertex. */
    pos: Float64Array;
    /** Three vertex indices per triangle. */
    tri: Uint32Array;
}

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

export const vtx = (m: TriMesh, i: number): V3 => [m.pos[3 * i], m.pos[3 * i + 1], m.pos[3 * i + 2]];
export const heFrom = (top: MeshTopology, h: number): number => top.mesh.tri[h];
export const heTo = (top: MeshTopology, h: number): number => top.mesh.tri[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];
/** The half-edge after `h` in its triangle. */
export const heNext = (h: number): number => 3 * Math.floor(h / 3) + ((h % 3) + 1) % 3;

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

export const triNormal = (top: MeshTopology, t: number): V3 => [top.normal[3 * t], top.normal[3 * t + 1], top.normal[3 * t + 2]];

/** Axis-aligned size of the mesh. */
export function bounds(mesh: TriMesh): { min: V3; max: V3; size: V3 } {
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mesh.pos.length; i += 3) for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], mesh.pos[i + k]); max[k] = Math.max(max[k], mesh.pos[i + k]);
    }
    return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}
