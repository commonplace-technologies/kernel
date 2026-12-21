/**
 * Plan 080 P3: the coplanar merge's edit, through the planar arrangement.
 *
 * The merge decides which two faces are one (its gates: the plane test,
 * a fold, a sliver, an intentional subdivision); the edit that makes them
 * one is the removal of the edge between them from their plane's
 * arrangement, as an erase of that edge does (`tryArrangementErase`).
 * The faces then derive from the arrangement like every other flat edit.
 * The joined face keeps the id of the larger of the two
 * (`SplitSourceFace.joinedFace`). When the arrangement does not take the
 * plane, or its result is not the merge's (the two faces become one of
 * them), the mesh is put back and the edge is killed as before
 * (`HalfEdgeMesh.killEdge`), keeping `h.face`.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { tryOnMesh } from '../half-edge/LiveSpeculation';
import { tryArrangementErase } from './ArrangementErase';
import { tallyEngine } from './EngineTally';

/**
 * The merge's edit for `mesh` (`MergeCoplanarOptions.killEdge`): the edge
 * of `h` removed from its plane's arrangement; else `mesh.killEdge(h)`.
 * Returns the face the two became, or `null` when nothing changed.
 * @internal
 */
export function arrangementMergeKill(mesh: HalfEdgeMesh): (h: HalfEdge) => Face | null {
    return (h) => {
        const a = h.face, b = h.twin?.face;
        if (a && b && a !== b) {
            const survivor = tryOnMesh(mesh, [], (m) => {
                const r = tryArrangementErase(m, new Set([h.id]));
                if (!r || r.facesMerged !== 1 || r.facesDeleted !== 0) return null;
                const kept = [a, b].filter((f) => m.faces.get(f.id) === f);
                return kept.length === 1 ? kept[0] : null;
            });
            if (survivor) {
                tallyEngine('merge:arrangement');
                return survivor;
            }
        }
        tallyEngine('merge:kill');
        return a && mesh.killEdge(h) ? a : null;
    };
}
