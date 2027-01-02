/**
 * CarriedWireEnds: after a Boolean's open geometry is carried onto its
 * result ({@link ./RadialEdgeOps.ts carryAttachedSheets}), a wire that ran
 * from a corner of a shell is joined to that corner again.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { collectVertexRing } from './VertexRing';
import { resortFan } from './VertexFanSort';
import { retargetEnd } from './LinkSplice';
import { joinScale } from './TouchBand';

/**
 * The wires of the carried parts that ran from a vertex of a shell, joined
 * to it again. A vertex a wire shares with a shell (a slit the imprint of
 * a sheet through the solid drew into one of its faces, from a corner) is
 * in both parts of the split, so the union draws the wire's copy of it
 * afresh (`renamed`: the shell's id → the copy's). Left so, the wire ended
 * at a point of its own on the shell's corner, and the commit's imprint
 * drew the slit again beside it: two lines where there was one, the old
 * one hanging from nothing (fuzz-hunt bucket 2f572970a6, run 81). Where
 * the result still has the shell's vertex at the copy's place, every
 * wire leaving the copy goes back to it, sorted into the fan its face is
 * in. A copy that bounds a face (a sheet's corner) is left to the joins.
 * Returns `mesh`.
 * @internal
 */
export function rejoinWireEnds(mesh: HalfEdgeMesh, renamed: ReadonlyMap<string, string>): HalfEdgeMesh {
    const bound = mesh.loopWalkBound();
    for (const [id, copyId] of renamed) {
        const shell = mesh.vertices.get(id), copy = mesh.vertices.get(copyId);
        if (!shell || !copy || !shell.halfEdge || !copy.halfEdge) continue;
        const a = shell.position, b = copy.position;
        if (a.distanceTo(b) > TOLERANCES.booleanTessellationChord * joinScale(0, a, b)) continue; // the same anywhere in space (ADR-309)
        const wires: HalfEdge[] = [];
        for (const h of mesh.halfEdges.values()) if (h.twin?.vertex === copy) wires.push(h);
        if (wires.length === 0 || wires.some((h) => h.face || h.twin!.face)) continue;
        const fan = collectVertexRing(shell, bound, 'rejoinWireEnds');
        for (const h of wires) retargetEnd(h.twin!, shell);
        mesh.spatialIndex.remove(copy.id);
        mesh.vertices.delete(copy.id);
        resortFan(mesh, shell, [...fan, ...wires]);
    }
    return mesh;
}
