/**
 * Every wire of a mesh (an edge with no face on either side), kept up to
 * date from the change journal as `HalfEdgeMesh.borderHalfEdges` is: a
 * write to a half-edge or to its twin is all that changes either side,
 * so each written half-edge and its twin are read again. A commit's
 * imprint asks for the wires near what it changed (`CommitImprint
 * findPairs`), which a walk of every half-edge answered.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { JournaledHalfEdge, JournalMap, type JournalReader } from './KernelJournal';
import { inMeshOrder } from './LocalReach';

const sets = new WeakMap<HalfEdgeMesh, { readonly reader: JournalReader; readonly edges: Set<HalfEdge> }>();

const isWire = (h: HalfEdge): boolean => h.twin !== null && !h.face && !h.twin.face;

/**
 * One half of each wire of `mesh` (the first in the mesh's order), in the
 * mesh's order: what a walk of every half-edge, taking the first half of
 * each pair it meets, finds. `null` when the mesh is not journaled or an
 * entity carries no entry stamp (the caller walks).
 * @internal
 */
export function meshWires(mesh: HalfEdgeMesh): HalfEdge[] | null {
    const all = mesh.halfEdges;
    if (!(all instanceof JournalMap)) return null;
    let c = sets.get(mesh);
    if (!c) sets.set(mesh, c = { reader: mesh.journal.listen(), edges: new Set() });
    const read = c.reader.read();
    if (read.untracked) {
        c.edges.clear();
        for (const h of all.values()) if (isWire(h)) c.edges.add(h);
    } else {
        const reread = (h: HalfEdge): void => {
            if (all.get(h.id) === h && isWire(h)) c!.edges.add(h);
            else c!.edges.delete(h);
        };
        for (const e of read.entities) {
            if (!(e instanceof JournaledHalfEdge)) continue;
            reread(e);
            if (e.twin) reread(e.twin);
        }
    }
    const ordered = inMeshOrder(c.edges);
    if (!ordered) return null;
    const out: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const h of ordered) {
        if (seen.has(h)) continue;
        seen.add(h.twin!);
        out.push(h);
    }
    return out;
}
