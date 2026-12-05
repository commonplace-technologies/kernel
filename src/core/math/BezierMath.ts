import { Vector3 } from 'three';
import type { BezierCurve, EdgeCurve } from '../half-edge/EdgeCurve';
import { isBezier, isRationalBezier } from '../half-edge/EdgeCurve';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { TOLERANCES } from './KernelTolerances';
import { rulingTwistRatio } from './RulingTwist';
import { scaleFor } from './ScaleRelativeTolerance';
import { APPROXIMATION_REL, UNIT_ZERO } from './tolerances/basis';
import { BEZIER_DEGENERATE_CHORD_SQ_REL, BEZIER_DERIVATIVE_ZERO_REL, LANG_ROSCHEL_LADDER_RATIO, VANISHING_FLOOR } from './tolerances/math';

export type { BezierCurve };

// ─── Evaluation ─────────────────────────────────────────────────────

/**
 * Evaluate a cubic Bezier at parameter `t ∈ [0, 1]` via de Casteljau.
 *
 * Numerically stable for all `t`, including at the endpoints where
 * the polynomial form would accumulate floating-point noise on large
 * control-point magnitudes. Matches the exact corner cases:
 *   pointOnBezier(c, 0) === c.controls[0]
 *   pointOnBezier(c, 1) === c.controls[3]
 *
 * Three-level subdivision — six linear interpolations plus three
 * intermediate vector allocations. O(n²) for degree n; at n=3 the
 * total cost is 9 lerps.
 * @internal
 */
export function pointOnBezier(curve: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = curve.controls;
    // Level 1
    const a = new Vector3().lerpVectors(P0, P1, t);
    const b = new Vector3().lerpVectors(P1, P2, t);
    const c = new Vector3().lerpVectors(P2, P3, t);
    // Level 2
    const d = a.lerp(b, t); // mutates a; now holds (1-t)a + tb
    const e = b.lerp(c, t); // mutates b; now holds (1-t)b + tc
    // Level 3
    return d.lerp(e, t);
}

/**
 * Unit tangent vector at parameter `t` (direction of increasing `t`).
 *
 * The derivative of a cubic Bezier is the degree-2 Bezier with
 * control points `3·(P_{i+1} − P_i)` for `i ∈ {0, 1, 2}`. Evaluated
 * via nested lerp (quadratic de Casteljau), then normalized.
 *
 * **Degenerate case.** If the derivative magnitude is below `1e-12`
 * (e.g., `P0 === P1 === P2`), returns a zero vector — the tangent is
 * genuinely undefined at that parameter and callers should decide how
 * to handle it. `arcTangentAt` answers zero the same way for an arc
 * whose frame has collapsed (a zero-sweep arc still has a tangent).
 * @internal
 */
export function bezierTangentAt(curve: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = curve.controls;
    // Derivative control points: D_i = 3·(P_{i+1} − P_i).
    const D0 = new Vector3().subVectors(P1, P0).multiplyScalar(3);
    const D1 = new Vector3().subVectors(P2, P1).multiplyScalar(3);
    const D2 = new Vector3().subVectors(P3, P2).multiplyScalar(3);
    // Quadratic Bezier evaluation of D at t.
    const a = D0.lerp(D1, t);
    const b = D1.lerp(D2, t);
    const deriv = a.lerp(b, t);
    const len = deriv.length();
    // ADR-083: zero sentinel — guards the normalize, not a size test.
    if (len < TOLERANCES.zeroVectorLength) return deriv.setScalar(0);
    return deriv.divideScalar(len);
}

/**
 * Arc length of the entire curve via adaptive composite Simpson's
 * rule over `‖B′(t)‖`.
 *
 * Starts at 8 subintervals and doubles until the estimate converges
 * within `relTol` (default 1e-6) or the cap of 1024 subintervals is
 * hit. For cubics the integrand is smooth so convergence is typically
 * reached by 16–32 intervals; the early-exit keeps cost bounded for
 * long or strongly-curving patches.
 * @internal
 */
