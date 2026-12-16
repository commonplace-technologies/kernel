/**
 * ADR-126 D7 on a `trimmed-rail` face: whether an edge of the face runs
 * along one of its rails. A ruled wall built on a tolerant edge as its rail
 * may border that edge (`mayBorderTolerantEdge`); when an imprint cuts the
 * wall, it is carried by value as a `trimmed-rail` face, its rails no longer
 * half-edges, and the pieces of the edge still lie on the rail exactly. This
 * reads that off the geometry: every sample of the edge on the same rail
 * (`v = 0` or `v = 1`), within the face's on-surface band (rule 21's)
 * widened by the edge's own tolerance.
 * @internal
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { projectToRailPair, railPairPoint, railPairScale } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { edgeTolerance } from './TouchBand';

/** Samples of the edge, ends included. */
const ON_RAIL_SAMPLES = 9;

/**
 * Whether `h` (an edge of `face`, a `trimmed-rail` face) lies along one of
 * the face's rails.
 * @internal
 */
export function liesOnRail(face: Face, h: HalfEdge): boolean {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail') return false;
    // The edge is tolerant: it lies on the rail within its tube (a piece re-ended on a
    // cut's vertex off the rail by a hair, ABC 0007 00070288: 8.7e-10 at a tube of 1.3e-9).
    const onTol = TOLERANCES.railSurfaceIncidenceRel * railPairScale(s.rails) + edgeTolerance(h);
    const pts = sampleHalfEdgeUniform(h, ON_RAIL_SAMPLES);
    return ([0, 1] as const).some((side) => pts.every((p) => {
        const { u } = projectToRailPair(s.rails, p);
        return railPairPoint(s.rails, u, side).distanceTo(p) <= onTol;
    }));
}
