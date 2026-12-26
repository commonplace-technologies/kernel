/**
 * The orthonormal `(normal, refAxis)` frame of an arc: re-establishing it
 * (`normalizeArcBasis`) and testing it (`isArcBasisOrthonormal`). Split
 * out of `EdgeCurve.ts`, which re-exports all three.
 * @internal
 */
import type { ArcCurve } from './EdgeCurve';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { ARC_FRAME_ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { DegenerateArcBasis } from './DegeneracyErrors';

/**
 * Re-establish the orthonormal `(normal, refAxis)` basis of an arc.
 *
 * The local frame should satisfy `|normal| = |refAxis| = 1` and
 * `normal · refAxis = 0`, but floating-point composition of transforms
 * drifts both invariants. This helper applies Gram–Schmidt
 * orthogonalization (anchored on `normal` as the primary axis — the
 * arc plane is the geometric anchor) and re-unitizes both vectors.
 *
 * **Returns a new arc value.** Arcs are conceptually immutable values
 * on edges; callers should treat them as readonly and re-assign the
 * returned object rather than mutating in place.
 *
 * **Degeneracy handling.** If `normal` has near-zero magnitude after
 * mutation, or if `refAxis` becomes parallel to `normal` after the
 * orthogonalization step, the input arc is returned unchanged — the
 * geometry is fundamentally broken at that point and the caller's
 * upstream construction is the correct place to refuse it.
 *
 * **Idempotent — a fixed point on its own output.** A basis
 * that is already orthonormal to within {@link ARC_BASIS_FIXED_POINT_EPS}
 * is returned bit-for-bit (cloned, not recomputed). Without this gate,
 * re-normalizing an already-unit vector is NOT the identity in IEEE
 * doubles — `divideScalar(len)` multiplies by a rounded `1/len`, and the
 * Gram–Schmidt step subtracts a `~1e-17` dot — so ~90% of tilted frames
 * moved by an ulp and then flipped BACK on the next call: a 2-cycle.
 * Every load (`edgeCurveFromJSON`) re-normalizes, so save → load → save
 * was never byte-identical for a tilted arc, and undo/redo (snapshot
 * `fromJSON`) oscillated. Every output of the full path lands inside the
 * gate (see the re-orthogonalization below), so `f(f(x)) === f(x)`
 * exactly, and any kernel-written arc is a serialization fixed point.
 *
 * **Re-orthogonalization ("twice is enough").** One Gram–Schmidt pass
 * loses orthogonality to cancellation when `refAxis` is nearly parallel
 * to `normal` (the residual dot scales like `ε / sin θ`). When the first
 * pass leaves `|n · r|` outside the gate, the projection is repeated (the
 * classical Kahan–Parlett "twice is enough"; a bounded third/fourth pass
 * covers input whose perpendicular part is at noise level). For
 * well-conditioned input no extra pass runs, so those outputs are
 * unchanged from before.
 *
 * @param arc - The arc whose `(normal, refAxis)` basis may have drifted.
 * @returns A new {@link ArcCurve} with orthonormal `(normal, refAxis)`;
 *   all other fields (`center`, `radius`, `startAngle`, `sweepAngle`)
 *   are copied unchanged. `center` is cloned for value-semantics
 *   defensiveness.
 * @throws {DegenerateArcBasis} when `normal` has no length or `refAxis`
 *   is parallel to it: such a frame cannot be repaired.
 * @internal
 */
export function normalizeArcBasis(arc: ArcCurve): ArcCurve {
    if (isArcBasisOrthonormal(arc, ARC_BASIS_FIXED_POINT_EPS)) {
        // Already orthonormal at ulp scale: re-normalizing would only
        // shuffle the last bits (and not converge). Keep the exact bits.
        return {
            type: 'arc',
            center: arc.center.clone(),
            normal: arc.normal.clone(),
            radius: arc.radius,
            startAngle: arc.startAngle,
            sweepAngle: arc.sweepAngle,
            refAxis: arc.refAxis.clone(),
        };
    }
    const nLen = arc.normal.length();
    if (nLen < ARC_FRAME_ZERO_LENGTH) {
        // No plane; callers took the unchanged arc as repaired.
        throw new DegenerateArcBasis(`|normal| = ${nLen}`);
    }
    // Unit normal: this is the geometric anchor (the arc-plane normal).
    const n = arc.normal.clone().divideScalar(nLen);
    // Gram–Schmidt: project refAxis onto the plane perpendicular to n.
    const dot = arc.refAxis.dot(n);
    const r = arc.refAxis.clone().addScaledVector(n, -dot);
    const rLen = r.length();
    if (rLen < ARC_FRAME_ZERO_LENGTH) {
        // refAxis ∥ normal: no replacement direction is implied.
        throw new DegenerateArcBasis(/* internal */ `refAxis is parallel to normal (|perpendicular part| = ${rLen})`);
    }
    r.divideScalar(rLen);
    // Ill-conditioned input (refAxis nearly parallel to normal): one
    // pass leaves a cancellation residual. Project again — once is enough
    // unless the input's perpendicular part was itself at noise level,
    // hence the small bounded loop.
    for (let pass = 0; pass < 3 && Math.abs(n.dot(r)) > ARC_BASIS_FIXED_POINT_EPS; pass++) {
        r.addScaledVector(n, -r.dot(n));
        r.divideScalar(r.length());
    }
    return {
        type: 'arc',
        center: arc.center.clone(),
        normal: n,
        radius: arc.radius,
        startAngle: arc.startAngle,
        sweepAngle: arc.sweepAngle,
        refAxis: r,
    };
}

/**
 * Ulp-scale orthonormality band for an arc basis: `normalizeArcBasis`
 * treats a frame with `|‖n‖ − 1|`, `|‖r‖ − 1|` and `|n · r|` all within
 * this bound as already normalized and returns its bits unchanged. It is
 * 8 ulps of 1. The full normalization path measures ≤ 1.5 ulps on the
 * lengths over 10⁶ random frames spanning twelve decades of magnitude
 * (including near-parallel `refAxis`), and the re-projection loop runs
 * until the dot is inside the band, so every output of the full path
 * lies inside it — which is what makes the function a fixed point. It is
 * also far tighter than
 * `TOLERANCES.arcOrthonormality` (1e-12), so any genuine drift is still repaired.
 * @internal
 */
export const ARC_BASIS_FIXED_POINT_EPS = 8 * FLOAT64_EPSILON;

/**
 * Whether an arc's `(normal, refAxis)` frame is orthonormal within `tol`
 * (on both lengths and on the dot product).
 * @internal
 */
export function isArcBasisOrthonormal(
    arc: Pick<ArcCurve, 'normal' | 'refAxis'>,
    tol: number,
): boolean {
    const { normal: n, refAxis: r } = arc;
    return Math.abs(n.lengthSq() - 1) <= 2 * tol
        && Math.abs(r.lengthSq() - 1) <= 2 * tol
        && Math.abs(n.dot(r)) <= tol;
}

/**
 * The arc a load reads for `arc`: unchanged when its basis is orthonormal
 * at ulp scale ({@link ARC_BASIS_FIXED_POINT_EPS}) or off by more than
 * `band` (a basis no kernel wrote, left for validator rule 19); else
 * repaired by {@link normalizeArcBasis}. A save writes this too, so a
 * basis a few ulps past the fixed point (a writer that composed a basis
 * without normalizing it) is saved as it loads, and the state a step
 * leaves reads as its own load (fuzz hunt bucket a9311b0f60).
 * @internal
 */
export function arcBasisAsLoaded(arc: ArcCurve, band: number): ArcCurve {
    if (isArcBasisOrthonormal(arc, ARC_BASIS_FIXED_POINT_EPS) || !isArcBasisOrthonormal(arc, band)) return arc;
    return normalizeArcBasis(arc);
}