export function bezierLength(curve: BezierCurve, relTol: number = APPROXIMATION_REL): number {
    const speed = (t: number): number => bezierSpeed(curve, t);

    let n = 8;
    let prev = simpson(speed, 0, 1, n);
    const MAX = 1024;
    while (n < MAX) {
        n *= 2;
        const next = simpson(speed, 0, 1, n);
        // ADR-083: the 1e-20 floor is a zero sentinel for a zero-length curve.
        if (Math.abs(next - prev) <= relTol * Math.max(VANISHING_FLOOR, Math.abs(next))) {
            return next;
        }
        prev = next;
    }
    return prev;
}

/** Speed `‖B′(t)‖` — used by length integration. */
function bezierSpeed(curve: BezierCurve, t: number): number {
    const [P0, P1, P2, P3] = curve.controls;
    // Derivative control points
    const D0x = 3 * (P1.x - P0.x), D0y = 3 * (P1.y - P0.y), D0z = 3 * (P1.z - P0.z);
    const D1x = 3 * (P2.x - P1.x), D1y = 3 * (P2.y - P1.y), D1z = 3 * (P2.z - P1.z);
    const D2x = 3 * (P3.x - P2.x), D2y = 3 * (P3.y - P2.y), D2z = 3 * (P3.z - P2.z);
    // Quadratic Bezier of derivative at t (scalar-math, no allocation).
    const u = 1 - t;
    const ax = u * D0x + t * D1x, ay = u * D0y + t * D1y, az = u * D0z + t * D1z;
    const bx = u * D1x + t * D2x, by = u * D1y + t * D2y, bz = u * D1z + t * D2z;
    const dx = u * ax + t * bx, dy = u * ay + t * by, dz = u * az + t * bz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Composite Simpson's rule on `[a, b]` with `n` even subintervals. */
function simpson(f: (x: number) => number, a: number, b: number, n: number): number {
    // Ensure n is even.
    if (n % 2 !== 0) n++;
    const h = (b - a) / n;
    let sum = f(a) + f(b);
    for (let i = 1; i < n; i++) {
        const x = a + i * h;
        sum += (i % 2 === 0 ? 2 : 4) * f(x);
    }
    return (sum * h) / 3;
}

/**
 * Convenience: point at t=0.5.
 *
 * @internal
 */
export function bezierMidpoint(curve: BezierCurve): Vector3 {
    return pointOnBezier(curve, 0.5);
}

// ─── Bounding box ───────────────────────────────────────────────────

/**
 * Tight axis-aligned bounding box of the curve.
 *
 * The control-hull AABB is an over-estimate. Exact: project the curve
 * onto each world axis and find the parameter roots of the projected
 * derivative, then evaluate the curve at each root in `(0, 1)` plus
 * the endpoints. For a cubic, the projected derivative is quadratic,
 * so at most two roots per axis.
 *
 * Matches the shape of `arcBoundingBox` — both expand mesh bounds in
 * `HalfEdgeMesh.getBoundingBox` beyond what control/vertex positions
 * alone would suggest.
 * @internal
 */
export function bezierBoundingBox(
    curve: BezierCurve,
): { min: Vector3; max: Vector3 } {
    const [P0, , , P3] = curve.controls;
    const min = new Vector3(
        Math.min(P0.x, P3.x),
        Math.min(P0.y, P3.y),
        Math.min(P0.z, P3.z),
    );
    const max = new Vector3(
        Math.max(P0.x, P3.x),
        Math.max(P0.y, P3.y),
        Math.max(P0.z, P3.z),
    );

    const axes: [0, 1, 2] = [0, 1, 2];
    for (const axis of axes) {
        for (const t of criticalParameters(curve, axis)) {
            if (t <= 0 || t >= 1) continue;
            const p = pointOnBezier(curve, t);
            const v = axis === 0 ? p.x : axis === 1 ? p.y : p.z;
            if (axis === 0) { if (v < min.x) min.x = v; if (v > max.x) max.x = v; }
            else if (axis === 1) { if (v < min.y) min.y = v; if (v > max.y) max.y = v; }
            else { if (v < min.z) min.z = v; if (v > max.z) max.z = v; }
        }
    }
    return { min, max };
}

/**
 * Roots of `d/dt [B(t) · e_axis] = 0` in `(0, 1)` — parameters where
 * the curve extremizes along the given world axis. The projected
 * derivative of a cubic is quadratic: solving
 * `A·t² + 2·B·t + C = 0` with
 *   A = (P3−P0) − 3·(P2−P1)
 *   B = (P2 − 2·P1 + P0)
 *   C = (P1 − P0)
 * — all quantities are the axis-projected coordinate differences.
 * (Standard Hermite-style derivative form of a cubic Bezier.)
 */
function criticalParameters(curve: BezierCurve, axis: 0 | 1 | 2): number[] {
    const proj = (v: Vector3): number => axis === 0 ? v.x : axis === 1 ? v.y : v.z;
    const [P0, P1, P2, P3] = curve.controls;
    const p0 = proj(P0), p1 = proj(P1), p2 = proj(P2), p3 = proj(P3);

    // Control points of the derivative (quadratic in t):
    //   d/dt B(t) = 3·[(1-t)²(P1-P0) + 2(1-t)t(P2-P1) + t²(P3-P2)]
    // Dropping the 3 (sign unchanged), let D0 = P1 - P0, D1 = P2 - P1, D2 = P3 - P2.
    // We want the quadratic 0 = (1-t)²D0 + 2(1-t)t·D1 + t²·D2.
    // Expanding: (D0 - 2·D1 + D2)·t² + 2(D1 - D0)·t + D0 = 0.
    // Let A = D0 - 2·D1 + D2, B = D1 - D0, C = D0. Solve A·t² + 2·B·t + C = 0.
    const D0 = p1 - p0;
    const D1 = p2 - p1;
    const D2 = p3 - p2;
    const A = D0 - 2 * D1 + D2;
    const B = D1 - D0;
    const C = D0;

    // ADR-083 D2: A and B are coordinate differences (lengths), so "zero"
    // is relative to the control net's extent (the old 1e-14 at unit
    // extent); an exact zero still counts on a net of no extent.
    const zero = BEZIER_DERIVATIVE_ZERO_REL * scaleFor(curve.controls);
    const roots: number[] = [];
    if (Math.abs(A) < zero || A === 0) {
        // Linear: 2·B·t + C = 0.
        if (Math.abs(B) > zero) roots.push(-C / (2 * B));
        return roots;
    }
    const disc = B * B - A * C;
    if (disc < 0) return roots;
    const s = Math.sqrt(disc);
    roots.push((-B + s) / A);
    roots.push((-B - s) / A);
    return roots;
}

// ─── Tessellation ───────────────────────────────────────────────────

/**
 * Uniform-`t` sampling at `segments + 1` points, endpoints inclusive.
 *
 * @param curve - The cubic Bezier to sample.
 * @param segments - Number of intervals between samples. Must be a
 *   positive integer; values `< 1` produce zero-length intervals
 *   (`i / segments` would be `NaN` / `Infinity`).
 * @throws If `segments < 1`.
 * @internal
 */
export function tessellateBezier(curve: BezierCurve, segments: number): Vector3[] {
    if (!Number.isFinite(segments) || segments < 1) {
        throw new Error(
            `tessellateBezier: segments must be a positive integer (got ${segments})`,
        );
    }
    const points: Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
        points.push(pointOnBezier(curve, i / segments));
    }
    return points;
}

