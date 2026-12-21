/**
 * Validator rule 35 (ADR-126 D8): the tolerances a model carries. Off the
 * first-paint path; `EntityTolerance.loadToleranceRule` loads it.
 * @internal
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';
import { registerToleranceRule, usable } from './EntityTolerance';
import { beginOverCapRun, overCapError } from './ImprintOverCap';
import { wholeMeshOf } from './ValidatorRuleScope';
import { largestEdgeTolerance, mayBorderTolerantEdge, meshHasTolerance } from './ToleranceOps';
import { checkFlatFacesWithinTolerance } from './FlatFaceTolerance';
import { hypot3 } from '../math/hypot';

/**
 * Validator rule 35 (ADR-126 D8), its structural half: every stored
 * tolerance is a finite number above zero and no larger than the cap
 * ({@link TOLERANCE_CAP_REL} of the mesh's bounding-box diagonal); the
 * two halves of an edge store the same one; a vertex's own is above every
 * edge's at it (D2, monotone); and a tolerant edge borders only flat and
 * `trimmed-patch` faces (D3), or a wall an Offset (push) built on it as
 * its rail (D7). A mesh with no tolerance costs one pass over
 * its half-edges and vertices.
 *
 * And its on-surface half ({@link checkFlatFacesWithinTolerance}): on a
 * flat face, each tolerant edge and each vertex with a tolerance of its
 * own lies within it of the face's plane. On a `trimmed-patch` face rule
 * 27 makes the same check against the patch, widened by the edge's and
 * the vertex's tolerance (`TrimmedPatch.validateTrimmedPatchFaces`).
 * @internal
 */
export function checkTolerances(mesh: HalfEdgeMesh): string[] {
    beginOverCapRun(mesh);
    if (!meshHasTolerance(mesh)) return [];
    const errors: string[] = [];
    let lo: [number, number, number] | null = null;
    let hi: [number, number, number] = [0, 0, 0];
    // The cap is of the model's size: on a scoped view, the whole mesh's
    // (`wholeMeshOf`), not the edited piece's, so a scoped run reports
    // what a whole run reports.
    for (const v of wholeMeshOf(mesh).vertices.values()) {
        const p = v.position;
        if (!lo) { lo = [p.x, p.y, p.z]; hi = [p.x, p.y, p.z]; continue; }
        lo[0] = Math.min(lo[0], p.x); lo[1] = Math.min(lo[1], p.y); lo[2] = Math.min(lo[2], p.z);
        hi[0] = Math.max(hi[0], p.x); hi[1] = Math.max(hi[1], p.y); hi[2] = Math.max(hi[2], p.z);
    }
    const cap = lo ? TOLERANCE_CAP_REL * hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    // An entity's tolerance problem, or null; over the cap is recorded (`overCapError`).
    const problem = (what: string, tol: number) => (!usable(tol)
        ? `${what}: [rule35] tolerance is not a finite number above zero`
        : tol > cap ? overCapError(mesh, what, tol, cap) : null);

    for (const [id, h] of mesh.halfEdges) {
        if (h.tol === undefined) {
            if (h.twin && h.twin.tol !== undefined) errors.push(`HalfEdge ${id}: [rule35] its twin carries a tolerance and it carries none`);
            continue;
        }
        const why = problem(`HalfEdge ${id}`, h.tol);
        if (why) errors.push(why);
        if (h.twin && h.twin.tol !== h.tol) errors.push(`HalfEdge ${id}: [rule35] tolerance ${h.tol} differs from its twin's ${h.twin.tol}`);
        const face = h.face;
        if (face && !mayBorderTolerantEdge(mesh, h)) {
            errors.push(`HalfEdge ${id}: [rule35] a tolerant edge borders a '${face.surface.kind}' face (flat and trimmed-patch faces only, or a wall built on the edge as its rail)`);
        }
    }
    for (const [id, v] of mesh.vertices) {
        if (v.tol === undefined) continue;
        const why = problem(`Vertex ${id}`, v.tol);
        if (why) errors.push(why);
        const fromEdges = largestEdgeTolerance(v);
        if (v.tol < fromEdges) errors.push(`Vertex ${id}: [rule35] tolerance ${v.tol} is below its edge's ${fromEdges}`);
    }
    errors.push(...checkFlatFacesWithinTolerance(mesh));
    return errors;
}

export { checkFlatFacesWithinTolerance, vertexTolerableOnFlatFaces } from './FlatFaceTolerance';

registerToleranceRule(checkTolerances);
