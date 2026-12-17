/**
 * ADR-128 D2 / D4 — new entities take the active tags.
 *
 * A gesture's new faces, edges and plotted points take the tags the user
 * has marked active. An entity that came from another one is not new: the
 * parts of a split face or edge keep the original's tags (D2), and a copy
 * keeps its source's, untagged or not. The kernel marks those at the
 * point it makes them ({@link markCarried}); everything else a gesture
 * adds is new.
 *
 * The mark is the entity's id, not the object: a command commits by
 * restoring its after-state, which rebuilds the objects, and the ids are
 * what survive that. The command manager reads the marks once a command
 * has run and clears them ({@link takeCarried}), so they never outlive
 * the gesture that made them. They are never saved: the tags they guard
 * are.
 *
 * @module
 */
import type { TagSet } from '../tags/TagSet';
import { editTagSet } from '../tags/TagSet';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { pieceCutFrom } from './FaceLineage';

let carried = new Set<string>();

/**
 * Record that `entity` was made from another one (a split part, a copy),
 * so it keeps that one's tags and does not take the active tags.
 * @internal
 */
export function markCarried(entity: { readonly id: string }): void {
    carried.add(entity.id);
}

/**
 * Record that `piece` was cut from the face `from`: it keeps that face's
 * tags ({@link markCarried}) and its color, and a reader of the edit's
 * lineage learns where it came from (`FaceLineage.ts`).
 * @internal
 */
export function markSplitFrom(piece: { readonly id: string; color?: string }, from: { readonly id: string; readonly color?: string }): void {
    markCarried(piece);
    pieceCutFrom(piece, from);
}

/**
 * The ids marked since the last call, which clears them.
 * @internal
 */
export function takeCarried(): ReadonlySet<string> {
    const out = carried;
    if (out.size > 0) carried = new Set();
    return out;
}

/**
 * The ids a gesture added to a mesh, by collection.
 * @internal
 */
export interface AddedEntityIds {
    readonly faces: Iterable<string>;
    readonly halfEdges: Iterable<string>;
    readonly vertices: Iterable<string>;
}

/**
 * The ids `mesh` holds now, to compare against after a gesture.
 * @internal
 */
export function meshEntityIds(mesh: HalfEdgeMesh): { faces: Set<string>; halfEdges: Set<string>; vertices: Set<string> } {
    return {
        faces: new Set(mesh.faces.keys()),
        halfEdges: new Set(mesh.halfEdges.keys()),
        vertices: new Set(mesh.vertices.keys()),
    };
}

/**
 * The ids in `mesh` that `before` did not hold.
 * @internal
 */
export function addedSince(mesh: HalfEdgeMesh, before: ReturnType<typeof meshEntityIds>): AddedEntityIds {
    const fresh = (keys: Iterable<string>, had: Set<string>) => [...keys].filter((k) => !had.has(k));
    return {
        faces: fresh(mesh.faces.keys(), before.faces),
        halfEdges: fresh(mesh.halfEdges.keys(), before.halfEdges),
        vertices: fresh(mesh.vertices.keys(), before.vertices),
    };
}

/**
 * Give each new face, edge (both halves) and plotted point among `added`
 * the tags in `active`, keeping any it already has. Carried entities are
 * left as they are; so are vertices that are not plotted points (a
 * corner shows with its edges, D2). Returns how many entities changed.
 * @internal
 */
export function applyCreationTags(mesh: HalfEdgeMesh, added: AddedEntityIds, active: TagSet, carried: ReadonlySet<string>): number {
    let changed = 0;
    for (const id of added.faces) {
        const f = mesh.faces.get(id);
        if (!f || carried.has(id)) continue;
        const next = editTagSet(f.tags, active);
        if (next !== f.tags) { f.tags = next; changed++; }
    }
    for (const id of added.halfEdges) {
        const h = mesh.halfEdges.get(id);
        if (!h || carried.has(id)) continue;
        const next = editTagSet(h.tags, active);
        if (next !== h.tags) { h.tags = next; changed++; }
    }
    for (const id of added.vertices) {
        const v = mesh.vertices.get(id);
        if (!v || v.isPoint !== true || carried.has(id)) continue;
        const next = editTagSet(v.tags, active);
        if (next !== v.tags) { v.tags = next; changed++; }
    }
    return changed;
}
