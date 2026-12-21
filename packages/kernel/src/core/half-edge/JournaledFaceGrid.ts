/**
 * A grid of per-face boxes kept between queries, boxed again only for the
 * faces the change journal (ADR-120) says were written. Shared by the
 * enclosing-face scan (`FaceBoxIndex.ts`) and the commit imprint's face
 * pairing (`CommitImprintFaceGrid.ts`); each passes the box it keeps.
 *
 * **Never wrong, only slower.** A query answers the faces whose kept box
 * holds the point or meets the box, plus every face whose box is not kept
 * (`keep` returned `null`), in the order of `mesh.faces`, so a caller that
 * tests each candidate as its full scan did finds what that scan finds, in
 * its order. Where the grid cannot answer that way it returns `null` and
 * the caller scans every face:
 *
 * - the mesh's maps are not journaled, or an entity the journal cannot see
 *   is in the mesh (`KernelJournal.sighted`);
 * - the faces' entry serials (`_inserted`) do not follow the map's order.
 *
 * `keep` must read only what a journaled write to the face, to a half-edge
 * of its loops or their twins, or to a vertex of the face names: the
 * loops' `.next`, `.vertex`, `.twin` and `.curve`, the face's loops and
 * `surface`, and the vertex positions. A curve or surface record is never
 * written after it is assigned (a writer assigns a copy; the frozen records
 * under the kernel's self-checks hold every writer to it), so a bent edge
 * or a refit surface is a journaled write too. A face whose box reads
 * anything else (another face, a rail off its loop) is not kept.
 *
 * A face given too many cells is kept out of the grid, its box tested on
 * every query instead (on a façade, each panel's face round its windows).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { ringNext } from './VertexRing';
import { hostEnvVar, KERNEL_SELF_CHECKS } from '../hostEnvironment';

/**
 * Under vitest, every query first checks each kept box against the box
 * read afresh (the journal's rule, ADR-120 D6.2: never trusted untested);
 * not while a benchmark times it.
 */
const CHECK_KEPT_BOXES: boolean = KERNEL_SELF_CHECKS && hostEnvVar('TESS_BENCH') !== '1';

/** A face given more grid cells than this is kept out of the grid, its box tested on every query instead. */
const MAX_CELLS_PER_FACE = 64;

/** A query box over more cells than this tests every kept box instead. */
const MAX_CELLS_PER_QUERY = 4096;

/** Bound on a ring walk: a corrupt chain must not spin. */
const MAX_WALK = 4096;

/** A box, `[minX, minY, minZ, maxX, maxY, maxZ]`. */
type Box6 = Float64Array;

interface Entry {
    /** The box, when it is kept; `null` returns the face on every query. */
    readonly box: Box6 | null;
    /** The grid cells holding the face; empty when it is out of the grid. */
    readonly cells: readonly string[];
}

interface GridState {
    readonly reader: JournalReader;
    readonly entries: Map<Face, Entry>;
    readonly grid: Map<string, Set<Face>>;
    /** Faces out of the grid: no kept box (returned on every query), or too many cells (box tested on every query). */
    readonly always: Set<Face>;
    /** Faces in {@link always} with a kept box (too many cells), now and after the last rebuild. */
    wide: number;
    wideAtRebuild: number;
    cell: number;
    /** The highest entry serial of a face in the grid. */
    lastInserted: number;
    /** The faces' serials follow the map's order (checked on each rebuild). */
    ordered: boolean;
}

/**
 * The queries of one kept grid (module note).
 * @internal
 */
export interface JournaledFaceGrid {
    /** The faces whose box holds `point`, and those not kept; `null`: scan every face. */
    at(mesh: HalfEdgeMesh, point: Vector3): Face[] | null;
    /** The faces whose box meets `box` (closed), and those not kept; `null`: scan every face. */
    near(mesh: HalfEdgeMesh, box: Box6): Face[] | null;
}

/**
 * A grid of the boxes `keep` gives, one per mesh (module note). `keep`
 * returns `null` for a bounded face it cannot box (returned on every
 * query); a face with no outer loop is never returned.
 * @internal
 */
export function journaledFaceGrid(keep: (f: Face, mesh: HalfEdgeMesh) => Box6 | null): JournaledFaceGrid {
    const states = new WeakMap<HalfEdgeMesh, GridState>();
    const current = (mesh: HalfEdgeMesh): GridState | null => {
        if (!(mesh.faces instanceof JournalMap) || !mesh.journal.sighted) return null;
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
        if (read.untracked || !s.ordered || !applyWrites(mesh, s, read.entities, keep)) rebuild(mesh, s, keep);
        if (!s.ordered) return null;
        if (CHECK_KEPT_BOXES) checkKept(mesh, s, keep);
        return s;
    };
    return {
        at(mesh, point) {
            const s = current(mesh);
            if (!s) return null;
            const found: Face[] = [];
            for (const f of s.always) {
                const box = s.entries.get(f)?.box;
                if (!box || holds(box, point)) found.push(f);
            }
            for (const f of s.grid.get(cellKey(point.x, point.y, point.z, s.cell)) ?? []) {
                const box = s.entries.get(f)?.box;
                if (box && holds(box, point)) found.push(f);
            }
            return found.sort(byEntry);
        },
        near(mesh, query) {
            const s = current(mesh);
            if (!s) return null;
            const found = new Set<Face>();
            for (const f of s.always) {
                const box = s.entries.get(f)?.box;
                if (!box || meets(box, query)) found.add(f);
            }
            const cells = cellsOf(query, s.cell, MAX_CELLS_PER_QUERY);
            if (cells) {
                for (const key of cells) {
                    for (const f of s.grid.get(key) ?? []) {
                        const box = s.entries.get(f)?.box;
                        if (box && meets(box, query)) found.add(f);
                    }
                }
            } else {
                for (const [f, e] of s.entries) if (e.box && e.cells.length > 0 && meets(e.box, query)) found.add(f);
            }
            return [...found].sort(byEntry);
        },
    };
}

