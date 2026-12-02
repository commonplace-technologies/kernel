/**
 * ADR-110 ruling 4 — an operand of the exact Boolean whose closed shells
 * touch along an edge holds that edge once per shell, each shell's own
 * twin pair between the same two vertices (`MeshBoolean`'s ring-free
 * copy). Where the imprint cuts such an edge, it splits each use on its
 * own and leaves one vertex per use at the one point: the shells then
 * share the edge's ends but not the point between, and rule 14 reads a
 * fraction of a genus (DeepCAD 0048-00482104: a box cut through the edge
 * two plates share). A split of a stored ring splits every use at one
 * vertex (`splitEdge` → `splitOtherUses`); {@link weldSharedEdgeSplits}
 * does the same here after the fact, so each piece of the edge is again
 * one twin pair per shell between the same two vertices.
 *
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { inBox } from './TangentContact';
import { paddedCurveBox } from './FaceBounds';
import { onImprintEdgeInterior } from './Imprint';
import { tubeOf } from './ImprintTubes';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

/**
 * The edges of `mesh` held by more than one twin pair between the same
 * two vertices, each as one half-edge id per use. Empty for a mesh whose
 * every edge has one use (all but the shells that touch along an edge).
 *
 * @internal
 */
export function sharedEdgeUses(mesh: HalfEdgeMesh): string[][] {
    const byEnds = new Map<string, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        const t = h.twin;
        if (!t || h.id > t.id) continue; // one half per twin pair
        const [u, w] = [t.vertex.id, h.vertex.id];
        if (u === w) continue; // a whole circle
        const key = u < w ? `${u}|${w}` : `${w}|${u}`;
        const list = byEnds.get(key);
        if (list) list.push(h); else byEnds.set(key, [h]);
    }
    return [...byEnds.values()].filter((g) => g.length > 1).map((g) => g.map((h) => h.id));
}

/**
 * Weld the vertices the imprint made on the uses of a shared edge at one
 * point (within `tol` and the edge's tube) into one. `before` is the
 * operand as it was before the imprint (its half-edge ids `uses` names,
 * from {@link sharedEdgeUses}), to read where each edge ran; a vertex of
 * `mesh` whose id `before` holds was not made by the imprint and is never
 * welded. Each shell keeps its own fan at the welded vertex. Returns how
 * many vertices were welded away.
 *
 * @internal
 */
export function weldSharedEdgeSplits(mesh: HalfEdgeMesh, before: HalfEdgeMesh, uses: readonly string[][], tol: number): number {
    if (uses.length === 0) return 0;
    const made = [...mesh.vertices.values()].filter((v) => !before.vertices.has(v.id) && v.halfEdge);
    if (made.length < 2) return 0;
    const into = new Map<Vertex, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        const list = into.get(h.vertex);
        if (list) list.push(h); else into.set(h.vertex, [h]);
    }
    let welded = 0;
    for (const ids of uses) {
        const e = before.halfEdges.get(ids[0]);
        if (!e) continue;
        const near = tol + Math.max(...ids.map((id) => { const h = before.halfEdges.get(id); return h ? tubeOf(h) : 0; }));
        const box = paddedCurveBox(e, near);
        const on = made.filter((v) => mesh.vertices.get(v.id) === v && inBox(box, v.position) && onImprintEdgeInterior(before, e, v.position, near));
        for (let i = 0; i < on.length; i++) {
            const keep = on[i];
            if (mesh.vertices.get(keep.id) !== keep) continue;
            for (let j = i + 1; j < on.length; j++) {
                const gone = on[j];
                if (mesh.vertices.get(gone.id) !== gone || keep.position.distanceTo(gone.position) > near) continue;
                for (const h of into.get(gone) ?? []) {
                    h.vertex = keep;
                    if (h.face) invalidateFaceSimpleCache(mesh, h.face);
                    if (h.twin?.face) invalidateFaceSimpleCache(mesh, h.twin.face);
                }
                into.set(keep, [...(into.get(keep) ?? []), ...(into.get(gone) ?? [])]);
                into.delete(gone);
                gone.halfEdge = null;
                mesh.spatialIndex.remove(gone.id);
                mesh.vertices.delete(gone.id);
                welded++;
            }
        }
    }
    return welded;
}
