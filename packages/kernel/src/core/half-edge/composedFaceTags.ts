/**
 * ADR-128 D2 — a composed face keeps its source faces' tags. The live
 * composition (a void cut drawn, not baked; the polyhedral composer) and its
 * curved re-fit rebuild the host's display mesh under new face ids; the
 * lineage they record (`ComposedFaceSources`) names the operand face each
 * came from, and this copies those faces' tags across, so a hidden or
 * locked tag, and Tag Color, reach the faces a void cut too. A face cut by
 * a void takes the void face's tags (the Kurmann rule the composer already
 * follows for color).
 * @module
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { internTagSet } from '../tags/TagSet';

/** Numeric input face id → the operand and its face id (`ComposedFaceSources.inputFaces`). */
type InputFaces = ReadonlyMap<number, { sign: '+1' | '-1'; index: number; faceId: string }>;

/**
 * Give each face of `mesh` that `lineage` names the union of its source
 * faces' tags. `faceIds` limits it to those faces; a face whose sources
 * carry none is left as it is.
 * @internal
 */
export function carryComposedFaceTags(
    mesh: HalfEdgeMesh,
    lineage: ReadonlyMap<string, ReadonlySet<number>>,
    inputFaces: InputFaces,
    positives: readonly (HalfEdgeMesh | null | undefined)[],
    negatives: readonly (HalfEdgeMesh | null | undefined)[],
    faceIds?: Iterable<string>,
): void {
    if (!positives.some(hasTags) && !negatives.some(hasTags)) return;
    const ids = faceIds ?? lineage.keys();
    for (const id of ids) {
        const face = mesh.faces.get(id);
        const sources = lineage.get(id);
        if (!face || !sources) continue;
        const tags: string[] = [];
        for (const n of sources) {
            const ref = inputFaces.get(n);
            if (!ref) continue;
            const own = (ref.sign === '+1' ? positives : negatives)[ref.index]?.faces.get(ref.faceId)?.tags;
            if (own) tags.push(...own);
        }
        const set = internTagSet(tags);
        if (set) face.tags = set;
    }
}

function hasTags(mesh: HalfEdgeMesh | null | undefined): boolean {
    if (!mesh) return false;
    for (const f of mesh.faces.values()) if (f.tags) return true;
    return false;
}