/** Throw when a kept box is not the box read afresh: a write the journal did not see. */
function checkKept(mesh: HalfEdgeMesh, s: GridState, keep: (f: Face, mesh: HalfEdgeMesh) => Box6 | null): void {
    for (const f of mesh.faces.values()) {
        if (!f.outerLoop) continue;
        const kept = s.entries.get(f)?.box ?? null;
        const fresh = keep(f, mesh);
        if (!sameBox(kept, fresh)) throw new Error(`JournaledFaceGrid: face ${f.id}'s kept box is stale (a write the journal did not see)`);
    }
}

function sameBox(a: Box6 | null, b: Box6 | null): boolean {
    if (!a || !b) return a === b;
    for (let k = 0; k < 6; k++) if (!Object.is(a[k], b[k])) return false;
    return true;
}

function holds(box: Box6, p: Vector3): boolean {
    return p.x >= box[0] && p.x <= box[3] && p.y >= box[1] && p.y <= box[4] && p.z >= box[2] && p.z <= box[5];
}

function meets(a: Box6, b: Box6): boolean {
    for (let k = 0; k < 3; k++) if (a[k] > b[k + 3] || b[k] > a[k + 3]) return false;
    return true;
}

function byEntry(a: Face, b: Face): number {
    return serial(a) - serial(b);
}

function serial(f: Face): number {
    return f instanceof JournaledFace ? f._inserted : 0;
}

/** Index every face again, choosing the cell size from the boxes. */
function rebuild(mesh: HalfEdgeMesh, s: GridState, keep: (f: Face, mesh: HalfEdgeMesh) => Box6 | null): void {
    s.entries.clear();
    s.grid.clear();
    s.always.clear();
    s.wide = 0;
    s.ordered = true;
    s.lastInserted = 0;
    const boxes = new Map<Face, Box6 | null>();
    const extents: number[] = [];
    for (const f of mesh.faces.values()) {
        const n = serial(f);
        if (!(n > s.lastInserted)) {
            s.ordered = false;
            return;
        }
        s.lastInserted = n;
        const box = f.outerLoop ? keep(f, mesh) : null;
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
 * Box again every face the written entities touch. `false` when the grid
 * must be rebuilt instead: a ring walk did not close, a face entered out
 * of order, or the faces too large for the grid have grown well past their
 * count at the last rebuild (the cell size no longer fits the model).
 */
function applyWrites(mesh: HalfEdgeMesh, s: GridState, written: readonly unknown[], keep: (f: Face, mesh: HalfEdgeMesh) => Box6 | null): boolean {
    const touched = new Set<Face>();
    const add = (f: Face | null | undefined): void => { if (f) touched.add(f); };
    const moved = new Set<Vertex>();
    for (const e of written) {
        if (e instanceof JournaledFace) add(e);
        else if (e instanceof JournaledHalfEdge) {
            add(e.face);
            add(e.twin?.face);
        } else if (e instanceof JournaledVertex) {
            if (!facesAround(e, add)) return false;
            moved.add(e);
        }
    }
    // A vertex may hold a second ring cycle that meets the anchor's only
    // there (a sheet touching a solid at a corner): its walk from the
    // anchor misses that cycle's faces. One pass over the half-edges finds
    // every face at a moved vertex (fuzz hunt 1dcfdb6145: a solid moved
    // under such a sheet left the sheet's box stale).
    if (moved.size > 0) {
        for (const h of mesh.halfEdges.values()) {
            if (h.face && !touched.has(h.face) && moved.has(h.vertex)) touched.add(h.face);
        }
    }
    for (const f of touched) {
        const known = s.entries.has(f);
        remove(s, f);
        if (mesh.faces.get(f.id) !== f) continue;
        const n = serial(f);
        if (!known && !(n > s.lastInserted)) return false;
        if (n > s.lastInserted) s.lastInserted = n;
        insert(s, f, f.outerLoop ? keep(f, mesh) : null);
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

function insert(s: GridState, f: Face, box: Box6 | null): void {
    if (!f.outerLoop) {
        s.entries.set(f, { box: null, cells: [] });
        return;
    }
    const cells = box ? cellsOf(box, s.cell, MAX_CELLS_PER_FACE) : null;
    if (!cells) {
        s.always.add(f);
        if (box) s.wide++;
        s.entries.set(f, { box, cells: [] });
        return;
    }
    for (const key of cells) {
        let set = s.grid.get(key);
        if (!set) s.grid.set(key, (set = new Set()));
        set.add(f);
    }
    s.entries.set(f, { box, cells });
}

function remove(s: GridState, f: Face): void {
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

/**
 * The keys of the cells of size `cell` a box `[minX, minY, minZ, maxX,
 * maxY, maxZ]` covers, or `null` when there are more than `max`.
 * @internal
 */
export function cellsOf(box: Box6, cell: number, max: number): string[] | null {
    const lo = [0, 1, 2].map((k) => Math.floor(box[k] / cell));
    const hi = [0, 1, 2].map((k) => Math.floor(box[k + 3] / cell));
    let count = 1;
    for (let k = 0; k < 3; k++) {
        if (!Number.isFinite(lo[k]) || !Number.isFinite(hi[k])) return null;
        count *= hi[k] - lo[k] + 1;
    }
    if (count > max) return null;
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
