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
 *  - points along every edge lie on one operand or the other: an
 *    intersection curve moved off the surfaces it joins is off both. (Not
 *    "on the operand each face beside it lies on": a face of the answer
 *    can join coplanar faces of both operands, and a point read inside it
 *    finds only one.)
 *
 * A failure names its stage and reason for the refusal's report.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { interiorSamplePoint, shellBoundaryTest } from '../half-edge/ExactSolidClassify';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { activeWeldTolerance } from '../half-edge/Cutter';
import type { BooleanOp } from './Recombine';
import { volumeOutOfBounds } from './VolumeBounds';

/**
 * Points read along each edge, its ends included; the ends are not
 * checked (a corner lies on the rim of every face it meets, where reading
 * which surface it is on is least sure, and the points beside it on each
 * edge say the same).
 */
const EDGE_SAMPLES = 5;

/**
 * The first measure a fallback answer failed: `fidelity:<reason>`, and
 * where it applies, the face or edge and the point read.
 * @internal
 */
export interface FidelityMiss {
    readonly code: string;
    readonly id?: string;
    readonly at?: readonly number[];
}

/**
 * Why `result` is not the `op` of `a` and `b`, or `null` when it holds to
 * every measure.
 * @internal
 */
export function fallbackFidelity(
    op: BooleanOp, a: HalfEdgeMesh, b: HalfEdgeMesh, result: HalfEdgeMesh,
): FidelityMiss | null {
    const volume = volumeOutOfBounds(op, computeSignedVolume(a), computeSignedVolume(b), computeSignedVolume(result));
    if (volume) return { code: 'fidelity:volume' };
    const weld = activeWeldTolerance();
    const testA = shellBoundaryTest(a), testB = shellBoundaryTest(b);
    if (typeof testA === 'string' || typeof testB === 'string') return { code: 'fidelity:operand-unreadable' };
    const onA = (p: Vector3): boolean => testA.on(p, weld), onB = (p: Vector3): boolean => testB.on(p, weld);
    for (const face of result.faces.values()) {
        const s = interiorSamplePoint(face, { faces: result.faces });
        if (s.kind === 'refused') {
            // A flat face too thin to sample inside (a sliver of the soup) lies
            // in the plane of its edges, which the edge check reads.
            if (face.surface.kind === 'planar') continue;
            return { code: 'fidelity:face-unreadable', id: face.id };
        }
        if (!onA(s.point) && !onB(s.point)) return { code: 'fidelity:off-surface', id: face.id, at: s.point.toArray() };
    }
    const seen = new Set<HalfEdge>();
    for (const h of result.halfEdges.values()) {
        if (!h.twin || seen.has(h.twin)) continue;
        seen.add(h);
        for (const p of sampleHalfEdgeUniform(h, EDGE_SAMPLES, result).slice(1, -1)) {
            if (!onA(p) && !onB(p)) return { code: 'fidelity:edge-off-surface', id: h.id, at: p.toArray() };
        }
    }
    return null;
}
