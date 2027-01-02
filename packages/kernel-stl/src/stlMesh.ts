/**
 * An STL file as an indexed triangle mesh with its half-edge twins.
 *
 * STL stores every triangle's three corners by value. Corners the file's
 * own precision cannot tell apart (within a few roundings of the model's
 * largest coordinate or of its own size, whichever is less, `stlWeld`) are
 * one vertex, at the first one's position; nothing farther apart is welded.
 * A binary file's numbers are 32-bit floats; an ASCII file's carry the
 * digits it states. A triangle with two equal corners is left out and
 * counted. Half-edge `h = 3t + k` runs from corner `k` of triangle `t` to
 * corner `k + 1`; its twin is the half-edge of the other triangle on the
 * same edge, run the other way. An edge with more than two triangles, or
 * whose two triangles run it the same way, has no twins: the mesh is cut
 * there, and a component that is not closed is read as a sheet.
 * @internal
 */
import { cross, len, scale, sub, type V3 } from './stlMath';
import { hypot3 } from '@commonplace-technologies/kernel/internal';
import { FLOAT32_UNIT_ROUNDOFF } from '@commonplace-technologies/kernel/internal';
import { STL_PRINTED_DIGITS, stlDigitsRoundoff, stlPrintedRoundoff, stlWeld } from '@commonplace-technologies/kernel/internal';
import { IMPORT_SEAM_REL, wedgePairs } from '@commonplace-technologies/kernel/internal';
import { pushAll } from '@commonplace-technologies/kernel/internal';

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
    /** The unit roundoff of the file's numbers: float32 for binary, what an ASCII file's digits state. */
    roundoff: number;
}

/** Binary STL: an 80-byte header, a count, and 50 bytes a triangle, when the size says so. */
function isBinaryStl(bytes: Uint8Array): boolean {
    if (bytes.length < 84) return false;
    const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    return 84 + n * 50 === bytes.length;
}

/** How many significant digits a number in an ASCII file states (`-0.012300e+02`: five). */
function significantDigits(word: string): number {
    const mantissa = word.replace(/^[+-]/, '').split(/[eE]/)[0].replace('.', '');
    return mantissa.replace(/^0+/, '').length;
}

/**
 * The corners of an STL file's triangles, nine numbers a triangle, binary
 * or ASCII (a facet of more than three corners as a fan), the solid's
 * name, and the unit roundoff of the file's numbers; for an ASCII file
 * that prints them to a fixed width of six digits or more, also the
 * roundoff that width states (`printedRoundoff`, coarser than float32).
 * Throws on a file that is neither.
 * @internal
 */
export function readStlCorners(bytes: Uint8Array): { corners: Float64Array; name?: string; roundoff: number; printedRoundoff?: number } {
    if (isBinaryStl(bytes)) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const n = dv.getUint32(80, true);
        const corners = new Float64Array(n * 9);
        for (let t = 0; t < n; t++) {
            const o = 84 + t * 50 + 12; // past the normal
            for (let k = 0; k < 9; k++) corners[t * 9 + k] = dv.getFloat32(o + k * 4, true);
        }
        return { corners, roundoff: FLOAT32_UNIT_ROUNDOFF };
    }
    const text = new TextDecoder().decode(bytes);
    const head = /^\s*solid\b[ \t]*([^\r\n]*)/.exec(text);
    if (!head) throw new Error('This is not an STL file: it is not binary STL by its size, and does not start with "solid".');
    const pts: number[] = [];
    let facet: number[] = [];
    let digits = 0;
    // How many numbers state each count of significant digits: a file that prints to a fixed width fills it.
    const widths: number[] = [];
    for (const line of text.split(/\r?\n/)) {
        const w = line.trim().split(/\s+/);
        if (w[0] === 'vertex') {
            const xyz = [+w[1], +w[2], +w[3]];
            if (!xyz.every(Number.isFinite)) throw new Error(`An STL vertex line does not hold three numbers: "${line.trim()}".`);
            pushAll(facet, xyz);
            for (let k = 1; k <= 3; k++) {
                const d = significantDigits(w[k]);
                digits = Math.max(digits, d);
                widths[d] = (widths[d] ?? 0) + 1;
            }
        } else if (w[0] === 'endloop') {
            for (let k = 1; k + 1 < facet.length / 3; k++) pushAll(pts, [...facet.slice(0, 3), ...facet.slice(3 * k, 3 * k + 6)]);
            facet = [];
        }
    }
    const name = head[1].trim();
    // Most numbers printed to one width of at least six digits: the exporter rounded them there.
    const filled = digits >= STL_PRINTED_DIGITS && 2 * (widths[digits] ?? 0) > widths.reduce((n, k) => n + (k ?? 0), 0);
    const big = pts.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    const printed = filled && big > 0 ? stlPrintedRoundoff(digits, big) : undefined;
    return { corners: Float64Array.from(pts), roundoff: stlDigitsRoundoff(digits), ...(printed !== undefined ? { printedRoundoff: printed } : {}), ...(name ? { name } : {}) };
}

/**
 * Index the corners (one vertex where the file's precision, unit roundoff `roundoff`, cannot tell them apart)
 * and find the twins and components.
 * @internal
 */
