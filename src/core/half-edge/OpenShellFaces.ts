/**
 * The faces of a mesh's open shells, without a walk of every shell.
 *
 * The commit imprint (`CommitImprint.ts`) tests a face a push or a cut
 * left on a closed shell only against faces of open shells (sheets), and
 * found those by asking every face of the model whether its shell closes
 * (`shellClosure`): a walk of the whole model on every commit, though a
 * model of closed solids has no open shell at all.
 *
 * An open shell is one with a boundary: a loop half-edge with no face
 * across it. {@link boundaryFaces} keeps the faces that have one, from the
 * change journal (as `DeleteBookkeeping.trimDependentFaces` keeps its
 * faces), and {@link openShellFaces} floods from them across shared
 * edges, the way `shellClosure` floods a shell. The cost is the journal's
 * writes plus the open shells' size. Without a journal, or when it cannot
 * say, every face is looked at, as before. Under vitest every answer is
 * checked against the walk of every shell.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { JournalMap, JournaledFace, JournaledHalfEdge, type JournalReader } from './KernelJournal';
import { loopEdges } from './FaceOutlineMeasure';
import { CHECK_LOCAL_READS, sortInMeshOrder } from './LocalReach';

/** Whether a loop half-edge of `f` has no face across it. */
function hasBoundary(mesh: HalfEdgeMesh, f: Face): boolean {
    for (const h of loopEdges(mesh, f)) if (!(h.twin?.face)) return true;
    return false;
}

const kept = new WeakMap<HalfEdgeMesh, { readonly reader: JournalReader; readonly faces: Set<Face> }>();

/**
 * Every face of `mesh` with a loop half-edge that has no face across it,
 * in no particular order. Valid until the next write.
 * @internal
 */
export function boundaryFaces(mesh: HalfEdgeMesh): ReadonlySet<Face> {
    const all = mesh.faces;
    if (!(all instanceof JournalMap) || !(mesh.halfEdges instanceof JournalMap)) {
        return new Set([...all.values()].filter((f) => hasBoundary(mesh, f)));
    }
    let c = kept.get(mesh);
    if (!c) kept.set(mesh, (c = { reader: mesh.journal.listen(), faces: new Set() }));
    const read = c.reader.read();
    if (read.untracked) {
        c.faces.clear();
        for (const f of all.values()) if (hasBoundary(mesh, f)) c.faces.add(f);
        return c.faces;
    }
    if (read.entities.length === 0) return c.faces;
    // The faces a write can have changed: a written face; the faces on
    // either side of a written half-edge (a face whose loop holds it, or
    // its twin, whose face it reads) and of its neighbors on its loop
    // (a `.next` or `.prev` written there); and every face kept now (a
    // face that lost its boundary).
    const recheck = new Set<Face>(c.faces);
    const take = (h: HalfEdge | null | undefined): void => {
        if (!h) return;
        if (h.face) recheck.add(h.face);
        if (h.twin?.face) recheck.add(h.twin.face);
    };
    for (const e of read.entities) {
        if (e instanceof JournaledFace) recheck.add(e);
        else if (e instanceof JournaledHalfEdge) {
            take(e);
            take(e.next);
            take(e.prev);
        }
    }
    for (const f of recheck) {
        if (all.get(f.id) === f && hasBoundary(mesh, f)) c.faces.add(f);
        else c.faces.delete(f);
    }
    return c.faces;
}

/** Every face whose shell (faces joined across shared edges) holds one of `starts`. */
function flood(mesh: HalfEdgeMesh, starts: Iterable<Face>): Set<Face> {
    const out = new Set<Face>();
    const stack: Face[] = [];
    for (const f of starts) if (!out.has(f)) { out.add(f); stack.push(f); }
    while (stack.length > 0) {
        const f = stack.pop()!;
        for (const h of loopEdges(mesh, f)) {
            const other = h.twin?.face;
            if (other && !out.has(other)) { out.add(other); stack.push(other); }
        }
    }
    return out;
}

/**
 * The faces of `mesh` whose shell is open, in the mesh's order: the faces
 * `shellClosure` answers `false` for.
 * @internal
 */
export function openShellFaces(mesh: HalfEdgeMesh, closed: (f: Face) => boolean): Face[] {
    const open = sortInMeshOrder(mesh.faces, flood(mesh, boundaryFaces(mesh)));
    if (CHECK_LOCAL_READS) {
        const want = [...mesh.faces.values()].filter((f) => !closed(f));
        if (want.length !== open.length || want.some((f, i) => open[i] !== f)) {
            throw new Error(`OpenShellFaces: ${open.length} faces on open shells read off the boundary, ${want.length} by walking every shell`);
        }
    }
    return open;
}
