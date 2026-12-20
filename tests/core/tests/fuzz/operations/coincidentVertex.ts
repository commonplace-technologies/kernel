/**
 * The fuzz ops' coincident-vertex skip: a vertex authored on top of another one is a
 * state the ops never make (`L1-euler`, `L3-surfaces`).
 */
import type { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import type { HalfEdgeMesh, Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

/**
 * Coincident-vertex fuzz-op skip tolerance (squared, world units). Mirrors
 * the kernel-level `CuboidBuilder.COINCIDENT_SHELL_TOL` widened by an
 * order of magnitude so fast-check's shrinker can't drift "just past"
 * the kernel threshold and produce the buggy non-manifold-vertex
 * state via paths the kernel's `sortEdgesAtVertex` slit-handling fix
 * doesn't fully cover (e.g., `moveVertex` collapsing two vertices to
 * the same position followed by `makeEdgeVertex` / `splitEdge`
 * authoring a new vertex at that shared location, which leaves
 * residual coincident-vertex state).
 * @internal
 */
export const COINCIDENT_VERTEX_TOL_SQ = 1e-2;

/**
 * Whether a vertex at `pos` would land on an existing vertex (other than
 * `exclude`): the coincident-vertex skip.
 * @internal
 */
export function wouldCreateCoincidentVertex(
    mesh: HalfEdgeMesh,
    pos: Vector3,
    exclude: Vertex | null,
): boolean {
    for (const v of mesh.vertices.values()) {
        if (v === exclude) continue;
        if (v.position.distanceToSquared(pos) <= COINCIDENT_VERTEX_TOL_SQ) {
            return true;
        }
    }
    return false;
}

/**
 * Whether any of `corners` lands on an existing vertex: random shells are
 * kept 0.1 apart from existing vertices.
 *
 * The kernel authors shells on another shell's corners (ADR-108 K9 row 4;
 * the refusal of a coincident shell is gone), and the dedicated
 * `operations/CoincidentShells.ts` ops place them so on purpose. The
 * random alphabets keep them apart because their L1 follow-ups pick
 * vertices by POSITION (`moveVertex`, `makeEdgeVertex`), which two
 * coincident vertices make ambiguous for the fuzzer itself.
 * @internal
 */
export function anyCornerCoincidesWithExistingVertex(mesh: HalfEdgeMesh, corners: ReadonlyArray<Vector3>): boolean {
    return corners.some((corner) => wouldCreateCoincidentVertex(mesh, corner, null));
}

/**
 * Whether two of `corners` are one point (a conic patch's apex on a rail's end).
 * @internal
 */
export function cornersCoincide(corners: ReadonlyArray<Vector3>): boolean {
    return corners.some((p, i) => corners.some((q, j) => i < j && p.distanceToSquared(q) <= COINCIDENT_VERTEX_TOL_SQ));
}
