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
import { Box3, type Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { contractEdge } from '../half-edge/SeamStubContract';

/**
 * Which end of a short edge stays: the one the solid had first (the lower
 * id), or the one first (or last) in x, then y, then z. Ids differ between
 * copies of one solid, so a caller that must not hang on them asks the
 * others too.
 * @internal
 */
export type SubWeldKeep = 'older' | 'first' | 'last';

/**
 * A copy of `mesh` with each edge no longer than `weld` whose box meets
 * `near` contracted to one end (`keep`). `null` when none is, or the copy
 * is left open.
 * @internal
 */
export function contractSubWeldEdges(mesh: HalfEdgeMesh, near: Box3, weld: number, keep: SubWeldKeep = 'older'): HalfEdgeMesh | null {
    const short = [...mesh.halfEdges.values()].filter((h) => {
        const from = h.twin?.vertex;
        // A straight edge only: a curve's ends can lie within the weld while it bulges far past it.
        // One half of each edge: the one that runs to the end first in x, then y, then z.
        if (!from || !h.face || !h.twin!.face || before(from.position, h.vertex.position) || h.curve.type !== 'line') return false;
        if (from.position.distanceTo(h.vertex.position) > weld) return false;
        const box = new Box3().setFromPoints([from.position, h.vertex.position]).expandByScalar(weld);
        return box.intersectsBox(near);
    });
    if (short.length === 0) return null;
    // In the order of their places: an earlier contraction can move a later edge's end.
    short.sort((x, y) => (before(x.vertex.position, y.vertex.position) ? -1 : before(y.vertex.position, x.vertex.position) ? 1 : 0));
    const copy = mesh.clone();
    let n = 0;
    for (const { id } of short) {
        const h = copy.halfEdges.get(id);
        if (!h?.twin || !h.face || !h.twin.face || h.twin.vertex === h.vertex) continue;
        // An earlier contraction may have moved an end.
        if (h.twin.vertex.position.distanceTo(h.vertex.position) > weld) continue;
        const g = keep === 'older' ? (h.twin.vertex.id < h.vertex.id ? h : h.twin)
            : before(h.twin.vertex.position, h.vertex.position) === (keep === 'first') ? h : h.twin;
        if (contractEdge(copy, g, g.twin!.vertex, g.vertex, 2 * weld)) n++;
    }
    // A copy left open is no operand.
    if (n === 0 || [...copy.halfEdges.values()].some((h) => !h.face || !h.twin?.face)) return null;
    return copy;
}

/** `p` comes before `q` in x, then y, then z. */
function before(p: Vector3, q: Vector3): boolean {
    return p.x !== q.x ? p.x < q.x : p.y !== q.y ? p.y < q.y : p.z < q.z;
}
