/**
 * The bookkeeping `HalfEdgeMesh.deleteEntities` does after the topology
 * changes, without a walk of the whole mesh per deleted entity:
 *
 * - {@link trimDependentFaces}: the faces that go with a deleted host
 *   (ADR-026 4c-3a / 4c-7), kept from the change journal, so a delete on a
 *   mesh with none costs nothing;
 * - {@link halfEdgesAtVertices}: every half-edge into or out of a set of
 *   vertices, in one pass however many vertices are deleted;
 * - {@link outgoingAnchors}: a surviving outgoing half-edge per vertex,
 *   for the vertices whose stored ring did not close (one pass, built on
 *   first use);
 * - {@link survivingLoopMember}: the next half-edge on a face loop that
 *   survives, so a loop root moves along its own loop.
 *
 * @internal
 * @module
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isSurfaceTrim } from './EdgeCurve';
import { JournalMap, JournaledFace, type JournalReader } from './KernelJournal';
import { CHECK_LOCAL_READS, halfEdgesAt } from './LocalReach';

/**
 * Whether `f` lies on another face and goes with it when that face is
 * deleted: a `host-patch` pane or decal (ADR-026 4c-3a), or an Offset
 * bump's wall ruled on two rims trimmed on the host (4c-7).
 * @internal
 */
export function trimHostOf(f: Face): string | null {
    const s = f.surface;
    if (s.kind === 'host-patch') return s.hostFaceId;
    if (s.kind === 'ruled' && isSurfaceTrim(s.railA.curve) && isSurfaceTrim(s.railB.curve)) return s.railA.curve.hostFaceId;
    return null;
}

const trimDependents = new WeakMap<HalfEdgeMesh, { readonly reader: JournalReader; readonly faces: Set<Face> }>();

/**
 * Every face of `mesh` for which {@link trimHostOf} names a host. With the
 * change journal on, kept up to date from the journal's writes (as
 * `HalfEdgeMesh.facesToReconcile` is); otherwise, and when the journal
 * cannot say, a walk of every face. In no particular order. Valid until
 * the next write.
 * @internal
 */
export function trimDependentFaces(mesh: HalfEdgeMesh): Iterable<Face> {
    const all = mesh.faces;
    if (!(all instanceof JournalMap)) return [...all.values()].filter((f) => trimHostOf(f) !== null);
    let c = trimDependents.get(mesh);
    if (!c) trimDependents.set(mesh, (c = { reader: mesh.journal.listen(), faces: new Set() }));
    const read = c.reader.read();
    if (read.untracked) {
        c.faces.clear();
        for (const f of all.values()) if (trimHostOf(f) !== null) c.faces.add(f);
        return c.faces;
    }
    for (const e of read.entities) {
        if (!(e instanceof JournaledFace)) continue;
        if (all.get(e.id) === e && trimHostOf(e) !== null) c.faces.add(e);
        else c.faces.delete(e);
    }
    return c.faces;
}

/**
 * The ids of every half-edge of `mesh` that ends at, or starts from, a
 * vertex in `vertexIds` (a half-edge starts where its twin ends). One
 * pass over the half-edges, in map order.
 * @internal
 */
export function halfEdgesAtVertices(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): string[] {
    if (vertexIds.size === 0) return [];
    // Read off the vertices' rings (`LocalReach.halfEdgesAt`) when they
    // can say, so a delete of a few vertices does not walk the model.
    const local = halfEdgesAtLocally(mesh, vertexIds);
    if (local && CHECK_LOCAL_READS) {
        const want = halfEdgesAtByScan(mesh, vertexIds);
        if (want.length !== local.length || want.some((id, i) => local[i] !== id)) {
            throw new Error('halfEdgesAtVertices: the half-edges read off the rings differ from a walk of every half-edge');
        }
    }
    return local ?? halfEdgesAtByScan(mesh, vertexIds);
}

function halfEdgesAtLocally(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): string[] | null {
    const vs: Vertex[] = [];
    for (const id of vertexIds) {
        const v = mesh.vertices.get(id);
        if (v) vs.push(v);
    }
    const at = halfEdgesAt(mesh, vs);
    if (!at) return null;
    const out: string[] = [];
    for (const he of at) {
        // A twinless half-edge is on no ring: walk the mesh for it.
        if (he.twin === null) return null;
        if (mesh.halfEdges.get(he.id) === he) out.push(he.id);
    }
    return out;
}

function halfEdgesAtByScan(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): string[] {
    const out: string[] = [];
    for (const [id, he] of mesh.halfEdges) {
        if (vertexIds.has(he.vertex.id) || (he.twin !== null && vertexIds.has(he.twin.vertex.id))) out.push(id);
    }
    return out;
}

/**
 * The outgoing half-edges of each of `vertices`, in `mesh`'s map order,
 * built on the first {@link OutgoingAnchors.anchor} call (never when no
 * vertex needs one).
 * @internal
 */
export interface OutgoingAnchors {
    /** The first outgoing half-edge of `v`, in map order, that `isDeleted` keeps; `null` when none. */
    anchor(v: Vertex, isDeleted: (h: HalfEdge) => boolean): HalfEdge | null;
}

/** @internal */
export function outgoingAnchors(mesh: HalfEdgeMesh, vertices: ReadonlySet<Vertex>): OutgoingAnchors {
    let index: Map<Vertex, HalfEdge[]> | null = null;
    return {
        anchor(v, isDeleted) {
            if (!index) {
                index = new Map();
                for (const he of mesh.halfEdges.values()) {
                    const origin = he.twin?.vertex;
                    if (!origin || !vertices.has(origin)) continue;
                    const list = index.get(origin);
                    if (list) list.push(he);
                    else index.set(origin, [he]);
                }
            }
            for (const he of index.get(v) ?? []) {
                if (!isDeleted(he) && mesh.halfEdges.get(he.id) === he && he.twin?.vertex === v) return he;
            }
            return null;
        },
    };
}

/**
 * The first half-edge after `h` on its face loop, following `.next`, that
 * still carries `face` and is not deleted: where a loop root moves when
 * `h` goes. A deleted half-edge keeps its `.next` during the deletion, so
 * the walk passes over a run of deleted ones. `null` when the whole loop
 * is deleted (or the chain breaks first).
 * @internal
 */
export function survivingLoopMember(
    h: HalfEdge,
    face: Face,
    isDeleted: (x: HalfEdge) => boolean,
    bound: number,
): HalfEdge | null {
    let x = h.next;
    for (let steps = 0; x && x !== h && steps <= bound; steps++) {
        if (x.face === face && !isDeleted(x)) return x;
        x = x.next;
    }
    return null;
}
