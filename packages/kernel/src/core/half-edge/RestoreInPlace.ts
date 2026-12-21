/**
 * Put a mesh back to a snapshot it was taken from, cheaply when it can.
 *
 * A Move, Rotate or Scale preview restores the gesture's start snapshot
 * on every pointer move and displaces the vertices again from there.
 * `fromJSON` rebuilds every vertex, half-edge, face and the whole spatial
 * index to do that: 0.2–0.3 s at 12,000 faces, 2.3 s at 48,000.
 * When the
 * preview moved vertices and changed nothing else, which is the common
 * case, the mesh differs from the snapshot only in those positions, and
 * putting them back is all a restore has to do.
 *
 * {@link restoreFromSnapshot} decides that from the JSON, not from what
 * the caller says it did: the mesh's `toJSON()` must equal `snapshot`
 * record for record, in the same order, except for vertex positions.
 * Anything else (an added or removed element, a changed curve, a changed
 * top-level record, a different order) falls back to `fromJSON`. Element
 * counts are compared first, so a preview that changed topology pays
 * nothing for the check.
 *
 * What an in-place restore keeps that `fromJSON` would replace: the
 * element objects (the same `Vertex`, `HalfEdge` and `Face` objects, with
 * the positions of the snapshot), and the order of items inside a spatial
 * index cell (the restored items are re-inserted at the end of theirs).
 * Neither is part of the saved state, so nothing a command records
 * depends on which path ran.
 *
 * Once the undo replay's chunk has loaded, a restore to a snapshot marked
 * with {@link markRestorePoint} or taken by {@link snapshotForRestore}
 * first tries the journal (`JournalRestore.ts`): only the records the
 * preview changed are written back, whatever it changed, so a preview
 * that adds faces no longer reloads the whole mesh.
 * @internal
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { halfEdgesOfEdge } from './RadialRingCore';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { meshToJSON } from './HalfEdgeMeshIO';

type Json = Record<string, unknown>;

/**
 * Structural equality over two JSON values.
 * @internal
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false;
        return true;
    }
    if (Array.isArray(b)) return false;
    const x = a as Json, y = b as Json;
    let count = 0;
    for (const k in x) {
        if (x[k] === undefined) continue;
        count++;
        if (!jsonEqual(x[k], y[k])) return false;
    }
    for (const k in y) if (y[k] !== undefined) count--;
    return count === 0;
}

type VertexRecord = { id: string; position: number[]; halfEdge?: string; isPoint?: true; tol?: number };

/**
 * Make `mesh` equal to `snapshot` (a `toJSON()` of it): in place when only
 * vertex positions differ, by `fromJSON` otherwise. Returns `true` when it
 * restored in place.
 * @internal
 */
export function restoreFromSnapshot(mesh: HalfEdgeMesh, snapshot: Json): boolean {
    const journal = journalRestoreOf(mesh, snapshot);
    if (journal !== null) return journal;
    const inPlace = restoreInPlace(mesh, snapshot);
    if (!inPlace) mesh.fromJSON(snapshot);
    journalRestore?.mark(mesh, snapshot);
    return inPlace;
}

/**
 * Put `mesh` back to `snapshot` from the journal when a restore point at
 * `snapshot` lets it write back only what changed (see
 * {@link markRestorePoint}); `false`, having written nothing, when it
 * cannot. The undo history's restores try this before loading a state
 * whole: a gesture that marked both its ends (Offset) commits without a
 * reload.
 * @internal
 */
export function restoreFromJournal(mesh: HalfEdgeMesh, snapshot: Json): boolean {
    return journalRestoreOf(mesh, snapshot) !== null;
}

/**
 * Tell the restore that `mesh` stands exactly at `snapshot` (a `toJSON()`
 * of it just taken), so that the first restore to it can already write
 * back only what changed. Optional: without it the first restore of a
 * gesture takes the slower path and marks the snapshot itself.
 * @internal
 */
export function markRestorePoint(mesh: HalfEdgeMesh, snapshot: Json): void {
    journalRestore?.mark(mesh, snapshot);
}

/**
 * `mesh`, which stood at the restore point `from`, stands at `to` (its
 * `toJSON()` just taken, after a pass that changed only top-level
 * records): the point moves to `to`, keeping the other points.
 * @internal
 */
export function rebaseRestorePoint(mesh: HalfEdgeMesh, from: Json, to: Json): void {
    journalRestore?.rebase(mesh, from, to);
}

type Snapshot = ReturnType<typeof meshToJSON>;

/** The undo history's checkpoint of a mesh, registered with its replay (see {@link registerSnapshotTaker}). */
let snapshotTaker: ((mesh: HalfEdgeMesh) => Snapshot) | null = null;

/**
 * Take {@link snapshotForRestore}'s snapshots as the undo history takes
 * its checkpoints (`MeshCommands.ts`, once its replay has loaded): built
 * from the change journal where it can say what changed, sharing every
 * other record with the last checkpoint, and equal to `toJSON()`.
 * @internal
 */
export function registerSnapshotTaker(taker: ((mesh: HalfEdgeMesh) => Snapshot) | null): void {
    snapshotTaker = taker;
}

