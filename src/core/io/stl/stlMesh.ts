/**
 * An STL file as an indexed triangle mesh with its half-edge twins.
 *
 * STL stores every triangle's three corners by value. Corners the file's
 * own precision cannot tell apart (within a few 32-bit float roundings of
 * the model's largest coordinate, `stlFloat32Floor`) are one vertex, at
 * the first one's position; nothing farther apart is welded. A triangle with two equal corners is left out and
 * counted. Half-edge `h = 3t + k` runs from corner `k` of triangle `t` to
 * corner `k + 1`; its twin is the half-edge of the other triangle on the
 * same edge, run the other way. An edge with more than two triangles, or
 * whose two triangles run it the same way, has no twins: the mesh is cut
 * there, and a component that is not closed is read as a sheet.
 * @internal
 */
import { cross, len, scale, sub, type V3 } from './stlMath';
import { stlFloat32Floor } from '../../math/tolerances/io';

/** @internal */
export interface StlMesh {
    /** `x, y, z` per vertex. */
    pos: Float64Array;
    /** Three vertex indices per triangle. */
    tri: Uint32Array;
    nV: number;
    nT: number;
    /** The twin half-edge, or -1 (open, non-manifold or misoriented edge). */
    twin: Int32Array;
    /** Unit normal per triangle (zero for a triangle of no area). */
    normal: Float64Array;
    area: Float64Array;
    /** Component of each triangle (connected through twins). */
    component: Int32Array;
    components: number;
    /** Whether every half-edge of the component has a twin. */
    closed: boolean[];
    /** Triangles left out: two equal corners. */
    degenerate: number;
    /** Edges with more than two triangles. */
    nonManifoldEdges: number;
    /** Edges whose two triangles run them the same way. */
    misorientedEdges: number;
    /** The file's own name for the solid (ASCII `solid name`), if any. */
    name?: string;
}

/** Binary STL: an 80-byte header, a count, and 50 bytes a triangle, when the size says so. */
function isBinaryStl(bytes: Uint8Array): boolean {
    if (bytes.length < 84) return false;
    const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    return 84 + n * 50 === bytes.length;
}

/**
 * The corners of an STL file's triangles, nine numbers a triangle, binary
 * or ASCII (a facet of more than three corners as a fan), and the solid's
 * name. Throws on a file that is neither.
 * @internal
 */
export function readStlCorners(bytes: Uint8Array): { corners: Float64Array; name?: string } {
    if (isBinaryStl(bytes)) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const n = dv.getUint32(80, true);
        const corners = new Float64Array(n * 9);
        for (let t = 0; t < n; t++) {
            const o = 84 + t * 50 + 12; // past the normal
            for (let k = 0; k < 9; k++) corners[t * 9 + k] = dv.getFloat32(o + k * 4, true);
        }
        return { corners };
    }
    const text = new TextDecoder().decode(bytes);
    const head = /^\s*solid\b[ \t]*([^\r\n]*)/.exec(text);
    if (!head) throw new Error('This is not an STL file: it is not binary STL by its size, and does not start with "solid".');
    const pts: number[] = [];
    let facet: number[] = [];
    for (const line of text.split(/\r?\n/)) {
        const w = line.trim().split(/\s+/);
        if (w[0] === 'vertex') {
            const xyz = [+w[1], +w[2], +w[3]];
            if (!xyz.every(Number.isFinite)) throw new Error(`An STL vertex line does not hold three numbers: "${line.trim()}".`);
            facet.push(...xyz);
        } else if (w[0] === 'endloop') {
            for (let k = 1; k + 1 < facet.length / 3; k++) pts.push(...facet.slice(0, 3), ...facet.slice(3 * k, 3 * k + 6));
            facet = [];
        }
    }
    const name = head[1].trim();
    return { corners: Float64Array.from(pts), ...(name ? { name } : {}) };
}

/**
 * Index the corners (one vertex where the format's precision cannot tell them apart) and find the twins
 * and components.
 * @internal
 */
