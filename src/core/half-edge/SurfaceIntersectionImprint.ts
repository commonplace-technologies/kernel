/**
 * Imprint Intersections — cut two faces of one mesh against each other along
 * the curve they share (ADR-106 Phase 4's verb, run since ADR-108 K7 by
 * the general imprint in `Imprint.ts`).
 *
 * {@link imprintIntersections} delegates to `Imprint.intersectAndImprint`: any
 * two flat or rail-pair faces, holed or not, along every curve K3 finds,
 * each curve kept in its exact form. A face the curve crosses completely
 * is divided; on a face it stops inside, it lies as a wire (ADR-109).
 * Where both faces are cut their edges coincide in space and stay
 * separate in topology. A refusal is re-thrown as a
 * {@link SurfaceImprintRejection} with nothing changed, which is what the
 * verb catches.
 *
 * ADR-106 Phase 4's own single-face cut by a rail pair held by value
 * (`imprintSurfaceIntersection`) was removed on 2026-10-18: it had no
 * production caller once K7 took over the verb.
 *
 * Also re-exports {@link railPairOfFace} (moved to the eager
 * `RailPairOfFace.ts`) so its callers are unchanged.
 *
 * Lazy: reached by a dynamic import from the command that runs it.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { IntersectAndImprintRejection, intersectAndImprint, type IntersectAndImprintRefusal } from './Imprint';
import { railPairOfFace } from './RailPairOfFace';

// Moved to the eager `RailPairOfFace.ts` (`splitEdge` reads it); re-exported
// so its callers are unchanged.
export { railPairOfFace };

/**
 * A typed refusal of {@link imprintIntersections} with a sentence a user can
 * act on. Thrown before the mesh is touched.
 * @internal
 */
export class SurfaceImprintRejection extends Error {
    readonly reason: IntersectAndImprintRefusal;
    constructor(reason: IntersectAndImprintRefusal, message: string) {
        super(message);
        this.name = 'SurfaceImprintRejection';
        this.reason = reason;
    }
}

/**
 * What {@link imprintIntersections} did to each of the two faces.
 * @internal
 */
export interface ImprintIntersectionsResult {
    /** The faces changed: divided into `pieces`, or given `wires` lying in them (ADR-108 K7). */
    cut: Array<{ faceId: string; pieces: Face[]; edges: HalfEdge[]; wires: HalfEdge[] }>;
    notCut: Array<{ faceId: string; reason: IntersectAndImprintRefusal; message: string }>;
}

/**
 * Cut two faces of one mesh against each other: each face a curve where
 * they meet crosses completely is split along it. Since ADR-108 K7 this is
 * the general imprint (`Imprint.intersectAndImprint`): any two flat or
 * rail-pair faces, holed or not, along every curve K3 finds, each kept in
 * its exact form. Throws the first refusal, with nothing changed, when
 * neither face is cut.
 * @internal
 */
export function imprintIntersections(mesh: HalfEdgeMesh, a: Face, b: Face): ImprintIntersectionsResult {
    try {
        return intersectAndImprint(mesh, a, b);
    } catch (err) {
        if (err instanceof IntersectAndImprintRejection) {
            throw new SurfaceImprintRejection(err.reason, err.message);
        }
        throw err;
    }
}