/**
 * Adaptive tessellation via recursive de Casteljau subdivision.
 *
 * Subdivide the curve in half until each sub-curve's control polygon
 * is flat enough — concretely, until the max perpendicular distance
 * from the two middle control points to the chord P0→P3 is below
 * `maxDeviation`. On flat sub-curves, emit the endpoints; glue the
 * sub-polylines together.
 *
 * This is the standard adaptive flatness test for Bezier tessellation
 * (see e.g. Farin, "Curves and Surfaces for CAGD," Ch. 5.3). It
 * produces smooth polylines that respect the chord-deviation tolerance
 * without the overshoot issues of control-hull AABB tests on
 * strongly-inflecting curves.
 *
 * Recursion depth is capped at 16 (64k segments) to bound worst-case
 * behavior on pathological inputs; reaching the cap is a bug rather
 * than a correctness concern.
 * @internal
 */
export function tessellateBezierAdaptive(
    curve: BezierCurve,
    maxDeviation: number,
): Vector3[] {
    const points: Vector3[] = [curve.controls[0].clone()];
    subdivide(curve, maxDeviation, 0, points);
    return points;
}

/** Max perpendicular distance from `P1` or `P2` to the chord `P0→P3`. */
function controlPolygonFlatness(curve: BezierCurve): number {
    const [P0, P1, P2, P3] = curve.controls;
    const chord = new Vector3().subVectors(P3, P0);
    const chordLenSq = chord.lengthSq();
    // ADR-083 D2: a chord length² is degenerate relative to the control
    // net's extent² (the old 1e-20 at unit extent).
    const extent = scaleFor(curve.controls);
    if (chordLenSq < BEZIER_DEGENERATE_CHORD_SQ_REL * extent * extent || chordLenSq === 0) {
        // Degenerate chord: fall back to control-point spread from P0.
        return Math.max(
            new Vector3().subVectors(P1, P0).length(),
            new Vector3().subVectors(P2, P0).length(),
        );
    }
    const perpDist = (Q: Vector3) => {
        const v = new Vector3().subVectors(Q, P0);
        const along = v.dot(chord) / chordLenSq;
        const proj = chord.clone().multiplyScalar(along);
        return v.sub(proj).length();
    };
    return Math.max(perpDist(P1), perpDist(P2));
}

