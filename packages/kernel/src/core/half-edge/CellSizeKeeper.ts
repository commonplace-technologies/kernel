/**
 * `HalfEdgeMeshIO.modelCellSize` kept from what each settle changed, instead of
 * measured over every edge at each one (`settleAsLoaded`).
 *
 * The cell size is the larger of the power of two at or under the median
 * edge length and a floor from the box's diagonal. The power of two at
 * or under the median is the power whose bucket holds the median, so a
 * count of edges per power of two is enough: an edge's power is taken
 * out and put back as it changes. The floor reads the box: a box kept
 * only growing bounds it from above, and when that bound's floor is
 * still under the median's power, the floor does not decide; otherwise
 * the box is measured.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

interface Kept {
    /**
     * Each counted half-edge's power, by id (an edge is counted at its half
     * with the lower id). By id, not by object: an undo or redo can put a
     * new half-edge object in place under an old id, and the old object's
     * count must go with it.
     */
    readonly power: Map<string, number>;
    /** Edges per power. */
    readonly counts: Map<number, number>;
    total: number;
    /** A box holding every vertex (it only grows). */
    box: [number, number, number, number, number, number];
    /** `HalfEdgeMeshIO.MODEL_CELLS_ACROSS`. */
    readonly across: number;
}

const kept = new WeakMap<HalfEdgeMesh, Kept>();

/** The power of an edge's length; `null` when not counted (no twin, the higher id, zero length). */
function powerOf(h: HalfEdge): number | null {
    const t = h.twin;
    if (!t || t.id < h.id) return null;
    const d = t.vertex.position.distanceTo(h.vertex.position);
    return d > 0 ? Math.floor(libm.log2(d)) : null;
}

function boxOf(mesh: HalfEdgeMesh): [number, number, number, number, number, number] {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
        if (p.z < z0) z0 = p.z; if (p.z > z1) z1 = p.z;
    }
    return [x0, y0, z0, x1, y1, z1];
}

function count(k: Kept, h: HalfEdge, inMesh: boolean): void {
    const was = k.power.get(h.id);
    if (was !== undefined) {
        k.power.delete(h.id);
        const n = k.counts.get(was)! - 1;
        if (n === 0) k.counts.delete(was); else k.counts.set(was, n);
        k.total--;
    }
    const now = inMesh ? powerOf(h) : null;
    if (now === null) return;
    k.power.set(h.id, now);
    k.counts.set(now, (k.counts.get(now) ?? 0) + 1);
    k.total++;
}

/** Count `h`'s id again, as the mesh holds it now (or not at all). */
function recount(k: Kept, mesh: HalfEdgeMesh, h: HalfEdge): void {
    const live = mesh.halfEdges.get(h.id);
    count(k, live ?? h, live !== undefined);
}

/**
 * Start keeping `mesh`'s cell size from all of it, with the floor's
 * cells across the box `across`.
 * @internal
 */
export function keepCellSize(mesh: HalfEdgeMesh, across: number): void {
    const k: Kept = { power: new Map(), counts: new Map(), total: 0, box: boxOf(mesh), across };
    for (const h of mesh.halfEdges.values()) count(k, h, true);
    kept.set(mesh, k);
}

/**
 * `mesh`'s cell size after an edit that changed the edges of `touched`
 * (in the mesh or gone), moved or added the vertices of `vertices`;
 * `null` when it is not kept (the caller measures it whole).
 * @internal
 */
export function keptCellSize(mesh: HalfEdgeMesh, touched: Iterable<HalfEdge>, gone: Iterable<HalfEdge>,
    vertices: Iterable<{ position: { x: number; y: number; z: number } }>): number | null {
    const k = kept.get(mesh);
    if (!k) return null;
    // Each by the half-edge its id names now, if any: a gone object's id
    // may be held by the object put in its place.
    for (const h of gone) recount(k, mesh, h);
    for (const h of touched) recount(k, mesh, h);
    const b = k.box;
    for (const v of vertices) {
        const p = v.position;
        if (p.x < b[0]) b[0] = p.x; if (p.x > b[3]) b[3] = p.x;
        if (p.y < b[1]) b[1] = p.y; if (p.y > b[4]) b[4] = p.y;
        if (p.z < b[2]) b[2] = p.z; if (p.z > b[5]) b[5] = p.z;
    }
    return cellSizeOf(mesh, k);
}

/** The power of two at or under the median, and the floor from the box. */
function cellSizeOf(mesh: HalfEdgeMesh, k: Kept): number {
    if (k.total === 0) return 1;
    const powers = [...k.counts.keys()].sort((a, b) => a - b);
    const at = k.total >> 1;
    let seen = 0;
    let median = powers[powers.length - 1];
    for (const p of powers) {
        seen += k.counts.get(p)!;
        if (seen > at) { median = p; break; }
    }
    const atMost = 2 ** median;
    if (floorOf(k.box, k.across) <= atMost) return atMost;
    k.box = boxOf(mesh);
    return Math.max(floorOf(k.box, k.across), atMost);
}

function floorOf(b: readonly number[], across: number): number {
    if (b[0] > b[3]) return 0;
    const x = hypot3(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / across;
    if (!(x > 0) || !Number.isFinite(x)) return 0;
    const p = 2 ** Math.ceil(libm.log2(x));
    return Math.min(1, p < x ? p * 2 : p);
}

/**
 * Stop keeping `mesh`'s cell size (an edit it did not see).
 * @internal
 */
export function forgetCellSize(mesh: HalfEdgeMesh): void {
    kept.delete(mesh);
}
