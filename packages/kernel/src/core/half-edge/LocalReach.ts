/**
 * Reads of the part of a mesh near a point or a box, through the spatial
 * index, for the draw path's lookups that walked every edge of the model
 * (`findEdgeAtPoint`, the arrangement's stray-edge test and the plane's
 * piece gather, `ArrangementFaceSync.ts`). A draw on a 48k-face model
 * spent seconds in those walks.
 *
 * Each read returns entities in the mesh's own order (when each entered
 * its map, `JournalRecord._inserted`), so a caller that took the first
 * of a tie in a whole-mesh walk takes the same one. `null` when the
 * index or the order cannot be trusted (the index suspended or awaiting
 * a rebuild, a map that is not journaled): the caller walks the mesh.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournalMap, JournalRecord } from './KernelJournal';
import { collectVertexFans, halfEdgesOfEdge, isRingCorruption } from './RadialRingCore';
import type { SpatialItem } from '../spatial/SpatialIndex';
import { hostEnvVar, KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { curveBoxMissesBox, curveBoxMissesRay } from './EdgeCurveReach';
import { curvedHalfEdgesNearBox } from './CurvedEdgeGrid';

/**
 * Under vitest, every local read a caller makes is checked against the
 * whole-mesh walk it replaces (the journal's rule, ADR-120 D6.2: never
 * trusted untested); not while a benchmark times it.
 * @internal
 */
export const CHECK_LOCAL_READS: boolean =
    KERNEL_SELF_CHECKS
    && hostEnvVar('TESS_BENCH') !== '1';

/** Whether the mesh's index and order can serve a local read. */
function localReadable(mesh: HalfEdgeMesh): boolean {
    // (An entity put in a map by hand, which the journal cannot see, never
    // reached the index either.)
    return mesh.halfEdges instanceof JournalMap && mesh.vertices instanceof JournalMap && mesh.journal.sighted
        && !mesh.spatialIndex.suspended;
}

/**
 * The most index cells a local read visits before it walks the mesh, on a
 * small mesh; on a larger one, as many cells as the mesh has half-edges
 * (a cell costs no more than the half-edge the walk would read instead).
 */
const MAX_LOCAL_CELLS = 4096;

/**
 * The index items in cells the box meets, the box first cut to the
 * occupied cells; `null` when the cut box still spans more than
 * `MAX_LOCAL_CELLS` cells (or, on a larger mesh, more cells than it
 * has half-edges) or is not finite. `queryBox` visits every cell
 * of the box, occupied or not: a box padded by a model-scale tolerance on
 * a fine index would visit billions.
 */
function itemsNearBox(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): SpatialItem[] | null {
    const box = cellBoxNear(mesh, min, max);
    return box === null ? null : box === 'empty' ? [] : mesh.spatialIndex.queryBox(box.lo, box.hi);
}

/**
 * The box {@link itemsNearBox} reads: cut to the occupied cells; `'empty'`
 * when it reads nothing, `null` when it cannot be read.
 */
function cellBoxNear(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): { lo: Vector3; hi: Vector3 } | 'empty' | null {
    const index = mesh.spatialIndex;
    const occupied = index.occupiedBounds();
    if (!occupied) return 'empty';
    const lo = min.clone().max(occupied.min);
    const hi = max.clone().min(occupied.max);
    if (![lo.x, lo.y, lo.z, hi.x, hi.y, hi.z].every(Number.isFinite)) return null;
    if (lo.x > hi.x || lo.y > hi.y || lo.z > hi.z) return 'empty';
    const size = index.cellSize;
    const span = (a: number, b: number): number => Math.floor(b / size) - Math.floor(a / size) + 1;
    if (span(lo.x, hi.x) * span(lo.y, hi.y) * span(lo.z, hi.z) > Math.max(MAX_LOCAL_CELLS, mesh.halfEdges.size)) return null;
    return { lo, hi };
}

/**
 * How many index cells a read of the box `[min, max]` visits, the box
 * first cut to the occupied cells ({@link itemsNearBox}); `Infinity` when
 * it cannot be read.
 * @internal
 */
export function cellsNearBox(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): number {
    const box = cellBoxNear(mesh, min, max);
    if (box === null) return Infinity;
    if (box === 'empty') return 0;
    const size = mesh.spatialIndex.cellSize;
    const span = (a: number, b: number): number => Math.floor(b / size) - Math.floor(a / size) + 1;
    return span(box.lo.x, box.hi.x) * span(box.lo.y, box.hi.y) * span(box.lo.z, box.hi.z);
}

/**
 * `items` in the mesh's order, or `null` when one has no entry stamp.
 * @internal
 */
export function inMeshOrder<T>(items: Iterable<T>): T[] | null {
    const list = [...items];
    for (const x of list) if (!(x instanceof JournalRecord) || x._inserted === 0) return null;
    return list.sort((a, b) => (a as unknown as JournalRecord)._inserted - (b as unknown as JournalRecord)._inserted);
}