/** Recursive helper for adaptive tessellation. Appends points to `out`. */
function subdivide(
    curve: BezierCurve,
    maxDeviation: number,
    depth: number,
    out: Vector3[],
): void {
    if (depth >= 16 || controlPolygonFlatness(curve) <= maxDeviation) {
        out.push(curve.controls[3].clone());
        return;
    }
    const [left, right] = splitBezierAtParameter(curve, 0.5);
    subdivide(left, maxDeviation, depth + 1, out);
    // Skip the shared midpoint (already pushed by the left half's final point).
    subdivideAppending(right, maxDeviation, depth + 1, out);
}

/**
 * Variant of `subdivide` that DOESN'T push an initial endpoint — the
 * midpoint already sits at the end of `out` from the left half. This
 * avoids duplicate midpoints in the output polyline.
 */
function subdivideAppending(
    curve: BezierCurve,
    maxDeviation: number,
    depth: number,
    out: Vector3[],
): void {
    if (depth >= 16 || controlPolygonFlatness(curve) <= maxDeviation) {
        out.push(curve.controls[3].clone());
        return;
    }
    const [left, right] = splitBezierAtParameter(curve, 0.5);
    subdivideAppending(left, maxDeviation, depth + 1, out);
    subdivideAppending(right, maxDeviation, depth + 1, out);
}

// ─── Split ──────────────────────────────────────────────────────────

/**
 * Split a cubic Bezier at parameter `t ∈ (0, 1)` into two cubics that
 * together represent the original curve. Uses de Casteljau subdivision.
 *
 * `left` covers `[0, t]` of the original; `right` covers `[t, 1]`. At
 * `t = 0.5` both sub-curves are exact halves.
 * @internal
 */
export function splitBezierAtParameter(
    curve: BezierCurve,
    t: number,
): [BezierCurve, BezierCurve] {
    const [P0, P1, P2, P3] = curve.controls;
    // Level 1
    const Q0 = new Vector3().lerpVectors(P0, P1, t);
    const Q1 = new Vector3().lerpVectors(P1, P2, t);
    const Q2 = new Vector3().lerpVectors(P2, P3, t);
    // Level 2
    const R0 = new Vector3().lerpVectors(Q0, Q1, t);
    const R1 = new Vector3().lerpVectors(Q1, Q2, t);
    // Level 3 (the split point itself)
    const S = new Vector3().lerpVectors(R0, R1, t);

    const left: BezierCurve = {
        type: 'bezier-cubic',
        controls: [P0.clone(), Q0, R0, S.clone()],
    };
    const right: BezierCurve = {
        type: 'bezier-cubic',
        controls: [S, R1, Q2, P3.clone()],
    };
    return [left, right];
}