export function indexStl(corners: Float64Array, name?: string): StlMesh {
    const nCorner = corners.length / 3;
    let big = 0;
    for (const c of corners) if (Math.abs(c) > big) big = Math.abs(c);
    // A grid of cells as wide as the weld: a corner looks for an earlier one in its cell and the 26 round it.
    const weld = stlFloat32Floor(big);
    const index = new Map<string, number>();
    const pos: number[] = [];
    const vertexNear = (x: number, y: number, z: number): number | undefined => {
        const i = Math.floor(x / weld), j = Math.floor(y / weld), k = Math.floor(z / weld);
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
            const id = index.get(`${i + a},${j + b},${k + c}`);
            if (id !== undefined && Math.abs(pos[3 * id] - x) <= weld && Math.abs(pos[3 * id + 1] - y) <= weld && Math.abs(pos[3 * id + 2] - z) <= weld) return id;
        }
        return undefined;
    };
    const tri: number[] = [];
    let degenerate = 0;
    for (let t = 0; t < nCorner / 3; t++) {
        const ids: number[] = [];
        for (let k = 0; k < 3; k++) {
            const o = (3 * t + k) * 3;
            if (!Number.isFinite(corners[o]) || !Number.isFinite(corners[o + 1]) || !Number.isFinite(corners[o + 2])) {
                throw new Error(`Triangle ${t + 1} of the STL file has a corner that is not a finite number.`);
            }
            const [x, y, z] = [corners[o], corners[o + 1], corners[o + 2]];
            const key = weld > 0 ? `${Math.floor(x / weld)},${Math.floor(y / weld)},${Math.floor(z / weld)}` : `${x},${y},${z}`;
            let id = weld > 0 ? vertexNear(x, y, z) : index.get(key);
            if (id === undefined) {
                id = pos.length / 3;
                if (!index.has(key)) index.set(key, id);
                pos.push(x, y, z);
            }
            ids.push(id);
        }
        if (ids[0] === ids[1] || ids[1] === ids[2] || ids[2] === ids[0]) { degenerate++; continue; }
        tri.push(...ids);
    }
    const P = Float64Array.from(pos), T = Uint32Array.from(tri);
    const nT = T.length / 3;
    const normal = new Float64Array(3 * nT), area = new Float64Array(nT);
    const at = (v: number): V3 => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
    for (let t = 0; t < nT; t++) {
        const a = at(T[3 * t]), c = cross(sub(at(T[3 * t + 1]), a), sub(at(T[3 * t + 2]), a));
        const l = len(c);
        area[t] = l / 2;
        if (l > 0) normal.set(scale(c, 1 / l), 3 * t);
    }
    // Twins: each undirected edge's uses.
    const uses = new Map<string, number[]>();
    for (let h = 0; h < 3 * nT; h++) {
        const a = T[h], b = T[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const list = uses.get(key);
        if (list) list.push(h); else uses.set(key, [h]);
    }
    const twin = new Int32Array(3 * nT).fill(-1);
    let nonManifoldEdges = 0, misorientedEdges = 0;
    for (const list of uses.values()) {
        if (list.length > 2) { nonManifoldEdges++; continue; }
        if (list.length < 2) continue;
        const [g, h] = list;
        if (T[g] === T[h]) { misorientedEdges++; continue; }
        twin[g] = h; twin[h] = g;
    }
    // Components through twins.
    const component = new Int32Array(nT).fill(-1);
    const closed: boolean[] = [];
    let components = 0;
    const stack: number[] = [];
    for (let s = 0; s < nT; s++) {
        if (component[s] >= 0) continue;
        let isClosed = true;
        component[s] = components; stack.push(s);
        while (stack.length) {
            const t = stack.pop()!;
            for (let k = 0; k < 3; k++) {
                const tw = twin[3 * t + k];
                if (tw < 0) { isClosed = false; continue; }
                const u = Math.floor(tw / 3);
                if (component[u] < 0) { component[u] = components; stack.push(u); }
            }
        }
        closed.push(isClosed);
        components++;
    }
    return {
        pos: P, tri: T, nV: P.length / 3, nT, twin, normal, area, component, components, closed,
        degenerate, nonManifoldEdges, misorientedEdges, ...(name ? { name } : {}),
    };
}

/**

 * The vertex a half-edge starts from.

 * @internal

 */
export const heFrom = (m: StlMesh, h: number): number => m.tri[h];
/**
 * The vertex a half-edge ends at.
 * @internal
 */
export const heTo = (m: StlMesh, h: number): number => m.tri[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];
/**
 * The next half-edge round its triangle.
 * @internal
 */
export const heNext = (h: number): number => 3 * Math.floor(h / 3) + ((h % 3) + 1) % 3;
/**
 * A vertex's position.
 * @internal
 */
export const vertexAt = (m: StlMesh, v: number): V3 => [m.pos[3 * v], m.pos[3 * v + 1], m.pos[3 * v + 2]];
/**
 * A triangle's unit normal.
 * @internal
 */
export const triNormal = (m: StlMesh, t: number): V3 => [m.normal[3 * t], m.normal[3 * t + 1], m.normal[3 * t + 2]];
/**
 * A triangle's centroid.
 * @internal
 */
export function triCentroid(m: StlMesh, t: number): V3 {
    const c: V3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) { const v = m.tri[3 * t + k]; c[0] += m.pos[3 * v] / 3; c[1] += m.pos[3 * v + 1] / 3; c[2] += m.pos[3 * v + 2] / 3; }
    return c;
}
