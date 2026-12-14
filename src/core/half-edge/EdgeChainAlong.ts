/**
 * The straight edges already lying along a segment, end to end, from one
 * of its ends to the other.
 *
 * A line drawn where the mesh already has it (from a box's corner to the
 * corner above it, along a vertical edge split partway up) is those
 * edges. The draw router reads them before it splits a segment at a
 * vertex lying on it (`vertexOnSegment` in `ArrangementFaceSync.ts`):
 * where shells touch (ADR-108 K9 row 4), the vertex on the segment can be
 * another shell's corner, and drawing on through it joined the two shells
 * with new wires beside the edges that were already there, so faces of
 * the two that coincide became faces of one shell (validator rule 36,
 * https://github.com/commonplace-technologies/kernel/issues/176).
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';
import { activeWeldTolerance } from './Cutter';

/**
 * The chain of straight half-edges from `v1` to `v2` lying on the segment
 * between them, each leaving where the last one ended, read by walking
 * each vertex's ring (stepping to the nearest vertex further along the
 * segment); `null` when the walk does not reach `v2` itself (a vertex of
 * another shell at its position does not count).
 * @internal
 */
export function edgeChainAlongSegment(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] | null {
    const p = v1.position;
    const d = v2.position.clone().sub(p);
    const len = d.length();
    const tol = activeWeldTolerance();
    if (len <= 2 * tol) return null;
    d.divideScalar(len);
    const bound = mesh.loopWalkBound();
    const chain: HalfEdge[] = [];
    let at = v1;
    let t = 0;
    while (at !== v2) {
        if (!at.halfEdge || chain.length > bound) return null;
        let step: HalfEdge | null = null;
        let stepT = Infinity;
        for (const h of collectVertexRing(at, bound, 'edgeChainAlongSegment')) {
            if (h.curve && h.curve.type !== 'line') continue;
            const r = h.vertex.position.clone().sub(p);
            const s = r.dot(d);
            if (s <= t + tol || s > len + tol || s >= stepT) continue;
            if (r.addScaledVector(d, -s).length() > tol) continue;
            step = h;
            stepT = s;
        }
        if (!step) return null;
        chain.push(step);
        at = step.vertex;
        t = stepT;
    }
    return chain;
}
