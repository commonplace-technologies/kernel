/**
 * The curved half-edges whose hull box ({@link curveReachBox}) may meet a
 * box, for `LocalReach.halfEdgesNearBox`. The spatial index holds a curved
 * edge along its polyline, not its hull, so that read took every curved
 * half-edge of the model and tested its box: a draw cost what the model's
 * curves did. The boxes are kept between reads in a uniform grid, and only
 * the half-edges the change journal (ADR-120) says were written, or whose
 * end it says moved, are boxed again.
 *
 * A box reads the half-edge's curve and the positions of its two ends.
 * A curve record is never written after it is assigned (a writer assigns
 * a copy, `EdgeCurveCopy.ts`; the frozen records under the kernel's
 * self-checks hold every writer to it), so a new curve is a write to the
 * half-edge; a new end is a write to it or its twin; a moved end is a
 * write to that vertex.
 *
 * **Never wrong, only slower.** The answer is every curved half-edge whose
 * kept box meets the box, and every one with no box or no twin (which the
 * read keeps whatever its box), so exactly the half-edges the whole walk
 * keeps. `null` when the half-edge map is not journaled or an entity the
 * journal cannot see is in the mesh: the caller walks every curved
 * half-edge. Under the kernel's self-checks the caller compares the two.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournalMap, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { curveReachBox } from './EdgeCurveReach';
import { cellsOf } from './JournaledFaceGrid';

/** A half-edge given more grid cells than this is tested on every read instead. */
const MAX_CELLS_PER_EDGE = 64;

/** A read over more cells than this tests every kept box instead. */
const MAX_CELLS_PER_READ = 4096;

interface Entry {
    /** The box; `null` keeps the half-edge on every read (no box, or no twin). */
    readonly box: Float64Array | null;
    readonly cells: readonly string[];
    readonly ends: readonly Vertex[];
}

interface GridState {
    readonly reader: JournalReader;
    readonly entries: Map<HalfEdge, Entry>;
    readonly grid: Map<string, Set<HalfEdge>>;
    /** Out of the grid: no box (kept on every read) or too many cells (box tested on every read). */
    readonly always: Set<HalfEdge>;
    /** The kept half-edges at each end. */
    readonly atVertex: Map<Vertex, Set<HalfEdge>>;
    wide: number;
    wideAtRebuild: number;
    cell: number;
}

const states = new WeakMap<HalfEdgeMesh, GridState>();

/**
 * The curved half-edges of `mesh` whose box may meet `[min, max]` (module
 * note), in no particular order, or `null` when the caller must walk them.
 * @internal
 */
export function curvedHalfEdgesNearBox(
    mesh: HalfEdgeMesh,
    min: { x: number; y: number; z: number },
    max: { x: number; y: number; z: number },
): HalfEdge[] | null {
    if (!(mesh.halfEdges instanceof JournalMap) || !mesh.journal.sighted) return null;
    let s = states.get(mesh);
    if (!s) {
        s = {
            reader: mesh.journal.listen(),
            entries: new Map(),
            grid: new Map(),
            always: new Set(),
            atVertex: new Map(),
            wide: 0,
            wideAtRebuild: 0,
            cell: 1,
        };
        states.set(mesh, s);
        rebuild(mesh, s);
        s.reader.read();
    } else {
        const read = s.reader.read();
        if (read.untracked || !applyWrites(mesh, s, read.entities)) rebuild(mesh, s);
    }
    const q = new Float64Array([min.x, min.y, min.z, max.x, max.y, max.z]);
    const found = new Set<HalfEdge>();
    for (const h of s.always) {
        const box = s.entries.get(h)?.box;
        if (!box || meets(box, q)) found.add(h);
    }
    const cells = cellsOf(q, s.cell, MAX_CELLS_PER_READ);
    if (cells) {
        for (const key of cells) {
            for (const h of s.grid.get(key) ?? []) {
                const box = s.entries.get(h)?.box;
                if (box && meets(box, q)) found.add(h);
            }
        }
    } else {
        for (const [h, e] of s.entries) if (e.box && e.cells.length > 0 && meets(e.box, q)) found.add(h);
    }
    return [...found];
}

function meets(a: Float64Array, b: Float64Array): boolean {
    // `!(a.lo > b.hi)`: the comparisons `curveBoxMissesBox` makes, negated.
    for (let k = 0; k < 3; k++) if (a[k] > b[k + 3] || a[k + 3] < b[k]) return false;
    return true;
}

function rebuild(mesh: HalfEdgeMesh, s: GridState): void {
    s.entries.clear();
    s.grid.clear();
    s.always.clear();
    s.atVertex.clear();
    s.wide = 0;
    const boxes = new Map<HalfEdge, Float64Array | null>();
    const extents: number[] = [];
    for (const h of mesh.curvedHalfEdges()) {
        if (mesh.halfEdges.get(h.id) !== h || h.curve.type === 'line') continue;
        const box = h.twin ? curveReachBox(h) : null;
        boxes.set(h, box);
        if (box) extents.push(Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2]));
    }
    extents.sort((a, b) => a - b);
    const median = extents.length > 0 ? extents[extents.length >> 1] : 0;
    s.cell = median > 0 && Number.isFinite(median) ? median : 1;
    for (const [h, box] of boxes) insert(s, h, box);
    s.wideAtRebuild = s.wide;
}

/** Box again every half-edge the writes touch; `false` when the grid should be rebuilt. */
function applyWrites(mesh: HalfEdgeMesh, s: GridState, written: readonly unknown[]): boolean {
    const touched = new Set<HalfEdge>();
    for (const e of written) {
        if (e instanceof JournaledHalfEdge) {
            touched.add(e);
            if (e.twin) touched.add(e.twin);
        } else if (e instanceof JournaledVertex) {
            for (const h of s.atVertex.get(e) ?? []) touched.add(h);
        }
    }
    for (const h of touched) {
        remove(s, h);
        if (mesh.halfEdges.get(h.id) !== h || h.curve.type === 'line') continue;
        insert(s, h, h.twin ? curveReachBox(h) : null);
    }
    return s.wide <= 2 * s.wideAtRebuild + 64;
}

function insert(s: GridState, h: HalfEdge, box: Float64Array | null): void {
    const ends = h.twin ? [h.vertex, h.twin.vertex] : [h.vertex];
    for (const v of ends) {
        let set = s.atVertex.get(v);
        if (!set) s.atVertex.set(v, (set = new Set()));
        set.add(h);
    }
    const cells = box ? cellsOf(box, s.cell, MAX_CELLS_PER_EDGE) : null;
    if (!cells) {
        s.always.add(h);
        if (box) s.wide++;
        s.entries.set(h, { box, cells: [], ends });
        return;
    }
    for (const key of cells) {
        let set = s.grid.get(key);
        if (!set) s.grid.set(key, (set = new Set()));
        set.add(h);
    }
    s.entries.set(h, { box, cells, ends });
}

function remove(s: GridState, h: HalfEdge): void {
    const e = s.entries.get(h);
    if (!e) return;
    s.entries.delete(h);
    if (s.always.delete(h) && e.box) s.wide--;
    for (const v of e.ends) {
        const set = s.atVertex.get(v);
        if (!set) continue;
        set.delete(h);
        if (set.size === 0) s.atVertex.delete(v);
    }
    for (const key of e.cells) {
        const set = s.grid.get(key);
        if (!set) continue;
        set.delete(h);
        if (set.size === 0) s.grid.delete(key);
    }
}