// ─── Lang–Röschel developability ───────────────────────────────────

/**
 * Tolerance for the Lang–Röschel ladder check, expressed as a
 * dimensionless ratio of `|tripleProduct| / (|e_j|·|d_j|·|d_{j+1}|)`.
 * The value (`~1e-6`) is the kernel's choice for double precision;
 * Shelden's thesis gives no tolerance.
 *
 * @see plan 202 §5
 * @internal
 */
export const LANG_ROSCHEL_TOLERANCE = LANG_ROSCHEL_LADDER_RATIO;

/**
 * Minimum allowed ruling magnitude `|d_j|` in world units. Below
 * this the patch degenerates to a curve and the ladder triple
 * product collapses vacuously.
 *
 * Sourced from `TOLERANCES.minRulingMagnitude` (single source of truth
 * per ADR-041); same numeric value (`1e-9`) preserved across the
 * migration.
 * @internal
 */
export const LANG_ROSCHEL_MIN_RULING = TOLERANCES.minRulingMagnitude;

/**
 * Outcome of a Lang–Röschel ladder check.
 *
 * @internal
 */
export interface LangRoschelResult {
    ok: boolean;
    /** When `ok === false`, a short diagnostic explaining which rule failed. */
    reason?: string;
    /** Index of the failing rung when `ok === false` (0, 1, or 2). */
    rungIndex?: number;
    /** Worst-case dimensionless ratio across all rungs (always reported). */
    worstRatio?: number;
    /**
     * `rulingTwistRatio` of the pair, reported once the ladder (and, for
     * rational rails, weight proportionality) passed.
     */
    worstTwistRatio?: number;
    /**
     * When `ok === false` and the violation is weight-related, the
     * worst dimensionless weight-ratio deviation (`|k_j - k_ref| / k_ref`).
     * Always reported when the check ran on rational rails.
     */
    worstWeightDeviation?: number;
}

/**
 * Extract control points and weights from a Bezier-family curve.
 * For non-rational `BezierCurve`, returns `weights = [1, 1, 1, 1]`.
 * For `RationalBezierCubic`, returns the curve's actual weights.
 * Returns `null` for non-Bezier curves (line, arc).
 */
function getCubicBezierControlsAndWeights(curve: EdgeCurve): {
    controls: readonly [Vector3, Vector3, Vector3, Vector3];
    weights: readonly [number, number, number, number];
    isRational: boolean;
} | null {
    if (isBezier(curve)) {
        return {
            controls: curve.controls,
            weights: [1, 1, 1, 1] as const,
            isRational: false,
        };
    }
    if (isRationalBezier(curve)) {
        return {
            controls: curve.controls,
            weights: curve.weights,
            isRational: true,
        };
    }
    return null;
}

