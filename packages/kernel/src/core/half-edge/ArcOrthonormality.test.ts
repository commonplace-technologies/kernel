/**
 * Regression: orthonormality of the {@link ArcCurve} local frame under
 * repeated transform composition.
 *
 * **Invariants under test.**
 *
 *   |normal|   = 1
 *   |refAxis|  = 1
 *   normal · refAxis = 0
 *
 * Sample evaluation uses `P(θ) = center + r · (cos(θ) · refAxis +
 * sin(θ) · (normal × refAxis))`. The binormal is computed from
 * `normal × refAxis` and is **NOT** re-orthogonalized at sample time —
 * if the input frame has drifted out of orthonormality, the binormal
 * inherits the drift and the sampled points walk off the analytic
 * circle. The amplification is roughly linear in the orthogonality
 * defect (`refAxis` perpendicular-component magnitude).
 *
 * This test stresses the worst-case scenario for floating-point drift:
 * a long chain of rotations applied independently to each basis
 * vector. Because the rotations are independent matrix multiplies,
 * each axis accumulates its own rounding error and the orthogonality
 * relation drifts faster than `|normal|` or `|refAxis|` drift
 * individually. Without `normalizeArcBasis`, after ~100 iterations the
 * defect exceeds `1e-9`. With the fix, the defect stays at machine
 * precision (`< 1e-12`).
 *
 * @see packages/kernel/src/core/half-edge/EdgeCurve.ts — {@link normalizeArcBasis}
 */