/**
 * `items` in the mesh's order: when each entered `map` ({@link inMeshOrder}),
 * or, when one carries no entry stamp, its place in a walk of `map`. A
 * total order for a tie-break that ids must not decide: id strings sort
 * by how they were drawn (a counter gaining a digit, a loaded document's
 * UUIDs), while the mesh's order is the order its entities were made in,
 * which save, load and undo keep.
 * @internal
 */
export function sortInMeshOrder<T>(map: ReadonlyMap<string, T>, items: Iterable<T>): T[] {
    const list = [...items];
    const stamped = inMeshOrder(list);
    if (stamped) return stamped;
    const rank = new Map<T, number>();
    for (const x of map.values()) rank.set(x, rank.size);
    const at = (x: T): number => rank.get(x) ?? rank.size;
    return list.sort((a, b) => at(a) - at(b));
}

/**
 * Every half-edge whose edge the index places in a cell the box
 * `[min, max]` meets (every use of it), and every curved half-edge
 * (whose chord, which some tests read, the index does not hold) whose
 * curve's hull box meets the box (kept between reads, `CurvedEdgeGrid.ts`),
 * in the mesh's order. A superset: the
 * caller tests each, and a test of a curved edge reads its chord or its
 * points, all in its hull box. (Every curved half-edge, read whatever
 * its box, made a draw cost what the model's curves did:
 * https://github.com/commonplace-technologies/kernel/issues/348.)
 * @internal
 */
export function halfEdgesNearBox(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): HalfEdge[] | null {
    if (!localReadable(mesh)) return null;
    const items = itemsNearBox(mesh, min, max);
    if (!items) return null;
    const found = new Set<HalfEdge>();
    for (const item of items) {
        if (item.type !== 'edge') continue;
        const h = mesh.halfEdges.get(item.id);
        if (!h || found.has(h)) continue;
        for (const x of halfEdgesOfEdge(h)) found.add(x);
    }
    for (const h of curvedNearBox(mesh, min, max)) {
        if (!found.has(h)) for (const x of halfEdgesOfEdge(h)) found.add(x);
    }
    return inMeshOrder(found);
}

/** The curved half-edges whose hull box meets the box, from the kept boxes or, without them, off every one. */
function curvedNearBox(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): readonly HalfEdge[] {
    const kept = curvedHalfEdgesNearBox(mesh, min, max);
    const walked = kept && !CHECK_LOCAL_READS ? null : curvedNearBoxWalk(mesh, min, max);
    if (kept && walked) {
        const a = new Set(kept), b = new Set(walked);
        if (a.size !== b.size || [...a].some((h) => !b.has(h))) {
            throw new Error(`halfEdgesNearBox: the kept curve boxes found ${a.size} curved half-edges, the walk ${b.size}`);
        }
    }
    return kept ?? walked ?? [];
}

/** The curved half-edges {@link curvedNearBox} keeps, read off every one. */
function curvedNearBoxWalk(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const h of mesh.curvedHalfEdges()) {
        if (mesh.halfEdges.get(h.id) !== h || (h.twin && curveBoxMissesBox(h, min, max))) continue;
        out.push(h);
    }
    return out;
}

/**
 * Every face with an edge the index places within one cell of the ray
 * from `origin` along `dir` (either way along it when `bothWays`), and
 * every face with a curved edge whose curve's hull box comes within a
 * cell of the ray, in the mesh's order. A face whose region
 * holds `origin`, in a plane the ray lies in, has its outer boundary
 * cross the ray: a superset of those faces. `null` when the index cannot
 * serve the read (or the ray crosses too many cells).
 * @internal
 */
export function facesAlongRay(mesh: HalfEdgeMesh, origin: Vector3, dir: Vector3): Face[] | null {
    if (!localReadable(mesh) || !(mesh.faces instanceof JournalMap)) return null;
    const index = mesh.spatialIndex;
    const occupied = index.occupiedBounds();
    if (!occupied) return [];
    if (dir.lengthSq() === 0 || ![origin.x, origin.y, origin.z].every(Number.isFinite)) return null;
    const d = dir.clone().normalize();
    // The stretch of the ray inside the occupied cells (slab test).
    const size = index.cellSize;
    const lo = occupied.min.clone().subScalar(size), hi = occupied.max.clone().addScalar(size);
    let t0 = 0, t1 = Infinity;
    for (const a of ['x', 'y', 'z'] as const) {
        if (d[a] === 0) {
            if (origin[a] < lo[a] || origin[a] > hi[a]) return [];
            continue;
        }
        let u = (lo[a] - origin[a]) / d[a], v = (hi[a] - origin[a]) / d[a];
        if (u > v) [u, v] = [v, u];
        t0 = Math.max(t0, u);
        t1 = Math.min(t1, v);
    }
    if (t0 > t1) return [];
    // Walked in boxes a few cells long, each grown by a cell: past
    // RAY_STEPS of them (a model far larger than its cells), walk the mesh.
    const step = 4 * size;
    if ((t1 - t0) / step > RAY_STEPS) return null;
    const found = new Set<Face>();
    const take = (h: HalfEdge): void => {
        for (const x of halfEdgesOfEdge(h)) if (x.face) found.add(x.face);
    };
    const a = new Vector3(), b = new Vector3();
    for (let t = t0; t <= t1; t += step) {
        a.copy(origin).addScaledVector(d, t);
        b.copy(origin).addScaledVector(d, Math.min(t + step, t1));
        const min = a.clone().min(b).subScalar(size), max = a.clone().max(b).addScalar(size);
        for (const item of index.queryBox(min, max)) {
            if (item.type !== 'edge') continue;
            const h = mesh.halfEdges.get(item.id);
            if (h) take(h);
        }
    }
    for (const h of mesh.curvedHalfEdges()) {
        if (mesh.halfEdges.get(h.id) === h && !(h.twin && curveBoxMissesRay(h, origin, d, size))) take(h);
    }
    return inMeshOrder(found);
}