/**
 * A gesture's start (or end) snapshot, equal to `mesh.toJSON()`, marked as
 * a restore point (see {@link markRestorePoint}). Once the undo history's
 * replay has loaded it is that history's checkpoint, which shares the
 * records nothing wrote with the last one: a step committed from two such
 * snapshots diffs, undoes and redoes in what it changed.
 * @internal
 */
export function snapshotForRestore(mesh: HalfEdgeMesh): Snapshot {
    const snapshot = snapshotTaker?.(mesh) ?? meshToJSON(mesh);
    journalRestore?.mark(mesh, snapshot as Json);
    return snapshot;
}

/**
 * The journal restore (`JournalRestore.ts`), registered when the undo
 * replay's chunk loads after first paint; until then a restore takes the
 * paths below.
 * @internal
 */
export interface JournalRestorer {
    mark(mesh: HalfEdgeMesh, snapshot: Json): void;
    restore(mesh: HalfEdgeMesh, snapshot: Json): boolean;
    rebase(mesh: HalfEdgeMesh, from: Json, to: Json): void;
}

let journalRestore: JournalRestorer | null = null;

/** @internal */
export function registerJournalRestore(restorer: JournalRestorer | null): void {
    journalRestore = restorer;
}

/**
 * Restore from the journal: `true` when it wrote the changes back,
 * `false` when a write that threw part-way was loaded whole instead,
 * `null` when it declined and nothing was written.
 */
function journalRestoreOf(mesh: HalfEdgeMesh, snapshot: Json): boolean | null {
    if (!journalRestore) return null;
    try {
        return journalRestore.restore(mesh, snapshot) ? true : null;
    } catch (e) {
        if (KERNEL_SELF_CHECKS) throw e;
        mesh.fromJSON(snapshot);
        journalRestore.mark(mesh, snapshot);
        return false;
    }
}

function restoreInPlace(mesh: HalfEdgeMesh, snapshot: Json): boolean {
    const vertices = snapshot.vertices as VertexRecord[] | undefined;
    const halfEdges = snapshot.halfEdges as unknown[] | undefined;
    const faces = snapshot.faces as unknown[] | undefined;
    if (!Array.isArray(vertices) || !Array.isArray(halfEdges) || !Array.isArray(faces)) return false;
    if (mesh.vertices.size !== vertices.length
        || mesh.halfEdges.size !== halfEdges.length
        || mesh.faces.size !== faces.length) return false;

    const now = meshToJSON(mesh) as Json;
    const keys = Object.keys(now);
    if (keys.length !== Object.keys(snapshot).length) return false;
    for (const k of keys) {
        if (k === 'vertices') continue;
        if (!(k in snapshot) || !jsonEqual(now[k], snapshot[k])) return false;
    }

    const nowVertices = now.vertices as VertexRecord[];
    const moved: number[] = [];
    for (let i = 0; i < vertices.length; i++) {
        const a = nowVertices[i];
        const b = vertices[i];
        if (a.id !== b.id || a.halfEdge !== b.halfEdge || a.isPoint !== b.isPoint || a.tol !== b.tol) return false;
        if (Object.keys(b).length !== Object.keys(a).length) return false;
        const p = a.position, q = b.position;
        if (p[0] !== q[0] || p[1] !== q[1] || p[2] !== q[2]) moved.push(i);
    }
    if (moved.length === 0) return true;

    const movedIds = new Set<string>();
    for (const i of moved) {
        const rec = vertices[i];
        const v = mesh.vertices.get(rec.id)!;
        v.position.fromArray(rec.position);
        movedIds.add(rec.id);
    }
    reindexAround(mesh, movedIds);
    return true;
}

/**
 * Re-file every index item whose cells follow a moved vertex: the vertex,
 * each edge with an end there (all halves of the edge, as
 * `indexEdgesAndFaces` files them), and each face with a corner there.
 * A face's cached simple-loop answer is cleared with it.
 * @internal
 */
export function reindexAround(mesh: HalfEdgeMesh, movedIds: ReadonlySet<string>): void {
    const index = mesh.spatialIndex;
    for (const id of movedIds) {
        const v = mesh.vertices.get(id)!;
        index.update({ id: v.id, position: v.position, type: 'vertex' });
    }
    const edges = new Set<string>();
    const faces = new Set<string>();
    for (const e of mesh.halfEdges.values()) {
        const start = e.twin ? e.twin.vertex : e.vertex;
        if (!movedIds.has(e.vertex.id) && !movedIds.has(start.id)) continue;
        if (e.face) faces.add(e.face.id);
        if (edges.has(e.id)) continue;
        for (const x of halfEdgesOfEdge(e)) {
            if (edges.has(x.id)) continue;
            edges.add(x.id);
            const s = x.twin ? x.twin.vertex : x.vertex;
            index.update({ id: x.id, position: s.position, type: 'edge', start: s.position, end: x.vertex.position } as Parameters<typeof index.update>[0]);
        }
    }
    for (const id of faces) {
        const f = mesh.faces.get(id);
        if (!f || !f.outerLoop) continue;
        f.isSimpleCache = null;
        mesh.reindexFace(f);
    }
}
