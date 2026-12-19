/**
 * Whether a facet-free BSP answer is the right answer (kernel issue
 * "Boolean fallback answers: check fidelity"): a re-fit that leaves no
 * face faceted can still put a wall on the wrong cylinder, move an
 * intersection curve, or lose a narrow piece. Before `ExactRefusalAnswer`
 * keeps such an answer it is held to measures read off the exact
 * operands, not off the BSP engine's own triangles:
 *
 *  - its volume lies within the bounds the operands' volumes set
 *    (`volumeOutOfBounds`, its stated slack);
 *  - a point inside every face lies on a face of one operand or the
 *    other, within the weld (`shellBoundaryTest`): a face re-fitted to the
 *    wrong surface, or a piece of nothing, is off both;
 *  - points along every edge lie on an operand each face beside it lies
 *    on: an edge between a face of one operand and a face of the other
 *    lies on both (an intersection curve where the surfaces cross).
 *
 * A failure names its stage and reason for the refusal's report.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { interiorSamplePoint, shellBoundaryTest } from '../half-edge/ExactSolidClassify';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { activeWeldTolerance } from '../half-edge/Cutter';
import type { BooleanOp } from './Recombine';
import { volumeOutOfBounds } from './VolumeBounds';

/** Points read along each edge, its ends included. */
const EDGE_SAMPLES = 5;

/**
 * Why `result` is not the `op` of `a` and `b` (`fidelity:<reason>` and a
 * sentence for the log), or `null` when it holds to every measure.
 * @internal
 */
export function fallbackFidelity(
    op: BooleanOp, a: HalfEdgeMesh, b: HalfEdgeMesh, result: HalfEdgeMesh,
): { code: string; detail: string } | null {
    const volume = volumeOutOfBounds(op, computeSignedVolume(a), computeSignedVolume(b), computeSignedVolume(result));
    if (volume) return { code: 'fidelity:volume', detail: volume };
    const weld = activeWeldTolerance();
    const testA = shellBoundaryTest(a), testB = shellBoundaryTest(b);
    if (typeof testA === 'string' || typeof testB === 'string') return { code: 'fidelity:operand-unreadable', detail: typeof testA === 'string' ? testA : testB as string };
    const onA = (p: Vector3): boolean => testA.on(p, weld), onB = (p: Vector3): boolean => testB.on(p, weld);
    // Which operands each face lies on, read at a point well inside it.
    const lies = new Map<Face, { a: boolean; b: boolean }>();
    for (const face of result.faces.values()) {
        const s = interiorSamplePoint(face, { faces: result.faces });
        if (s.kind === 'refused') return { code: 'fidelity:face-unreadable', detail: `Face ${face.id}: ${s.message}` };
        const on = { a: onA(s.point), b: onB(s.point) };
        if (!on.a && !on.b) return { code: 'fidelity:off-surface', detail: `Face ${face.id} lies on neither operand at ${s.point.toArray().map((x) => x.toPrecision(6)).join(', ')}.` };
        lies.set(face, on);
    }
    const seen = new Set<HalfEdge>();
    for (const h of result.halfEdges.values()) {
        if (!h.twin || seen.has(h.twin)) continue;
        seen.add(h);
        const sides = [h.face, h.twin.face].map((f) => (f ? lies.get(f) : undefined)).filter((x) => !!x) as Array<{ a: boolean; b: boolean }>;
        for (const p of sampleHalfEdgeUniform(h, EDGE_SAMPLES, result)) {
            const at = { a: onA(p), b: onB(p) };
            if (!sides.every((s) => (s.a && at.a) || (s.b && at.b))) {
                return { code: 'fidelity:edge-off-surface', detail: `Edge ${h.id} leaves the surface of a face beside it at ${p.toArray().map((x) => x.toPrecision(6)).join(', ')}.` };
            }
        }
    }
    return null;
}
