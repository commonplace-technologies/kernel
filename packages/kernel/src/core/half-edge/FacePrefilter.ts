/**
 * The containment prefilter: a padded box outside which
 * `pointInFaceTrimmed` cannot accept a point, so a scan over many faces
 * (the `detectFace` enclosing-face scan, ADR-006 H2) runs the real test only
 * near the point. Moved out of `PointLocation.ts`; the soundness argument is
 * on {@link faceMayContainPoint}.
 */
import type { Vector3 } from '../math/linear';
import { isConic } from './EdgeCurve';
import { conicFrameOf } from '../math/EllipseMath';
import { growBox, growBoxByEdge, growBoxBySurface } from './FaceBounds';
import { hasRails } from './FaceSurface';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { facePlanarityBand, RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/** Bounded-walker cap, as `PointLocation`'s planarity walk. */
const MAX_PLANARITY_LOOP_STEPS = 4096;

/**
 * Minimum boundary chord length, in multiples of the containment tolerance
 * `b` in force (see {@link faceMayContainPoint}), for the prefilter to reject.
 * The planar branch builds its 2D frame's u-axis from the `v0 → v1` chord.
 * With `v0` on the reference plane and `v1` within `b` of it (≤ √2·b each on
 * a digon, whose band is read against a possibly non-unit arc normal — see
 * the `0.5` gate below), the axis tilts off the plane by `sin α ≤ 2√2·b/chord`.
 * The projection's null direction is then `n − u(u·n)`, of length `cos α`, so
 * an accepted point's plane offset of up to `3.5·b` becomes a displacement of
 * at most `3.5·b / cos α` along it. At 8 tolerances `cos α ≥ 0.93` and the
 * displacement stays below `3.8·b`, half of {@link PREFILTER_PAD_FACTOR}.
 */
const PREFILTER_MIN_CHORD_FACTOR = 8;

/**
 * Bounding-box padding, in multiples of the containment tolerance `b` in
 * force. Every accepting path of the containment predicate places the point
 * within `3.5·b / cos α` of the face's boundary hull (see
 * {@link faceMayContainPoint}): `b` for the point's own plane offset plus
 * ~2.5·b for an arc boundary that `isFaceOuterLoopPlanar` sampled at five
 * points within `b`, divided by the frame tilt bounded by
 * {@link PREFILTER_MIN_CHORD_FACTOR}. 8 leaves 2× headroom.
 */
const PREFILTER_PAD_FACTOR = 8;

/**
 * Cheap, conservative necessary condition for
 * `pointInFaceTrimmedTriState(mesh, point, face, planarTolerance) === 'inside'`:
 * returns `false` only when that predicate provably cannot accept `point`,
 * and `true` ("maybe — run the real test") otherwise. Used by `detectFace`'s
 * ADR-006 H2 enclosing-face scan to skip the expensive predicate for faces
 * nowhere near the sample point, which made authoring N disjoint faces
 * O(N²) in containment calls.
 *
 * The test is an axis-aligned box over everything the predicate can build
 * its accepted region from — the threaded outer loop's endpoints, each
 * curved edge's bounds (arc extrema, Bezier control hull), and the ruled
 * rails — padded by {@link PREFILTER_PAD_FACTOR} tolerances plus float slack.
 *
 * **The tolerance `b`.** Every branch reads an ADR-083 scale-relative
 * band, so `b` is the widest of them on the
 * operand scale `L` (the corner AABB diagonal widened by `2·radius` per arc,
 * as `containmentOperandScale` computes it):
 *
 * - planar, ≥ 3 corners — `facePlanarityBand(scaleFor(corners), planarTolerance, …)`,
 *   and the corner scale never exceeds `L`;
 * - planar, monogon / digon — `facePlanarityBand(L, planarTolerance, …)`;
 * - ruled — the residual band `RESIDUAL_REL · L`.
 *
 * So `b = max(facePlanarityBand(L, planarTolerance, …), RESIDUAL_REL · L)`:
 * `FACE_PLANARITY_REL · L`, or the caller's tolerance where it asked for a
 * looser one than `facePlanarity` (decision 2026-10-16). When `L = 0` the
 * monogon and ruled branches fall back to `planarTolerance` and the
 * ≥ 3-corner band is `0`, so `b = planarTolerance`. `isFaceOuterLoopPlanar` routes between the
 * branches with the same corner-scale band, so the arc-sampling guarantee
 * below holds with the same `b`.
 *
 * Why that box is sound, per branch:
 *
 * - **Ruled branch.** Accepts only when the point is within the residual
 *   band of a point on the segment between two rail samples at `u ∈ [0, 1]`,
 *   and rail samples are arc points, Bezier points (inside the control hull),
 *   or chord lerps — all inside the box.
 * - **Planar branch.** Accepts when the point is within `b` of the plane and
 *   its 2D projection lies inside the projected boundary polygon, hence
 *   inside the projected hull of the boundary samples. The point therefore
 *   equals a convex combination of boundary samples plus a displacement
 *   along the projection's null direction, whose size is bounded by the
 *   point's and the samples' plane offsets — IF those offsets and the frame
 *   are bounded. The predicate guarantees that for the corner vertices, so
 *   the box declines to reject (returns `true`) wherever it does not:
 *     - a slit-labeled half-edge (ADR-058) — slit endpoints are in the
 *       densified boundary but not in the checked corner set;
 *     - an arc whose samples are not tied to the reference plane — any arc on
 *       a rail-less face with ≥ 3 corners, or more than one arc on a
 *       monogon / digon (only the first arc's plane is used). An arc on a
 *       rail-bearing face with ≥ 3 corners was sampled against the plane by
 *       `isFaceOuterLoopPlanar` before the planar branch was chosen;
 *     - a boundary chord shorter than {@link PREFILTER_MIN_CHORD_FACTOR}
 *       tolerances (the `v0 → v1` frame can tilt), or, on a monogon / digon,
 *       a short arc normal or a `refAxis` tilted toward it;
 *     - a rational Bezier with a non-positive weight (no convex-hull property).
 *   None of these apply to a face with a curved self-loop rail (the monogon
 *   cylinder wall): `isFaceOuterLoopPlanar` always sends it to the ruled
 *   branch.
 *
 * **The exact-zero escape.** On ≥ 3 corners the planar branch skips
 * the band for corners and query point on an `orient3d === 0` verdict — but
 * only against `selectExactPlaneTriple`'s triple, which exists only when
 * every corner is exactly on its plane. That plane is then the
 * face's own plane, the Newell normal is it to rounding, and every offset in
 * the argument above is float noise inside {@link PREFILTER_FLOAT_SLACK}.
 * Before that fix the escape ran against any non-degenerate triple, which could
 * be near-collinear and steep against the face, so a point 500 units off a
 * 2 × 2 face tested 'inside' and the prefilter had to stand down.
 *
 * @param point - The query point.
 * @param face - The candidate face.
 * @param planarTolerance - The tolerance the caller passes to the predicate.
 * @internal
 */
export function faceMayContainPoint(
    point: Vector3,
    face: Face,
    planarTolerance = TOLERANCES.facePlanarity,
): boolean {
    const box = PREFILTER_BOX;
    return !faceContainmentBox(face, box, planarTolerance) || pointInBox(point, box);
}

/**
 * Whether {@link faceMayContainPoint} answers `true` for one of `points`,
 * the face's box read once.
 * @internal
 */
export function faceMayContainAny(points: readonly Vector3[], face: Face): boolean {
    const box = PREFILTER_BOX;
    return !faceContainmentBox(face, box) || points.some((p) => pointInBox(p, box));
}

/**
 * Whether `point` lies in `box`, a `[minX, minY, minZ, maxX, maxY, maxZ]`
 * box {@link faceContainmentBox} wrote.
 * @internal
 */
function pointInBox(point: Vector3, box: Float64Array): boolean {
    return (
        point.x >= box[0] && point.x <= box[3] &&
        point.y >= box[1] && point.y <= box[4] &&
        point.z >= box[2] && point.z <= box[5]
    );
}

/**
 * The box {@link faceMayContainPoint} tests, padded: written into `out`
 * (`[minX, minY, minZ, maxX, maxY, maxZ]`) and `true`, or `false` when the
 * box cannot reject any point (see the preconditions there).
 * @internal
 */
export function faceContainmentBox(
    face: Face,
    out: Float64Array,
    planarTolerance = TOLERANCES.facePlanarity,
): boolean {
    const start = face.outerLoop;
    if (!start) return false;

    // Runs once per face per closed loop in `detectFace`, so the walk stays
    // allocation-free for straight edges.
    const box = out;
    box[0] = box[1] = box[2] = Infinity;
    box[3] = box[4] = box[5] = -Infinity;
    // Corner AABB and widest arc diameter: the operand scale.
    const corners = PREFILTER_CORNER_BOX;
    corners[0] = corners[1] = corners[2] = Infinity;
    corners[3] = corners[4] = corners[5] = -Infinity;
    let arcDiameter = 0;
    let count = 0;
    let arcCount = 0;
    let firstArc: { normal: Vector3; refAxis: Vector3 } | null = null;
    let minChordSq = Infinity;
    let h: HalfEdge = start;
    do {
        if (!growBoxByEdge(box, h)) return false;
        growBox(corners, h.vertex.position);
        if (h.twin) {
            const chordSq = h.twin.vertex.position.distanceToSquared(h.vertex.position);
            if (chordSq < minChordSq) minChordSq = chordSq;
        } else {
            minChordSq = 0;
        }
        if (isConic(h.curve)) {
            // ADR-107 — an ellipse counts as an arc here: a curved edge
            // tied to the reference plane, sized by its major radius.
            const frame = conicFrameOf(h.curve);
            if (!frame) return false;
            arcCount++;
            if (!firstArc) firstArc = frame;
            if (2 * frame.radius > arcDiameter) arcDiameter = 2 * frame.radius;
        }
        count++;
        if (!h.next || count > MAX_PLANARITY_LOOP_STEPS) return false;
        h = h.next;
    } while (h !== start);

    const tol = prefilterTolerance(corners, arcDiameter, planarTolerance);

    const surface = face.surface;
    if (hasRails(surface)) {
        if (!growBoxByEdge(box, surface.railA) || !growBoxByEdge(box, surface.railB)) return false;
    }
    // A curved surface can reach past its boundary: a trimmed patch's dome.
    if (!growBoxBySurface(box, face)) return false;

    // Planar-branch preconditions (see the docstring). A monogon has no chord
    // to build its frame from and uses the arc's own frame instead. A face
    // whose rail is a curved self-loop (the monogon cylinder wall) always
    // takes the ruled branch — `isFaceOuterLoopPlanar` short-circuits it — so
    // the box already holds and none of these apply.
    const rails = hasRails(surface);
    const alwaysRuled = rails && (
        isCurvedSelfLoop(surface.railA) || isCurvedSelfLoop(surface.railB)
    );
    if (!alwaysRuled) {
        // Arc samples tied to the reference plane.
        if (count >= 3 ? arcCount > 0 && !rails : arcCount > 1) return false;
        // A well-conditioned 2D frame: a chord long enough not to tilt, or
        // (monogon / digon) an orthonormal arc frame.
        if (count >= 2 && minChordSq < (PREFILTER_MIN_CHORD_FACTOR * tol) ** 2) {
            return false;
        }
        if (count < 3 && firstArc) {
            const n = firstArc.normal;
            const r = firstArc.refAxis;
            // A short normal would scale the plane-distance band up; a
            // zero-length refAxis is refused by the planar branch itself.
            if (n.lengthSq() < 0.5) return false;
            if (Math.abs(n.dot(r)) > r.length() / PREFILTER_MIN_CHORD_FACTOR) return false;
        }
    }

    const magnitude = Math.max(
        1,
        Math.abs(box[0]), Math.abs(box[1]), Math.abs(box[2]),
        Math.abs(box[3]), Math.abs(box[4]), Math.abs(box[5]),
    );
    const pad = PREFILTER_PAD_FACTOR * tol + PREFILTER_FLOAT_SLACK * magnitude;
    for (let k = 0; k < 3; k++) {
        box[k] -= pad;
        box[k + 3] += pad;
    }
    return true;
}

/**
 * The containment tolerance `b` the predicate reads for this face — see
 * {@link faceMayContainPoint}: the widest scale-relative band on the operand
 * scale, or `planarTolerance` when the operand has no extent.
 */
function prefilterTolerance(
    corners: Float64Array,
    arcDiameter: number,
    planarTolerance: number,
): number {
    // `scaleFor` over the corner positions, from their AABB.
    const cornerScale = hypot3(
        corners[3] - corners[0], corners[4] - corners[1], corners[5] - corners[2],
    );
    const operandScale = Math.max(cornerScale, arcDiameter);
    if (!(operandScale > 0)) return planarTolerance;
    return Math.max(
        facePlanarityBand(operandScale, planarTolerance, TOLERANCES.facePlanarity),
        RESIDUAL_REL * operandScale,
    );
}

/**
 * Relative float slack on the prefilter box (~2e-10): far above the few-ulp
 * rounding in the predicate's projections, far below any tolerance.
 */
const PREFILTER_FLOAT_SLACK = (1 << 20) * FLOAT64_EPSILON;

/** Scratch box for {@link faceMayContainPoint}. */
const PREFILTER_BOX = new Float64Array(6);

/** Scratch corner-only AABB for {@link faceMayContainPoint}'s operand scale. */
const PREFILTER_CORNER_BOX = new Float64Array(6);

function isCurvedSelfLoop(he: HalfEdge): boolean {
    return he.twin?.vertex === he.vertex && he.curve.type !== 'line';
}