/**
 * Test whether a pair of cubic Bezier rails forms a Lang–Röschel
 * developable (1, 3) patch.
 *
 * **Accepts both non-rational and rational cubic Bezier rails**
 * (`BezierCurve` and `RationalBezierCubic`). Mixed pairs (one rail
 * non-rational, one rational) are admitted — non-rational rails are
 * treated as `w ≡ 1`.
 *
 * ## Three conditions
 *
 * **(i) Ladder.** For each rung `j ∈ {0, 1, 2}`, the four control
 * points `(P_{A,j}, P_{A,j+1}, P_{B,j}, P_{B,j+1})` are coplanar. With
 * `e_j = P_{A,j+1} − P_{A,j}` (rail A's j-th edge) and
 * `d_j = P_{B,j} − P_{A,j}` (j-th rung), this reads
 *
 *     e_j · (d_j × d_{j+1}) = 0
 *
 * checked as the dimensionless ratio
 * `|triple| / (|e_j|·|d_j|·|d_{j+1}|) ≤ tolerance`. Geometric and
 * weight-independent. Planarity of the two END quads is necessary (they
 * are the tangent planes along the end rulings). The middle quad is not
 * necessary (a tangent developable of a twisted cubic has a non-planar
 * middle quad); the kernel keeps it as its admission rule, so a pair
 * whose middle quad bends is built as `ruled` (or `tangent-developable`
 * where the chain fit finds one).
 *
 * **(ii) Weight proportionality.** The two rails' weight tuples must be
 * proportional, `w_{B,j} = k · w_{A,j}`. Also an admission rule of the
 * kernel rather than a condition of developability: with it the rational
 * blend reparametrizes to a bilinear blend of the two rational rails.
 *
 * **(iii) No ruling twist.** The ladder alone is NOT sufficient: every
 * control quad can be planar while the rulings twist. Lang & Röschel
 * (1992, eq. 5 and Theorem 1) characterize developable rational (1, n)
 * patches by `det(a, a', b, b') ≡ 0` in homogeneous coordinates, `4n − 3`
 * Bernstein-coefficient conditions of which only the two end-quad
 * planarities are part of the ladder (Shelden 2002, eq. VI.15, is their
 * (1, 2) case). `rulingTwistRatio` (in `RulingTwist.ts`) tests those
 * coefficients. (iii) alone decides developability; with (i) and (ii)
 * the test stays sound and admits no pair the kernel refused before.
 *
 * ## Degeneracy guards
 *
 * - **Zero-length rungs.** Reject when `min_j |d_j| < ε_world`
 *   (`LANG_ROSCHEL_MIN_RULING = 1e-9`).
 * - **Non-positive weights.** Reject (the rational form requires
 *   `w_j > 0`).
 * - **Singular denominator.** The proportionality check skips ratios
 *   where `w_A,j < ε`; if all four are below threshold the rail's
 *   weight tuple is degenerate.
 *
 * ## Pairing convention
 *
 * Rungs are formed by pairing the j-th control of α (railA's curve)
 * with the j-th control of β (railB's curve), using each curve's
 * natural `controls[0..3]` order. This is **independent of half-edge
 * walk direction**. The boundary topology — which half-edge is the
 * "forward" twin — is the caller's responsibility
 * (`makeDevelopableBezierFace` enforces it by constructing the
 * boundary loop so railA walks `u = 0 → 1` and railB walks
 * `u = 1 → 0` per ADR-002's ruled convention). The ladder math is on
 * the curves alone.
 *
 * @returns `{ ok: true, worstRatio, worstWeightDeviation? }` for
 *   valid pairs;
 *   `{ ok: false, reason, rungIndex?, worstRatio, worstWeightDeviation? }`
 *   for invalid.
 *
 * @see ADR-009 §4
 * @see plan 202 §1
 *   (Shelden eqs. VI.13–VI.15, the (1, 2) case)
 * @internal
 */
