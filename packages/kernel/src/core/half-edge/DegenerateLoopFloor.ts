/**
 * The degenerate-loop floor: below what `|Newell|²` a loop is too small to
 * be a face (ADR-083, scale-relative to the loop's own extent), and the
 * per-site calibrations that keep the historical absolute floors at unit
 * extent.
 *
 * Out of `FaceDetection.ts` (which re-exports it) so `PointLocation.ts`
 * reads the floor without importing face detection back (plan 132 W1: no
 * runtime import cycles in the kernel package).
 */
import { AREA_REL, degenerateAreaFloorSq, scaleFor } from '../math/ScaleRelativeTolerance';
import { LEGACY_PATH_NORMAL_FLOOR_SQ, PATH_NORMAL_AREA_REL } from '../math/tolerances/halfEdge';

/**
 * The degenerate-loop floor for a candidate face loop's `|Newell|²`, routed
 * per ADR-083: scale-relative to the loop's OWN extent.
 *
 * Shared by `detectFace` (this module) and every other site that judges a
 * loop too small to be a face (`faceOnWireLoop`, the validator, the
 * builders): one home, one calibration.
 * @internal
 */
export function degenerateLoopAreaFloorSq(
    points: Iterable<{ x: number; y: number; z?: number }>,
    calibration: DegenerateAreaCalibration = DETECT_FACE_AREA_CALIBRATION,
): number {
    const loopScale = scaleFor(points);
    // Zero-extent loop: degenerate by construction; a `0` floor could never
    // reject it, so +∞.
    return loopScale > 0
        ? degenerateAreaFloorSq(loopScale, calibration.rel)
        : Number.POSITIVE_INFINITY;
}

/**
 * Per-call-site calibration for {@link degenerateLoopAreaFloorSq}.
 *
 * The kernel carries TWO historical absolute `|Newell|²` floors on the same
 * [L⁴] quantity — `1e-10` in `detectFace`'s degenerate-area cascade step and
 * `1e-12` in `HalfEdgeMesh.computePathNormal`'s "return the zero vector for
 * degenerate geometry" guard. They share one FORMULA (this module is its only
 * home, so the two cannot drift apart in shape) but must keep their OWN
 * calibration constants, because ADR-083's unit-scale promise is that the
 * relative floor reproduces the historical absolute one at unit operand
 * extent. Collapsing both onto `AREA_REL`
 * would silently make `computePathNormal` 100× stricter at unit scale — a
 * calibration break the fuzz corpus's unit-scale gate forbids.
 *
 * `rel` must satisfy `(rel · 1²)²` === the historical floor, i.e. `rel =
 * √floor`. Locked by `PointLocation.scaleRelativeContainment.test.ts`.
 * @internal
 */
export interface DegenerateAreaCalibration {
    /** The dimensionless relative constant (`floor = (rel · L²)²`). */
    rel: number;
}

/**
 * `detectFace`'s degenerate-area calibration (`1e-10` at unit extent) — the
 * default, and the one an earlier change shipped.
 * @internal
 */
export const DETECT_FACE_AREA_CALIBRATION: DegenerateAreaCalibration = {
    rel: AREA_REL,
};

/**
 * The historical ABSOLUTE `|Newell|²` floor in `HalfEdgeMesh.computePathNormal`
 * (`[L⁴]`), below which it returns the UN-normalized vector.
 * @internal
 */
export const LEGACY_PATH_NORMAL_AREA_SQ = LEGACY_PATH_NORMAL_FLOOR_SQ;

/**
 * `computePathNormal`'s degeneracy calibration (`1e-12` at unit extent).
 * `rel = 1e-6 = √1e-12`, so `(1e-6 · 1²)² === 1e-12` — unit-extent parity with
 * the legacy guard, per the invariant on {@link DegenerateAreaCalibration}.
 * @internal
 */
export const PATH_NORMAL_AREA_CALIBRATION: DegenerateAreaCalibration = {
    rel: PATH_NORMAL_AREA_REL,
};