export function indexStl(corners: Float64Array, name?: string, roundoff = FLOAT32_UNIT_ROUNDOFF): StlMesh {
    const nCorner = corners.length / 3;
    let big = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < corners.length; i++) {
        const c = corners[i];
        if (Math.abs(c) > big) big = Math.abs(c);
        if (c < lo[i % 3]) lo[i % 3] = c;
        if (c > hi[i % 3]) hi[i % 3] = c;
    }
    const size = nCorner ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    // A grid of cells as wide as the weld: a corner looks for an earlier one in its cell and the 26 round it.
    const weld = Number.isFinite(size) ? stlWeld(big, size, roundoff) : 0;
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
        pushAll(tri, ids);
    }
    return meshOf(Float64Array.from(pos), Uint32Array.from(tri), degenerate, roundoff, name);
}

/** The diagonal of the box round the vertices `P`. */
function diagonalOf(P: Float64Array): number {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], P[i]); hi[i % 3] = Math.max(hi[i % 3], P[i]); }
    return P.length ? len(sub(hi, lo)) : 0;
}

/** The mesh of vertices `P` and triangles `T`: normals, areas, twins and components. */
function meshOf(P: Float64Array, T: Uint32Array, degenerate: number, roundoff: number, name?: string): StlMesh {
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
    // Two triangles within the part's linear tolerance of one plane lie on it, as the two sides of a seam do.
    const flush = IMPORT_SEAM_REL * diagonalOf(P);
    let nonManifoldEdges = 0, misorientedEdges = 0;
    for (const list of uses.values()) {
        if (list.length > 2) {
            nonManifoldEdges++;
            // Solids touching along the edge: each triangle twinned with the other side of the wedge of inside it
            // bounds, so each solid closes and stays apart from the other (`wedgePairs`). Unpaired, the edge is cut.
            const ts = list.map((h) => Math.floor(h / 3)), h0 = list[0];
            const a = T[h0], b = T[3 * Math.floor(h0 / 3) + ((h0 % 3) + 1) % 3];
            const pairs = wedgePairs(P, T, ts, Math.min(a, b), Math.max(a, b), flush);
            if (pairs) for (const g of list) {
                const h = list.find((x) => Math.floor(x / 3) === pairs.get(Math.floor(g / 3)));
                if (h !== undefined && T[g] !== T[h]) twin[g] = h;
            }
            continue;
        }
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
        degenerate, nonManifoldEdges, misorientedEdges, roundoff, ...(name ? { name } : {}),
    };
}

/**
 * The mesh with its caps taken out by edge flips (Botsch & Kobbelt 2001, "A
 * robust procedure to eliminate degenerate faces from triangle meshes"). A
 * cap is a triangle whose corner lies on its opposite side, within `band`
 * of it and clear of both its ends: an exporter's fill of a T-junction,
 * three corners in a row along one crease. Whichever region a cap joins, its
 * outline runs out along the crease and back, a fold no face may have
 * (validator rule 43). Flipping the cap's long side joins its corner to the
 * corner of the triangle across, which splits that triangle at the corner:
 * the surface does not move by more than `band`, and the twins, components
 * and closure stay as they were. A flip that would make an edge the mesh
 * already has is not made.
 * @internal
 */
export function flipCaps(m: StlMesh, band: number): StlMesh {
    const T = Uint32Array.from(m.tri);
    const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
    const at = (v: number): V3 => [m.pos[3 * v], m.pos[3 * v + 1], m.pos[3 * v + 2]];
    let flipped = 0;
    for (let pass = 0; pass < MAX_CAP_PASSES; pass++) {
        const mesh = flipped ? meshOf(m.pos, T, m.degenerate, m.roundoff) : m;
        const edges = new Set<string>();
        for (let h = 0; h < 3 * mesh.nT; h++) edges.add(key(T[h], T[heNext(h)]));
        const touched = new Set<number>();
        for (let t = 0; t < mesh.nT; t++) for (let k = 0; k < 3 && !touched.has(t); k++) {
            const h = 3 * t + k, tw = mesh.twin[h];
            if (tw < 0 || touched.has(Math.floor(tw / 3))) continue;
            const a = T[h], b = T[heNext(h)], c = T[heNext(heNext(h))], d = T[heNext(heNext(tw))];
            if (d === c || edges.has(key(c, d))) continue;
            const pa = at(a), ab = sub(at(b), pa), ac = sub(at(c), pa);
            const l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
            const s = (ab[0] * ac[0] + ab[1] * ac[1] + ab[2] * ac[2]) / l2;
            const l = Math.sqrt(l2);
            // A corner a hair from one end is a needle's, not a cap's: flipping there would make another needle.
            if (!(Math.min(s, 1 - s) > CAP_CORNER_INSIDE && Math.min(s, 1 - s) * l > band)) continue;
            if (len(sub(ac, scale(ab, s))) > band) continue;
            // The cap (a, b, c) and the triangle across, (b, a, d), become (c, a, d) and (b, c, d).
            const u = Math.floor(tw / 3);
            T.set([c, a, d], 3 * t);
            T.set([b, c, d], 3 * u);
            edges.add(key(c, d));
            touched.add(t).add(u);
        }
        // A triangle changed this pass is read again on the next, with its twins found afresh.
        if (!touched.size) break;
        flipped += touched.size;
    }
    return flipped ? meshOf(m.pos, T, m.degenerate, m.roundoff, m.name) : m;
}

/** How far inside its long side a cap's corner stands, as a fraction of the side. */
const CAP_CORNER_INSIDE = 0.01;

/** How many times the caps are looked for again after a pass that flipped some (a cap beside a cap). */
const MAX_CAP_PASSES = 8;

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
