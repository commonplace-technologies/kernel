/**
 * The one predicate both the compositor (scene graph) and the hosted-opening
 * cutter (hosted opening cutter, a lazy chunk) ask: is a placement a
 * SIMILARITY? A leaf module so the cutter can ask it without importing the
 * scene graph.
 */
import { Matrix4, Vector3 } from '../math/linear';
import { LINEAR_MAP_REL, UNIT_DOT_BAND } from '../math/tolerances/scene';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';

/**
 * A placement that is a SIMILARITY: translation + rotation + UNIFORM scale.
 * It maps a closed manifold to a closed manifold and an arc to an
 * arc (center / normal / refAxis rotate, radius scales), so placing a mesh
 * under it is the cheap exact bake of the scene graph's
 * first path.
 *
 * Returns `true` iff the matrix's linear part is `scale · R` for a single
 * scalar `scale > 0` and a rotation `R` (the three column vectors of the
 * upper-left 3×3 are mutually orthogonal and share one length). Pure
 * translation passes, so this subsumes the scene graph's
 * supported-transform check.
 *
 * Not the compositor's gate any more: that is
 * the scene graph's own check (ADR-107 Q9). A hosted opening
 * still asks for a similarity, because its glue-plane normal and
 * depth are read through the relative matrix as a direction and a length.
 * @internal
 */
export function isSimilarityInstanceTransform(matrix: Matrix4): boolean {
    const e = matrix.elements;
    // Column-major basis vectors of the upper-left 3×3.
    const c0 = new Vector3(e[0], e[1], e[2]);
    const c1 = new Vector3(e[4], e[5], e[6]);
    const c2 = new Vector3(e[8], e[9], e[10]);
    const l0 = c0.length();
    const l1 = c1.length();
    const l2 = c2.length();
    // Reject degenerate / mirrored bases.
    const MIN_LEN = PARAM_RESOLUTION;
    if (l0 < MIN_LEN || l1 < MIN_LEN || l2 < MIN_LEN) return false;
    // Uniform scale: all three column lengths equal (relative tol).
    const SCALE_REL_TOL = LINEAR_MAP_REL;
    const sMax = Math.max(l0, l1, l2);
    if (
        Math.abs(l0 - l1) > SCALE_REL_TOL * sMax ||
        Math.abs(l1 - l2) > SCALE_REL_TOL * sMax ||
        Math.abs(l0 - l2) > SCALE_REL_TOL * sMax
    ) {
        return false;
    }
    // Orthogonality: the normalized columns must be mutually perpendicular
    // (no shear). Compare unit-vector dot products against zero.
    const u0 = c0.clone().divideScalar(l0);
    const u1 = c1.clone().divideScalar(l1);
    const u2 = c2.clone().divideScalar(l2);
    const ORTHO_TOL = UNIT_DOT_BAND;
    if (
        Math.abs(u0.dot(u1)) > ORTHO_TOL ||
        Math.abs(u1.dot(u2)) > ORTHO_TOL ||
        Math.abs(u0.dot(u2)) > ORTHO_TOL
    ) {
        return false;
    }
    // Reject reflections (negative determinant): a mirrored void would
    // invert the carve. det of the orthonormal frame is ±1; require +1.
    const det = u0.clone().cross(u1).dot(u2);
    if (det < 0.9) return false;
    return true;
}
