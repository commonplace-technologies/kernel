/**
 * File again in the spatial index only what a commit wrote: the entities
 * the change journal saw written since the last settle (ADR-120), so a
 * state written in place reads as its load without a rebuild of the
 * whole index (`settleAsLoaded`).
 *
 * Many edits update a vertex's own entry and not the edges and faces it
 * bounds, or move a vertex in place within its cell; the index then
 * still holds a face where its old centroid was. A load would file it
 * where it is now. Here every written vertex is filed again with what
 * it bounds (`reindexAround`), every written half-edge with the rest of
 * its edge and its faces, every written face, and every entity no
 * longer in the mesh is taken out.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { insertionSerial, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { halfEdgesOfEdge } from './RadialRingCore';

/** Per mesh: a reader opened at its first settle. */
const readers = new WeakMap<HalfEdgeMesh, JournalReader>();

/**
 * What the journal saw written in a mesh since its last settle: the
 * entities still in the mesh, by kind, and the ids of those gone.
 * @internal
 */
export interface SettleWrites {
    readonly vertices: ReadonlySet<Vertex>;
    readonly halfEdges: ReadonlySet<HalfEdge>;
    readonly faces: ReadonlySet<Face>;
    readonly gone: readonly string[];
    /** The half-edges gone, as they were. */
    readonly goneHalfEdges: readonly HalfEdge[];
}

/**
 * What the journal saw written in `mesh` since the last call, or `null`
 * when it cannot say (the first call, or the read is untracked).
 * @internal
 */
export function readSettleWrites(mesh: HalfEdgeMesh): SettleWrites | null {
    let reader = readers.get(mesh);
    if (!reader) readers.set(mesh, reader = mesh.journal.listen());
    const read = reader.read();
    if (read.untracked) return null;
    const vertices = new Set<Vertex>();
    const halfEdges = new Set<HalfEdge>();
    const faces = new Set<Face>();
    const gone: string[] = [];
    const goneHalfEdges: HalfEdge[] = [];
    for (const e of read.entities) {
        if (e instanceof JournaledVertex) {
            if (mesh.vertices.get(e.id) === e) vertices.add(e);
            else if (!mesh.vertices.has(e.id)) gone.push(e.id);
        } else if (e instanceof JournaledHalfEdge) {
            if (mesh.halfEdges.get(e.id) === e) halfEdges.add(e);
            else if (!mesh.halfEdges.has(e.id)) { gone.push(e.id); goneHalfEdges.push(e); }
        } else if (e instanceof JournaledFace) {
            if (mesh.faces.get(e.id) === e) faces.add(e);
            else if (!mesh.faces.has(e.id)) gone.push(e.id);
        }
    }
    return { vertices, halfEdges, faces, gone, goneHalfEdges };
}

/** Per mesh: the insertion serial at its last settle (an entity entered since is new). */
const settledAt = new WeakMap<HalfEdgeMesh, number>();

/**
 * The half-edges whose edge `w` changed: those written, their twins, and
 * every half of an edge at a vertex that moved and was in the mesh at
 * the last settle (a vertex entered since has only new or written edges).
 * Edges at such a vertex are found by one walk of the half-edges: fans
 * that meet only at a vertex (ADR-110 ruling 5) share no ring to read
 * them from.
 * @internal
 */
export function touchedHalfEdges(mesh: HalfEdgeMesh, w: SettleWrites): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    const add = (h: HalfEdge | null): void => {
        if (!h || out.has(h)) return;
        for (const x of halfEdgesOfEdge(h)) { out.add(x); if (x.twin) out.add(x.twin); }
    };
    for (const h of w.halfEdges) { add(h); add(h.twin); }
    const since = settledAt.get(mesh) ?? Infinity;
    const moved = new Set<Vertex>();
    for (const v of w.vertices) if (!(v instanceof JournaledVertex) || v._inserted <= since) moved.add(v);
    if (moved.size > 0) {
        // An edge at a vertex has a half that ends there (its twin starts
        // there); a half with no twin has no other end.
        for (const h of mesh.halfEdges.values()) if (moved.has(h.vertex)) add(h);
    }
    return out;
}

/**
 * Note that `mesh` settled now. The settle's own writes (the one
 * `LINE_CURVE`, the curves an edge's halves share) change no position,
 * index entry or fact, so the next settle need not read them: on a mesh
 * built edit by edit, the first settle writes every straight edge.
 * @internal
 */
export function markSettled(mesh: HalfEdgeMesh): void {
    settledAt.set(mesh, insertionSerial());
    readers.get(mesh)?.read();
}

/**
 * File again in `mesh`'s spatial index what `w` holds: each vertex, each
 * edge of `touched` ({@link touchedHalfEdges}), each face written or on
 * one of them; take out what is gone.
 * @internal
 */
export function refileWrites(mesh: HalfEdgeMesh, w: SettleWrites, touched: ReadonlySet<HalfEdge>): void {
    const index = mesh.spatialIndex;
    for (const id of w.gone) index.remove(id);
    for (const v of w.vertices) index.update({ id: v.id, position: v.position, type: 'vertex' });
    const faces = new Set<Face>(w.faces);
    for (const x of touched) {
        if (x.face) faces.add(x.face);
        const s = x.twin ? x.twin.vertex : x.vertex;
        index.update({ id: x.id, position: s.position, type: 'edge', start: s.position, end: x.vertex.position } as Parameters<typeof index.update>[0]);
    }
    for (const f of faces) {
        if (mesh.faces.get(f.id) !== f || !f.outerLoop) continue;
        f.isSimpleCache = null;
        mesh.reindexFace(f);
    }
}