/** The most boxes a {@link facesAlongRay} walk reads before it walks the mesh. */
const RAY_STEPS = 4096;

/**
 * Every vertex the index places in a cell the box meets, every end of an
 * edge it places there, and both ends of every curved edge whose hull box
 * meets the box (an arc can bulge into the box past the cells the index
 * holds it in), in the mesh's order. A superset.
 * @internal
 */
export function verticesNearBox(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): Vertex[] | null {
    if (!localReadable(mesh)) return null;
    const box = cellBoxNear(mesh, min, max);
    if (box === null) return null;
    const found = new Set<Vertex>();
    for (const h of curvedNearBox(mesh, min, max)) {
        found.add(h.vertex);
        if (h.twin) found.add(h.twin.vertex);
    }
    if (box === 'empty') return inMeshOrder(found);
    // Read the ids, not the items `queryBox` would make of them: an item
    // kept as its id is made only if its entity is there (a vertex; a
    // half-edge with a twin), which the lookups below ask as well.
    mesh.spatialIndex.visitBoxIds(box.lo, box.hi, (id, type, item) => {
        if (type === 'vertex') {
            const v = mesh.vertices.get(id);
            if (v) found.add(v);
        } else if (type === 'edge') {
            const h = mesh.halfEdges.get(id);
            if (!h) return;
            if (!item && !h.twin) return;
            found.add(h.vertex);
            if (h.twin) found.add(h.twin.vertex);
        }
    });
    return inMeshOrder(found);
}

/**
 * The half-edges out of and into each of `vertices` (every use of each
 * edge), in the mesh's order: the edges a whole-mesh walk testing their
 * ends against those vertices would find. `null` when a ring does not
 * close or the order cannot be read.
 *
 * The vertex's fans (ADR-110 D4) are read off its rings, but fans that
 * meet only at the vertex, with no shared edge (a pinched vertex,
 * ADR-110 ruling 5 as amended 2026-11-25), are not joined by any ring: those
 * edges are read from the index cell the vertex lies in, which holds
 * every edge that ends there, and from the curved edges. `null` too when
 * the vertices are so many that a walk of every half-edge is cheaper
 * than a cell read each.
 * @internal
 */
export function halfEdgesAt(mesh: HalfEdgeMesh, vertices: Iterable<Vertex>): HalfEdge[] | null {
    if (!localReadable(mesh)) return null;
    const vs = [...vertices];
    if (vs.length * CELL_READS_PER_WALK_STEP > mesh.halfEdges.size) return null;
    const found = new Set<HalfEdge>();
    const add = (h: HalfEdge): void => {
        if (!found.has(h)) for (const x of halfEdgesOfEdge(h)) found.add(x);
    };
    const bound = mesh.loopWalkBound();
    const at = new Set<Vertex>();
    for (const v of vs) {
        at.add(v);
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, bound, 'halfEdgesAt');
        } catch (e) {
            if (isRingCorruption(e)) return null;
            throw e;
        }
        for (const fan of fans) for (const h of fan) add(h);
        const items = itemsNearBox(mesh, v.position, v.position);
        if (!items) return null;
        for (const item of items) {
            if (item.type !== 'edge') continue;
            const h = mesh.halfEdges.get(item.id);
            if (h && !found.has(h) && endsAt(h, v)) add(h);
        }
    }
    if (at.size > 0) {
        for (const h of mesh.curvedHalfEdges()) {
            if (found.has(h) || mesh.halfEdges.get(h.id) !== h) continue;
            if (at.has(h.vertex) || (h.twin !== null && at.has(h.twin.vertex))) add(h);
        }
    }
    return inMeshOrder(found);
}

/**
 * How many half-edges a whole-mesh walk tests in the time one vertex's
 * ring walk and cell read take, roughly: past `size / this` vertices,
 * {@link halfEdgesAt} leaves the read to the walk.
 */
const CELL_READS_PER_WALK_STEP = 16;

/** Whether an end of `h`'s edge is `v`. */
function endsAt(h: HalfEdge, v: Vertex): boolean {
    for (const x of halfEdgesOfEdge(h)) if (x.vertex === v || x.twin?.vertex === v) return true;
    return false;
}

/**
 * A box around `points`, grown by `pad` on every side.
 * @internal
 */
export function boxAround(points: readonly Vector3[], pad: number): { min: Vector3; max: Vector3 } {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of points) {
        min.min(p);
        max.max(p);
    }
    min.subScalar(pad);
    max.addScalar(pad);
    return { min, max };
}
