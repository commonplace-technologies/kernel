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
 *  - every face the re-fit put back on a curved surface is on the surface
 *    of the operand face it came from: its kind is one that face's kind
 *    re-fits as (a rail pair's as a rail pair's, a grid's as a grid's),
 *    and its surface, read at a 3 × 3 grid over its own domain, lies on
 *    that face's surface within the weld (`projectToSurface`): a wall put
 *    back on a cylinder of the wrong radius or axis is off it, even where
 *    it lies on some other face of either operand.
 *
 * A failure names its stage and reason for the refusal's report.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { FaceSurfaceKind } from '../half-edge/FaceSurface';
import type { Vector3 } from '../math/linear';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { projectToSurface } from '../math/SurfaceProjection';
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

/** Points read along each parameter of a re-fitted face's surface, its domain's ends included. */
const SURFACE_SAMPLES = 3;

/**
 * The kinds of surface carried the same way: a rail pair's (a ruled face
 * and the faces trimmed from or described on one), or a grid's. A face is
 * re-fitted as a kind of its source's family; a kind in neither is not
 * compared by kind, only by its surface.
 */
const FAMILY: Partial<Record<FaceSurfaceKind, 'rails' | 'grid'>> = {
    'ruled': 'rails',
    'ruled-chain': 'rails',
    'developable-bezier': 'rails',
    'tangent-developable': 'rails',
    'trimmed-rail': 'rails',
    'rational-bezier-bicubic-patch': 'grid',
    'nurbs-surface-bicubic': 'grid',
    'trimmed-patch': 'grid',
};

/**
 * A face the re-fit put back on a curved surface, as the refit report
 * lists it: `source` is `<operand>|<face id>`, the operand `A` or `B` of
 * the BSP engine's run.
 * @internal
 */
export interface RefittedFace {
    readonly faceId: string;
    readonly source: string;
}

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
    refitted: readonly RefittedFace[] = [], sources: { readonly A: HalfEdgeMesh; readonly B: HalfEdgeMesh } = { A: a, B: b },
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
    for (const { faceId, source } of refitted) {
        const face = result.faces.get(faceId);
        // A face the re-fit made and a later step merged away is not in the answer.
        if (!face) continue;
        const bar = source.indexOf('|');
        const from = bar < 0 ? undefined : (source.slice(0, bar) === 'A' ? sources.A : source.slice(0, bar) === 'B' ? sources.B : undefined)?.faces.get(source.slice(bar + 1));
        if (!from) return { code: 'fidelity:source-unknown', id: faceId };
        const miss = offSourceSurface(result, face, from, sources, weld);
        if (miss) return miss;
    }
    return null;
}

/**
 * Why the re-fitted `face` of `result` is not on the surface of the
 * operand face `from` it came from (kind, then the surface read at a grid
 * over its own domain), or `null`.
 */
function offSourceSurface(
    result: HalfEdgeMesh, face: Face, from: Face, sources: { readonly A: HalfEdgeMesh; readonly B: HalfEdgeMesh }, weld: number,
): FidelityMiss | null {
    const kind = FAMILY[face.surface.kind], was = FAMILY[from.surface.kind];
    if (kind && was && kind !== was) return { code: 'fidelity:surface-kind', id: face.id };
    const own = faceModel(face, { faces: result.faces });
    const host = sources.A.faces.get(from.id) === from ? sources.A : sources.B;
    const theirs = faceModel(from, { faces: host.faces });
    if (typeof own === 'string' || !own.surf) return { code: 'fidelity:face-unreadable', id: face.id };
    if (typeof theirs === 'string' || !theirs.surf) return { code: 'fidelity:operand-unreadable', id: from.id };
    const s = own.surf, t = theirs.surf;
    for (let i = 0; i < SURFACE_SAMPLES; i++) {
        for (let j = 0; j < SURFACE_SAMPLES; j++) {
            const p = s.point(s.u0 + ((s.u1 - s.u0) * i) / (SURFACE_SAMPLES - 1), s.v0 + ((s.v1 - s.v0) * j) / (SURFACE_SAMPLES - 1));
            if (!(projectToSurface(t, p).dist <= weld)) return { code: 'fidelity:surface-parameters', id: face.id, at: p.toArray() };
        }
    }
    return null;
}
