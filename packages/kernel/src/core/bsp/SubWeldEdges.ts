/**
 * Edges shorter than the weld, contracted before the exact engine is asked
 * again. A solid can carry a step narrower than the weld a Boolean with
 * another runs at: a face turned to within 2e-6 of the plane of its
 * neighbor leaves walls 2e-6 high and a sliver triangle beside them, on a
 * part whose weld is 3e-6
 * (https://github.com/commonplace-technologies/kernel/issues/1145).
 * Where the other solid's
 * faces cross such a step, the imprint lands both its edges on one vertex
 * of the other solid, which then ends seams at two vertices of this one
 * (`sew:seams-cross`).
 *
 * The weld in force already resolves every edge the operands were built to
 * hold (`BooleanScale.finestOperandWeld` welds finer for one), so an edge
 * under it is below what either solid can tell apart. Each such edge whose
 * box meets the other operand is contracted to one end
 * (`SeamStubContract.contractEdge`), a face left with two sides is folded
 * away, and the ends of curves there follow. Only straight edges: a curve
 * whose ends are that close can still bulge far past them. Nothing moves by more than
 * the weld. Only after the exact engine has refused the operands as they
 * are.
 * @internal
 */
import { Box3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { contractEdge } from '../half-edge/SeamStubContract';

/**
 * A copy of `mesh` with each edge no longer than `weld` whose box meets
 * `near` contracted to one end; `null` when none is.
 * @internal
 */
export function contractSubWeldEdges(mesh: HalfEdgeMesh, near: Box3, weld: number): HalfEdgeMesh | null {
    const short = [...mesh.halfEdges.values()].filter((h) => {
        const from = h.twin?.vertex;
        // A straight edge only: a curve's ends can lie within the weld while it bulges far past it.
        if (!from || !h.face || !h.twin!.face || from.id > h.vertex.id || h.curve.type !== 'line') return false;
        if (from.position.distanceTo(h.vertex.position) > weld) return false;
        const box = new Box3().setFromPoints([from.position, h.vertex.position]).expandByScalar(weld);
        return box.intersectsBox(near);
    }).map((h) => h.id);
    if (short.length === 0) return null;
    const copy = mesh.clone();
    let n = 0;
    for (const id of short) {
        const h = copy.halfEdges.get(id);
        if (!h?.twin || h.twin.vertex === h.vertex) continue;
        if (contractEdge(copy, h, h.twin.vertex, h.vertex, 2 * weld)) n++;
    }
    return n > 0 ? copy : null;
}
