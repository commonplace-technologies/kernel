/**
 * The faces whose containment box ({@link faceContainmentBox}) holds a
 * point, for the `detectFace` enclosing-face scan (ADR-006 H2). That scan
 * runs once per closed loop and took every face's box afresh, walking every
 * face's loop: authoring N separate faces walked N² loops (4,000 triangles,
 * ~4 s). Here the boxes are kept between scans in a uniform grid, and only
 * the faces the change journal (ADR-120) says were written are boxed again.
 *
 * **Never wrong, only slower.** The answer is the scan's own: the faces
 * whose box holds the point, plus every face whose box is not kept (see
 * below), in the order of `mesh.faces`, which the scan still tests with
 * `faceMayContainPoint` and `pointInFaceTrimmed`. So the first face that
 * contains the point is the one the full scan finds. Where the index cannot
 * answer that way it returns `null` and the caller scans every face:
 *
 * - the mesh's maps are not journaled, or an entity the journal cannot see
 *   is in the mesh (`KernelJournal.sighted`);
 * - the faces' entry serials (`_inserted`) do not follow the map's order.
 *
 * **What is kept.** A box is kept only for a face whose box the journal
 * covers: every edge of its outer loop a line, and any rails (a ruled quad,
 * ADR-003) straight edges of that loop, which add nothing to its box. Its
 * inputs are then the loop's `.next`, `.vertex`, `.twin` and `.curve`, the
 * face's `outerLoop` and `surface`, and the vertex positions, each written
 * through a journaled setter. In-place writes to a curve or surface record
 * are not journaled (ADR-120 P2): a rail turned to its twin in place
 * (`MeshReverse`) is the same segment, and a face with a curved edge or
 * other rails is returned on every query and tested live. A face too large
 * for the grid is kept out of it, its box tested against every query point
 * (on a façade, each panel's face round its windows).
 *
 * A written face, the faces of a written half-edge and of its twin, and the
 * faces around a written vertex (a moved point) are boxed again.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { faceContainmentBox, pointInBox } from './FacePrefilter';
import { hasRails } from './FaceSurface';
import { ringNext } from './VertexRing';

/** A face given more grid cells than this is kept out of the grid, its box tested on every query instead. */
const MAX_CELLS_PER_FACE = 64;

/** Bound on a ring or loop walk: a corrupt chain must not spin. */
const MAX_WALK = 4096;

interface Entry {
    /** The padded box, when it is kept; `null` returns the face on every query. */
    readonly box: Float64Array | null;
    /** The grid cells holding the face; empty when it is returned on every query. */
    readonly cells: readonly string[];
    /** Whether the face has an outer loop (the scan skips one without). */
    readonly bounded: boolean;
}

interface IndexState {
    readonly reader: JournalReader;
    readonly entries: Map<Face, Entry>;
    readonly grid: Map<string, Set<Face>>;
    /** Faces out of the grid: no kept box (returned on every query), or too many cells (box tested on every query). */
    readonly always: Set<Face>;
    /** Faces in {@link always} with a kept box (too many cells), now and after the last rebuild. */
    wide: number;
    wideAtRebuild: number;
    cell: number;
    /** The highest entry serial of a face in the index. */
    lastInserted: number;
    /** The faces' serials follow the map's order (checked on each rebuild). */
    ordered: boolean;
}

const states = new WeakMap<HalfEdgeMesh, IndexState>();

/**
 * The faces of `mesh` that may contain `point` (module note), in the order
 * of `mesh.faces`, or `null` when the caller must scan every face.
 * @internal
 */
export function enclosingFaceCandidates(mesh: HalfEdgeMesh, point: Vector3): Face[] | null {
    const all = mesh.faces;
    if (!(all instanceof JournalMap) || !mesh.journal.sighted) return null;
    let s = states.get(mesh);
    if (!s) {
        s = {
            reader: mesh.journal.listen(),
            entries: new Map(),
            grid: new Map(),
            always: new Set(),
            wide: 0,
            wideAtRebuild: 0,
            cell: 1,
            lastInserted: 0,
            ordered: false,
        };
        states.set(mesh, s);
    }
    const read = s.reader.read();
    if (read.untracked || !s.ordered || !applyWrites(mesh, s, read.entities)) rebuild(mesh, s);
    if (!s.ordered) return null;

    // A face too large for the grid keeps its box all the same: tested
    // here, as the caller's `faceMayContainPoint` would test it.
    const found: Face[] = [];
    for (const f of s.always) {
        const box = s.entries.get(f)?.box;
        if (!box || pointInBox(point, box)) found.push(f);
    }
    const here = s.grid.get(cellKey(point.x, point.y, point.z, s.cell));
    if (here) {
        for (const f of here) {
            const box = s.entries.get(f)?.box;
            if (box && pointInBox(point, box)) found.push(f);
        }
    }
    return found.sort(byEntry);
}

function byEntry(a: Face, b: Face): number {
    return serial(a) - serial(b);
}

function serial(f: Face): number {
    return f instanceof JournaledFace ? f._inserted : 0;
}