export function isLangRoschelDevelopable(
    railA: HalfEdge,
    railB: HalfEdge,
    tolerance: number = LANG_ROSCHEL_TOLERANCE,
): LangRoschelResult {
    const aData = getCubicBezierControlsAndWeights(railA.curve);
    if (!aData) {
        return { ok: false, reason: 'railA is not a Bezier edge' };
    }
    const bData = getCubicBezierControlsAndWeights(railB.curve);
    if (!bData) {
        return { ok: false, reason: 'railB is not a Bezier edge' };
    }
    const A = aData.controls;
    const B = bData.controls;
    const wA = aData.weights;
    const wB = bData.weights;
    const anyRational = aData.isRational || bData.isRational;

    // (ii) Weight-proportionality check — only meaningful when at
    // least one rail is rational. For all-non-rational pairs every
    // weight is 1 and the ratio is trivially 1; skip the test.
    let worstWeightDeviation = 0;
    if (anyRational) {
        // Reject non-positive weights (the rational form requires
        // strictly positive weights; zero or negative is degenerate
        // / singular).
        for (let j = 0; j < 4; j++) {
            if (!(wA[j] > 0)) {
                return {
                    ok: false,
                    reason: `railA weight at index ${j} is non-positive (${wA[j]})`,
                };
            }
            if (!(wB[j] > 0)) {
                return {
                    ok: false,
                    reason: `railB weight at index ${j} is non-positive (${wB[j]})`,
                };
            }
        }
        // Constant ratio: k_j = w_{B,j} / w_{A,j} for j = 0..3.
        // Choose the reference at j=0; check all others against it.
        const kRef = wB[0] / wA[0];
        for (let j = 0; j < 4; j++) {
            const kj = wB[j] / wA[j];
            const dev = Math.abs(kj - kRef) / kRef;
            if (dev > worstWeightDeviation) worstWeightDeviation = dev;
            if (dev > tolerance) {
                return {
                    ok: false,
                    reason:
                        `weight-proportionality violation at j=${j}: ` +
                        `k_${j} = ${kj.toExponential(3)} differs from k_0 = ` +
                        `${kRef.toExponential(3)} by ${dev.toExponential(3)} > ` +
                        `tol ${tolerance.toExponential(3)}`,
                    worstWeightDeviation,
                };
            }
        }
    }

    // (i) Ladder condition — control-point coplanarity at every rung.
    // Geometric, weight-independent.
    let worstRatio = 0;
    for (let j = 0; j < 3; j++) {
        const e = new Vector3().subVectors(A[j + 1], A[j]);
        const dj = new Vector3().subVectors(B[j], A[j]);
        const djp1 = new Vector3().subVectors(B[j + 1], A[j + 1]);

        const dMag = dj.length();
        const dp1Mag = djp1.length();
        if (dMag < LANG_ROSCHEL_MIN_RULING) {
            return {
                ok: false,
                reason: `rung ${j} ruling is degenerate (length ${dMag.toExponential(3)})`,
                rungIndex: j,
                worstRatio,
                worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
            };
        }
        if (dp1Mag < LANG_ROSCHEL_MIN_RULING) {
            return {
                ok: false,
                reason: `rung ${j + 1} ruling is degenerate (length ${dp1Mag.toExponential(3)})`,
                rungIndex: j + 1,
                worstRatio,
                worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
            };
        }

        // Triple product: e · (dj × djp1).
        const cross = new Vector3().crossVectors(dj, djp1);
        const triple = e.dot(cross);
        const eMag = e.length();
        // Dimensionless ratio. Guard against zero rail-edge length —
        // that's a separate degeneracy (collapsed rail) not a
        // Lang–Röschel violation, so accept it conditionally rather
        // than dividing by zero.
        const denom = eMag * dMag * dp1Mag;
        const ratio = denom < LANG_ROSCHEL_MIN_RULING ? 0 : Math.abs(triple) / denom;
        if (ratio > worstRatio) worstRatio = ratio;
        if (ratio > tolerance) {
            return {
                ok: false,
                reason: `rung ${j} ladder violation: ratio ${ratio.toExponential(3)} > tol ${tolerance.toExponential(3)}`,
                rungIndex: j,
                worstRatio,
                worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
            };
        }
    }

    // (iii) No ruling twist — the condition (i) and (ii) do not imply.
    const twist = rulingTwistRatio(A, B, wA, wB);
    if (!(twist <= tolerance)) {
        return {
            ok: false,
            reason: `rulings twist: twist ratio ${twist.toExponential(3)} > tol ${tolerance.toExponential(3)}`,
            worstRatio,
            worstTwistRatio: twist,
            worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
        };
    }

    return {
        ok: true,
        worstRatio,
        worstTwistRatio: twist,
        worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
    };
}

// ─── Partner-rail solvers (ADR-009 §5 / §6 D6) ─────────────────────

/**
 * Authoring intent for the "make developable" operator (ADR-009 D6).
 *
 * A `RulingFamily` is the single degree of freedom the user picks
 * after drawing one cubic Bezier rail; the solver produces the
 * partner rail that makes the (1, 3) patch Lang–Röschel-developable.
 *
 * - **Cylindrical**: every rung is the same constant offset vector.
 *   Three DoF (the offset). All rungs are parallel.
 * - **Conic**: every rung is a ray from a common apex with uniform
 *   scale. Four DoF (apex + scalar). All rungs converge to the apex.
 *
 * Both forms are exact in (1, 3) non-rational per ADR-009 §5; the
 * resulting partner satisfies the Lang–Röschel ladder by
 * construction. Tangent-developable and varying-scale-conic
 * authoring are deferred — they fall outside the (1, 3) non-rational
 * subspace.
 * @internal
 */
