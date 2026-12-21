/**
 * The tubes each operand's seam vertices borrow from their partners on
 * the other, for the imprint's validation (`SolidImprint` step 5). Split
 * from SolidImprint.ts (file-size cap).
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { vertexTubes } from './ParametricTrim';
import { meshHasTolerance, vertexTolerance } from './ToleranceOps';

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/**
 * The tubes each operand's seam vertices borrow from their partners on the
 * other (ADR-041(b), amended 2026-11-13). A cut through an imported
 * tolerant edge ends at a vertex on that edge, where curves solved on the
 * edge's two faces meet only within its tube; the other solid's vertex
 * there is the same vertex once the result is sewn, so it is judged by
 * the same band. No tube grows: each is the edge's own.
 * @internal
 */
export function lendSeamTubes(
    a: HalfEdgeMesh, b: HalfEdgeMesh, partners: readonly { a: HalfEdge; b: HalfEdge; ends?: 'straight' | 'crossed' }[],
): { a: Map<Vertex, number>; b: Map<Vertex, number> } {
    const tubesA = vertexTubes(a), tubesB = vertexTubes(b);
    const lentA = new Map<Vertex, number>(), lentB = new Map<Vertex, number>();
    if (tubesA.size === 0 && tubesB.size === 0 && !meshHasTolerance(a) && !meshHasTolerance(b)) return { a: lentA, b: lentB };
    // A vertex's tolerance (ADR-126 D8; its own, as `SplitVertexOffPatch`
    // gives a cut vertex standing off its patch as the edge it split does,
    // else its widest edge's: an imported part's vertex a fillet's rim
    // ends on) is lent as the tube whose two widths it is.
    const tubeOfA = (v: Vertex) => Math.max(tubesA.get(v) ?? 0, 0.5 * vertexTolerance(v)) || undefined;
    const tubeOfB = (v: Vertex) => Math.max(tubesB.get(v) ?? 0, 0.5 * vertexTolerance(v)) || undefined;
    const lend = (to: Map<Vertex, number>, v: Vertex, t: number | undefined) => {
        if (t !== undefined && t > (to.get(v) ?? 0)) to.set(v, t);
    };
    for (const p of partners) {
        const endsA = [originOf(p.a), p.a.vertex], endsB = [originOf(p.b), p.b.vertex];
        for (const [k, vb] of endsB.entries()) {
            // ADR-309 D4: the end the pairing matched (`seamEndsAt`), read, not asked again; the nearer where none was decided.
            const va = p.ends ? endsA[p.ends === 'straight' ? k : 1 - k]
                : endsA[0].position.distanceToSquared(vb.position) <= endsA[1].position.distanceToSquared(vb.position) ? endsA[0] : endsA[1];
            lend(lentB, vb, tubeOfA(va));
            lend(lentA, va, tubeOfB(vb));
        }
    }
    return { a: lentA, b: lentB };
}