/** Index every face again, choosing the cell size from the boxes. */
function rebuild(mesh: HalfEdgeMesh, s: IndexState): void {
    s.entries.clear();
    s.grid.clear();
    s.always.clear();
    s.wide = 0;
    s.ordered = true;
    s.lastInserted = 0;
    const boxes = new Map<Face, Float64Array | null>();
    const extents: number[] = [];
    for (const f of mesh.faces.values()) {
        const n = serial(f);
        if (!(n > s.lastInserted)) {
            s.ordered = false;
            return;
        }
        s.lastInserted = n;
        const box = keptBox(f);
        boxes.set(f, box);
        if (box) extents.push(Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2]));
    }
    extents.sort((a, b) => a - b);
    const median = extents.length > 0 ? extents[extents.length >> 1] : 0;
    s.cell = median > 0 && Number.isFinite(median) ? median : 1;
    for (const [f, box] of boxes) insert(s, f, box);
    s.wideAtRebuild = s.wide;
}

/**
 * Box again every face the written entities touch. `false` when the index
 * must be rebuilt instead: a ring walk did not close, a face entered out
 * of order, or the faces too large for the grid have grown well past their
 * count at the last rebuild (the cell size no longer fits the model).
 */
function applyWrites(mesh: HalfEdgeMesh, s: IndexState, written: readonly unknown[]): boolean {
    const touched = new Set<Face>();
    const add = (f: Face | null | undefined): void => { if (f) touched.add(f); };
    for (const e of written) {
        if (e instanceof JournaledFace) add(e);
        else if (e instanceof JournaledHalfEdge) {
            add(e.face);
            add(e.twin?.face);
        } else if (e instanceof JournaledVertex) {
            if (!facesAround(e, add)) return false;
        }
    }
    for (const f of touched) {
        const known = s.entries.has(f);
        remove(s, f);
        if (mesh.faces.get(f.id) !== f) continue;
        const n = serial(f);
        if (!known) {
            if (!(n > s.lastInserted)) return false;
        }
        if (n > s.lastInserted) s.lastInserted = n;
        insert(s, f, keptBox(f));
    }
    return s.wide <= 2 * s.wideAtRebuild + 64;
}

/** The faces on either side of each edge at `v`; `false` when the ring walk does not close. */
function facesAround(v: Vertex, add: (f: Face | null | undefined) => void): boolean {
    const first = v.halfEdge;
    if (!first) return true;
    let h: HalfEdge | null = first;
    for (let i = 0; i < MAX_WALK; i++) {
        if (!h) return false;
        add(h.face);
        add(h.twin?.face);
        h = ringNext(h);
        if (h === first) return true;
    }
    return false;
}

/** The face's padded box when the journal covers it (module note), else `null`. */
function keptBox(f: Face): Float64Array | null {
    const start = f.outerLoop;
    if (!start) return null;
    let h: HalfEdge | null = start;
    for (let i = 0; i < MAX_WALK; i++) {
        if (!h || h.curve.type !== 'line') return null;
        h = h.next;
        if (h === start) break;
    }
    if (h !== start) return null;
    const s = f.surface;
    if (hasRails(s) && !(onLoop(s.railA, f) && onLoop(s.railB, f))) return null;
    const box = new Float64Array(6);
    return faceContainmentBox(f, box) ? box : null;
}

/** A straight edge of `f`'s loop, either half: a rail that adds nothing to the loop's box. */
function onLoop(rail: HalfEdge, f: Face): boolean {
    return rail.curve.type === 'line' && (rail.face === f || rail.twin?.face === f);
}

function insert(s: IndexState, f: Face, box: Float64Array | null): void {
    const bounded = f.outerLoop !== null;
    if (!bounded) {
        s.entries.set(f, { box: null, cells: [], bounded });
        return;
    }
    const cells = box ? cellsOf(box, s.cell) : null;
    if (!cells) {
        s.always.add(f);
        if (box) s.wide++;
        s.entries.set(f, { box, cells: [], bounded });
        return;
    }
    for (const key of cells) {
        let set = s.grid.get(key);
        if (!set) s.grid.set(key, (set = new Set()));
        set.add(f);
    }
    s.entries.set(f, { box, cells, bounded });
}

function remove(s: IndexState, f: Face): void {
    const e = s.entries.get(f);
    if (!e) return;
    s.entries.delete(f);
    if (s.always.delete(f) && e.box) s.wide--;
    for (const key of e.cells) {
        const set = s.grid.get(key);
        if (!set) continue;
        set.delete(f);
        if (set.size === 0) s.grid.delete(key);
    }
}

/** The keys of the cells `box` covers, or `null` when there are too many. */
function cellsOf(box: Float64Array, cell: number): string[] | null {
    const lo = [0, 1, 2].map((k) => Math.floor(box[k] / cell));
    const hi = [0, 1, 2].map((k) => Math.floor(box[k + 3] / cell));
    let count = 1;
    for (let k = 0; k < 3; k++) {
        if (!Number.isFinite(lo[k]) || !Number.isFinite(hi[k])) return null;
        count *= hi[k] - lo[k] + 1;
    }
    if (count > MAX_CELLS_PER_FACE) return null;
    const keys: string[] = [];
    for (let x = lo[0]; x <= hi[0]; x++) {
        for (let y = lo[1]; y <= hi[1]; y++) {
            for (let z = lo[2]; z <= hi[2]; z++) keys.push(`${x},${y},${z}`);
        }
    }
    return keys;
}

function cellKey(x: number, y: number, z: number, cell: number): string {
    return `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
}