export type RulingFamily =
    | { kind: 'cylindrical'; offset: Vector3 }
    | { kind: 'conic'; apex: Vector3; scale: number };

/**
 * Cylindrical partner: `β(j) = α(j) + offset` for each control `j`.
 *
 * Each rung shares the same offset vector, so all four rungs are
 * parallel — the rung quad at every `j` is a parallelogram, hence
 * coplanar. Lang–Röschel ladder is satisfied identically.
 *
 * Throws if `|offset| < 1e-9` — degenerate ruling (collapses to a
 * curve, no patch).
 * @internal
 */
export function makeCylindricalPartner(
    α: BezierCurve,
    offset: Vector3,
): BezierCurve {
    if (offset.length() < LANG_ROSCHEL_MIN_RULING) {
        throw new Error(
            `makeCylindricalPartner: offset is too small (length ${offset.length().toExponential(3)} < ${LANG_ROSCHEL_MIN_RULING})`,
        );
    }
    return {
        type: 'bezier-cubic',
        controls: [
            α.controls[0].clone().add(offset),
            α.controls[1].clone().add(offset),
            α.controls[2].clone().add(offset),
            α.controls[3].clone().add(offset),
        ],
    };
}

/**
 * Conic partner: `β(j) = apex + scale·(α(j) − apex)` for each control
 * `j`. All rungs are rays from the apex with uniform scale, so the
 * rung quad at every `j` lies in the plane containing the apex and
 * the two adjacent rail-A controls — automatically coplanar.
 *
 * Throws if:
 *   - `scale === 1` (degenerate: β coincides with α, all rungs zero)
 *   - any rail-A control coincides with the apex (degenerate ray)
 *   - the resulting minimum ruling magnitude falls below
 *     `LANG_ROSCHEL_MIN_RULING`.
 * @internal
 */
export function makeConicPartner(
    α: BezierCurve,
    apex: Vector3,
    scale: number,
): BezierCurve {
    if (Math.abs(scale - 1) < UNIT_ZERO) {
        throw new Error(
            'makeConicPartner: scale ≈ 1 produces a degenerate (zero-ruling) patch — pick scale ≠ 1',
        );
    }
    const transform = (p: Vector3): Vector3 =>
        apex.clone().add(p.clone().sub(apex).multiplyScalar(scale));
    const partner: BezierCurve = {
        type: 'bezier-cubic',
        controls: [
            transform(α.controls[0]),
            transform(α.controls[1]),
            transform(α.controls[2]),
            transform(α.controls[3]),
        ],
    };
    // Verify resulting rungs aren't degenerate. The cleanest check
    // is on the worst-case rung magnitude — if any rail-A control
    // sits at (or near) the apex, that rung collapses to zero.
    for (let j = 0; j < 4; j++) {
        const ruling = new Vector3().subVectors(partner.controls[j], α.controls[j]);
        if (ruling.length() < LANG_ROSCHEL_MIN_RULING) {
            throw new Error(
                `makeConicPartner: rung ${j} is degenerate ` +
                `(rail-A control coincides with apex within ${LANG_ROSCHEL_MIN_RULING})`,
            );
        }
    }
    return partner;
}

/**
 * Dispatch a `RulingFamily` to the appropriate exact-form solver.
 * Wraps `makeCylindricalPartner` and `makeConicPartner`. Used by
 * `HalfEdgeMesh.makeDevelopableBezierFaceFromRail` and by F3b's
 * authoring tool.
 *
 * Throws on family-specific degeneracies (see each solver).
 * @internal
 */
export function makeDevelopablePartner(
    α: BezierCurve,
    family: RulingFamily,
): BezierCurve {
    switch (family.kind) {
        case 'cylindrical':
            return makeCylindricalPartner(α, family.offset);
        case 'conic':
            return makeConicPartner(α, family.apex, family.scale);
    }
}