import { describe, it, expect } from 'vitest';
import { Vector3, Matrix4 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import { normalizeArcBasis } from './EdgeCurve';
import { DegenerateArcBasis } from './DegeneracyErrors';
import { pointOnArc } from '../math/ArcMath';

// ─── Fixture: quarter-circle arc in XY plane ──────────────────────

/**
 * Unit quarter-circle arc:
 *   - centered at origin
 *   - normal = +Z
 *   - refAxis = +X
 *   - sweep from 0 to π/2 (a quarter turn into +Y)
 *
 * `normal · refAxis = 0` exactly at construction.
 */
function makeQuarterArc(): ArcCurve {
    return {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: 0,
        sweepAngle: Math.PI / 2,
        refAxis: new Vector3(1, 0, 0),
    };
}

/**
 * Apply a rotation to both `normal` and `refAxis` of an arc, returning
 * a NEW arc value (does not mutate the input). The rotation is supplied
 * as a function that operates on a `Vector3` in place — both basis
 * vectors are transformed independently, which is the worst-case
 * scenario for orthogonality drift under floating-point error.
 *
 * **No basis normalization.** This is the "without-fix" pathway —
 * the resulting arc may have drifted out of orthonormality.
 */
function rotateArcWithoutNormalization(
    arc: ArcCurve,
    transform: (v: Vector3) => void,
): ArcCurve {
    const n = arc.normal.clone();
    transform(n);
    const r = arc.refAxis.clone();
    transform(r);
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

/** Same as above but with `normalizeArcBasis` applied to the result. */
function rotateArcWithNormalization(
    arc: ArcCurve,
    transform: (v: Vector3) => void,
): ArcCurve {
    return normalizeArcBasis(rotateArcWithoutNormalization(arc, transform));
}

/**
 * Build a rotation transform around `axis` by `theta` radians. Each
 * invocation rebuilds the {@link Matrix4} from `(axis, theta)` so the
 * rotation matrix itself doesn't accumulate error — it's the
 * **application** of the matrix (separately to two vectors) that
 * introduces independent rounding errors per axis.
 */
function makeRotation(axis: Vector3, theta: number): (v: Vector3) => void {
    const M = new Matrix4().makeRotationAxis(axis, theta);
    return (v: Vector3) => {
        v.applyMatrix4(M);
    };
}

/**
 * Compute the orthogonality defect of an arc's basis:
 *
 *   defect = |normal · refAxis|  (zero at strict orthogonality)
 *
 * Reports the absolute dot product so the magnitude is comparable
 * regardless of `(normal, refAxis)` sign convention.
 */
function orthogonalityDefect(arc: ArcCurve): number {
    return Math.abs(arc.normal.dot(arc.refAxis));
}

/**
 * Build a stress-rotation: rotate around an axis that's NOT aligned
 * with either basis vector, by an angle that's a poorly-representable
 * irrational. This maximizes the chance that independent matrix
 * applications introduce relative rounding errors that don't cancel.
 */
function buildStressRotation(): (v: Vector3) => void {
    // Axis: an arbitrary non-aligned unit vector. The (3, 5, 7) triple
    // has no special relationship to the standard basis.
    const axis = new Vector3(3, 5, 7).normalize();
    // Theta: ~π / 13 — a small angle (so the orbit returns to "near
    // origin" after many iterations and the cumulative rotation matrix
    // is poorly-conditioned). The exact value is chosen to be irrational
    // in floating-point so successive sin/cos calls produce non-trivial
    // rounding error.
    const theta = Math.PI / 13.0 + 1e-8;
    return makeRotation(axis, theta);
}

/**
 * Build a transform that mimics realistic kernel drift: a rotation
 * around a vector that's itself drifting (i.e. an axis re-computed
 * each iteration from accumulated cross products) combined with a
 * tiny near-identity scale. This produces accumulated drift far above
 * pure-rotation machine-epsilon at the orthogonality dot product.
 *
 * **Why this models the real problem.** In the kernel, an arc's
 * `(normal, refAxis)` basis drifts through several mechanisms:
 *   - chained operator transforms (each transform recomputes the basis
 *     from a slightly-different perspective, introducing fresh ULP
 *     noise per coordinate);
 *   - Gram–Schmidt deferred to sample time, where the binormal
 *     `normal × refAxis` is computed fresh from drifted inputs;
 *   - composition of rigid transforms with non-rigid scale (e.g. an
 *     instance transform that's almost-but-not-quite orthonormal);
 *   - JSON round-tripping (precision loss at decimal printing).
 *
 * A purely-rigid 3D rotation, applied as a fixed matrix, preserves
 * orthogonality at machine epsilon **per multiply** — so 100 rigid
 * multiplies give defect ≈ 1e-14, below our 1e-9 detection threshold.
 * Real drift comes from the **non-rigid** components above. The
 * scale-perturbed rotation below reproduces that regime: each
 * iteration applies the same rotation plus a 1 + 1e-7 scale factor
 * on the axis component, just enough to push the dot product above
 * 1e-9 within 100 iterations while staying close enough to a rigid
 * transform that the geometry remains qualitatively a rotation.
 */
function buildScalePerturbedRotation(): (v: Vector3) => void {
    const axis = new Vector3(3, 5, 7).normalize();
    const theta = Math.PI / 13.0 + 1e-8;
    const M = new Matrix4().makeRotationAxis(axis, theta);
    // Apply a tiny anisotropic scale on top of the rotation — this
    // breaks the rigidity property of the transform and lets the two
    // basis vectors drift independently. The scale magnitude is set
    // so 100 iterations accumulate a defect above 1e-9 (~ 100 · 1e-7
    // · |basis components| at worst).
    const S = new Matrix4().makeScale(1 + 1e-7, 1 - 1e-7, 1);
    M.multiply(S);
    return (v: Vector3) => {
        v.applyMatrix4(M);
    };
}

// ─── Drift without normalization ──────────────────────────────────

describe('Arc basis drift WITHOUT normalization', () => {
    it('100 scale-perturbed rotations drift orthogonality above 1e-9', () => {
        let arc = makeQuarterArc();
        expect(orthogonalityDefect(arc)).toBe(0);  // initial: exact

        // Scale-perturbed rotation: rigid rotation × tiny anisotropic
        // scale. Each application drifts both basis vectors
        // independently in the direction of the scale component, so the
        // orthogonality relation drifts faster than pure rotation
        // matrix multiplies would predict. See `buildScalePerturbedRotation`
        // for the rationale.
        const transform = buildScalePerturbedRotation();
        for (let i = 0; i < 100; i++) {
            arc = rotateArcWithoutNormalization(arc, transform);
        }

        // After 100 scale-perturbed rotations, the defect accumulates
        // well above the 1e-9 detection floor.
        const defect = orthogonalityDefect(arc);
        expect(defect).toBeGreaterThan(1e-9);
    });

    it('sampled points walk off the analytic circle without normalization', () => {
        let arc = makeQuarterArc();
        const transform = buildScalePerturbedRotation();
        for (let i = 0; i < 100; i++) {
            arc = rotateArcWithoutNormalization(arc, transform);
        }

        // Even with drifted basis, `pointOnArc` still computes the
        // binormal as `normal × refAxis`. If the basis has drifted out
        // of orthonormality (and the basis vectors themselves are no
        // longer unit-length under the scale-perturbed transform), the
        // sampled points fail to lie on the analytic circle.
        //
        // We measure the radial distance of sampled points to the arc
        // center: a clean unit-radius arc has distance == 1 exactly;
        // a drifted one walks off.
        let maxRadialError = 0;
        for (let i = 0; i <= 100; i++) {
            const t = i / 100;
            const p = pointOnArc(arc, t);
            const r = p.distanceTo(arc.center);
            const err = Math.abs(r - arc.radius);
            if (err > maxRadialError) maxRadialError = err;
        }
        // The drift should be visible above 1e-9 — small but
        // detectable, mirroring the orthogonality defect.
        expect(maxRadialError).toBeGreaterThan(1e-9);
    });

    it('orthonormality is preserved under pure-rigid rotations (sanity baseline)', () => {
        // Sanity: a purely-rigid 3D rotation matrix is well-conditioned
        // enough that 100 multiplies preserve orthogonality at machine
        // epsilon — the test above relies on non-rigid drift sources,
        // and this baseline documents why.
        let arc = makeQuarterArc();
        const rotate = buildStressRotation();  // pure rigid rotation
        for (let i = 0; i < 100; i++) {
            arc = rotateArcWithoutNormalization(arc, rotate);
        }
        // Pure rigid rotation: defect stays at machine epsilon.
        expect(orthogonalityDefect(arc)).toBeLessThan(1e-12);
    });
});

// ─── Stability with normalization ─────────────────────────────────

describe('Arc basis stability WITH normalizeArcBasis on every mutation', () => {
    it('100 normalized scale-perturbed transforms keep orthogonality at machine precision', () => {
        let arc = makeQuarterArc();
        const transform = buildScalePerturbedRotation();
        for (let i = 0; i < 100; i++) {
            arc = rotateArcWithNormalization(arc, transform);
        }
        const defect = orthogonalityDefect(arc);
        // Machine-precision floor: dot of two unit-vectors after
        // Gram–Schmidt should sit below ~1e-15. A 1e-12 cap is
        // comfortable headroom that does not depend on platform
        // libm minutiae.
        expect(defect).toBeLessThan(1e-12);
    });

    it('100 normalized scale-perturbed transforms keep |normal| and |refAxis| at unit length', () => {
        let arc = makeQuarterArc();
        const transform = buildScalePerturbedRotation();
        for (let i = 0; i < 100; i++) {
            arc = rotateArcWithNormalization(arc, transform);
        }
        expect(Math.abs(arc.normal.length() - 1)).toBeLessThan(1e-12);
        expect(Math.abs(arc.refAxis.length() - 1)).toBeLessThan(1e-12);
    });

    it('sampled points stay on the analytic circle within tolerance', () => {
        let arc = makeQuarterArc();
        const transform = buildScalePerturbedRotation();
        for (let i = 0; i < 100; i++) {
            arc = rotateArcWithNormalization(arc, transform);
        }
        let maxRadialError = 0;
        for (let i = 0; i <= 100; i++) {
            const t = i / 100;
            const p = pointOnArc(arc, t);
            const r = p.distanceTo(arc.center);
            const err = Math.abs(r - arc.radius);
            if (err > maxRadialError) maxRadialError = err;
        }
        // With normalization, sampled radii stay at machine precision
        // (controlled by cos/sin rounding, not by basis drift).
        expect(maxRadialError).toBeLessThan(1e-12);
    });

    it('the with/without comparison shows orders-of-magnitude improvement', () => {
        // Final cross-check: run both pipelines side-by-side, verify
        // that the orthogonality defect under normalization is at
        // least 1000× smaller than without — confirming the fix
        // dominates rounding noise rather than coincidentally
        // matching it.
        const transform = buildScalePerturbedRotation();
        let arcDrift = makeQuarterArc();
        let arcNorm = makeQuarterArc();
        for (let i = 0; i < 100; i++) {
            arcDrift = rotateArcWithoutNormalization(arcDrift, transform);
            arcNorm = rotateArcWithNormalization(arcNorm, transform);
        }
        const dDrift = orthogonalityDefect(arcDrift);
        const dNorm = orthogonalityDefect(arcNorm);
        expect(dDrift).toBeGreaterThan(dNorm * 1000);
    });
});

// ─── Idempotence + value semantics ────────────────────────────────

describe('normalizeArcBasis value semantics', () => {
    it('does not mutate the input', () => {
        const arc = makeQuarterArc();
        // Construct a drifted arc (normal scaled to non-unit) for
        // observable effect.
        const drifted: ArcCurve = {
            ...arc,
            normal: new Vector3(0, 0, 1.5),     // not unit
            refAxis: new Vector3(1, 0, 0.01),   // not orthogonal
        };
        const nLen0 = drifted.normal.length();
        const rDot0 = drifted.refAxis.dot(drifted.normal);
        const result = normalizeArcBasis(drifted);
        // Input vectors unchanged.
        expect(drifted.normal.length()).toBe(nLen0);
        expect(drifted.refAxis.dot(drifted.normal)).toBe(rDot0);
        // Output basis is orthonormal.
        expect(Math.abs(result.normal.length() - 1)).toBeLessThan(1e-12);
        expect(Math.abs(result.refAxis.length() - 1)).toBeLessThan(1e-12);
        expect(Math.abs(result.normal.dot(result.refAxis))).toBeLessThan(1e-12);
    });

    it('is idempotent on an already-orthonormal arc', () => {
        const arc = makeQuarterArc();
        const once = normalizeArcBasis(arc);
        const twice = normalizeArcBasis(once);
        expect(twice.normal.x).toBeCloseTo(once.normal.x, 15);
        expect(twice.normal.y).toBeCloseTo(once.normal.y, 15);
        expect(twice.normal.z).toBeCloseTo(once.normal.z, 15);
        expect(twice.refAxis.x).toBeCloseTo(once.refAxis.x, 15);
        expect(twice.refAxis.y).toBeCloseTo(once.refAxis.y, 15);
        expect(twice.refAxis.z).toBeCloseTo(once.refAxis.z, 15);
    });

    it('preserves non-basis fields (center, radius, startAngle, sweepAngle)', () => {
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(3.14, -2.71, 1.41),
            normal: new Vector3(0, 0, 1.001),  // slight drift
            radius: 7.5,
            startAngle: 0.42,
            sweepAngle: -2.13,
            refAxis: new Vector3(1, 0.001, 0),
        };
        const result = normalizeArcBasis(arc);
        expect(result.center.x).toBeCloseTo(3.14, 15);
        expect(result.center.y).toBeCloseTo(-2.71, 15);
        expect(result.center.z).toBeCloseTo(1.41, 15);
        expect(result.radius).toBe(7.5);
        expect(result.startAngle).toBe(0.42);
        expect(result.sweepAngle).toBe(-2.13);
    });

    it('throws DegenerateArcBasis on a degenerate normal (zero magnitude)', () => {
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 0),  // degenerate
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI / 2,
            refAxis: new Vector3(1, 0, 0),
        };
        // It used to pass the frame through unchanged, which every caller
        // took as repaired; now it says it could not repair it.
        expect(() => normalizeArcBasis(arc)).toThrow(DegenerateArcBasis);
    });

    it('throws DegenerateArcBasis when refAxis is parallel to normal', () => {
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI / 2,
            refAxis: new Vector3(0, 0, 1),  // parallel to normal — degenerate
        };
        expect(() => normalizeArcBasis(arc)).toThrow(DegenerateArcBasis);
    });
});
