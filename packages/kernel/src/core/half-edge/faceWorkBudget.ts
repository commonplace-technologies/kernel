/**
 * How much one face's drawing may build, in points, triangles and curve
 * segments together (`WorkBudget`). A drawing's size follows what the
 * face stores (its boundary's vertices) and how finely its curves are
 * sampled; a stored number cannot add more than a fixed allowance. So the
 * budget is {@link FACE_WORK_ALLOWANCE} plus {@link FACE_WORK_PER_VERTEX}
 * for each boundary vertex: a legitimate face of 200,000 vertices draws,
 * and a face of four vertices whose arc stores a turn count or a radius
 * no model has is left undrawn rather than run the page out of memory.
 * The largest face of the test models and fuzz seeds spends about 5% of
 * the allowance alone.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * The fixed part of a face's budget.
 * @internal
 */
export const FACE_WORK_ALLOWANCE = 1 << 18;

/**
 * The part of a face's budget for each vertex of its boundary.
 * @internal
 */
export const FACE_WORK_PER_VERTEX = 64;

/**
 * The work budget for drawing `face`.
 * @internal
 */
export function faceWorkBudget(face: Face): number {
    return FACE_WORK_ALLOWANCE + FACE_WORK_PER_VERTEX * boundaryCount(face);
}

/**
 * The work budget for drawing every face of `mesh` in one pass.
 * @internal
 */
export function meshWorkBudget(mesh: HalfEdgeMesh): number {
    return FACE_WORK_ALLOWANCE * Math.max(1, mesh.faces.size) + FACE_WORK_PER_VERTEX * 2 * mesh.halfEdges.size;
}

/** The half-edges on `face`'s loops, counted without walking a loop that does not close. */
function boundaryCount(face: Face): number {
    let n = 0;
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        let h = start;
        if (!h) continue;
        do {
            n++;
            h = h.next;
        } while (h && h !== start && n < (1 << 24));
    }
    return n;
}
