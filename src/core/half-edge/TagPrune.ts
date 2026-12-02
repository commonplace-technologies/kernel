/**
 * ADR-128 D1 — drop tag ids the document no longer holds from a mesh's
 * entities. Deleting a tag leaves its id on the entities that carried it
 * (inert: an id the table lacks never hides or locks, `TagTable.ts`), so
 * undoing the delete needs no mesh writes. Load calls this once, before
 * any journal is armed, so it records nothing.
 *
 * @module
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { pruneTagSet as pruned, type TagTable } from '../tags/TagTable';

/**
 * Prune every face, edge and vertex of `mesh` to the tags in `table`.
 * Returns how many entities changed.
 * @internal
 */
export function pruneDanglingTags(mesh: HalfEdgeMesh, table: TagTable): number {
    let changed = 0;
    for (const f of mesh.faces.values()) {
        if (!f.tags) continue;
        const next = pruned(f.tags, table);
        if (next !== f.tags) { f.tags = next; changed++; }
    }
    for (const h of mesh.halfEdges.values()) {
        if (!h.tags) continue;
        const next = pruned(h.tags, table);
        if (next !== h.tags) { h.tags = next; changed++; }
    }
    for (const v of mesh.vertices.values()) {
        if (!v.tags) continue;
        const next = pruned(v.tags, table);
        if (next !== v.tags) { v.tags = next; changed++; }
    }
    return changed;
}
