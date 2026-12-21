/**
 * ADR-009 F5a Phase 2b — rational Bezier rails on
 * `developable-bezier` faces.
 *
 * Phase 2a admitted rational cubic Bezier to the `EdgeCurve` union
 * with curve-agnostic dispatch through `tessellateHalfEdge` and the
 * sampling helpers. Phase 2b (ruled slice) shipped
 * `loftBetweenEdges` between two rational-Bezier rails as a
 * zero-code-change capability.
 *
 * This file covers the **`developable-bezier` slice** of Phase 2b:
 * admitting rational rails to the Lang–Röschel-constrained face
 * kind. The generalization is two-part (after Shelden's distillation of
 * eq. VI.13 for (1, 2) patches, p. 184):
 *
 *   (i) Ladder coplanarity at every rung — geometric, weight-
 *       independent. Identical to the non-rational F2 check.
 *   (ii) Weight-proportionality — the two rails' weight tuples must
 *        be proportional: `w_{B,j} = k · w_{A,j}` for some constant
 *        `k > 0`. For non-rational rails the test collapses
 *        (every weight is 1, k = 1 trivially).
 *
 * @see packages/kernel/src/core/math/BezierMath.ts — `isLangRoschelDevelopable`
 * @see ADR-009 §4 + Phase 2b
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isDevelopableBezier } from './FaceSurface';
import type { BezierCurve, RationalBezierCubic } from './EdgeCurve';
import { isLangRoschelDevelopable } from '../math/BezierMath';
import { tessellateHalfEdge } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';

/**
 * Build a hand-crafted rational cubic Bezier for a quarter-circle of
 * radius `r` in the XY plane, optionally translated by `(0, 0, z)`.
 *
 * Construction mirrors the `quarterArcCurve` helper in
 * `RuledFace.rationalBezierRail.test.ts` — quadratic rational form
 * `(1, cos(π/4), 1)` for a 90° arc, degree-elevated to cubic. This
 * is the exact circle/conic representation per Piegl & Tiller §1.4.
 */
function quarterArcRationalCurve(r: number, zOffset = 0): RationalBezierCubic {
    const halfSweep = Math.PI / 4;
    const cosHalf = Math.cos(halfSweep);
    const P0 = new Vector3(r, 0, zOffset);
    const T = new Vector3(r, r * Math.tan(halfSweep), zOffset);
    const P2 = new Vector3(0, r, zOffset);
    const w0 = 1;
    const w1 = cosHalf;
    const w2 = 1;
    const H0 = [P0.x * w0, P0.y * w0, P0.z * w0, w0] as const;
    const H1 = [T.x * w1, T.y * w1, T.z * w1, w1] as const;
    const H2 = [P2.x * w2, P2.y * w2, P2.z * w2, w2] as const;
    const lerp = (A: readonly number[], B: readonly number[], t: number) => [
        (1 - t) * A[0] + t * B[0],
        (1 - t) * A[1] + t * B[1],
        (1 - t) * A[2] + t * B[2],
        (1 - t) * A[3] + t * B[3],
    ];
    const R0 = H0;
    const R1 = lerp(H0, H1, 2 / 3);
    const R2 = lerp(H1, H2, 1 / 3);
    const R3 = H2;
    const project = (R: readonly number[]) => ({
        P: new Vector3(R[0] / R[3], R[1] / R[3], R[2] / R[3]),
        w: R[3],
    });
    const c0 = project(R0);
    const c1 = project(R1);
    const c2 = project(R2);
    const c3 = project(R3);
    return {
        type: 'rational-bezier-cubic',
        controls: [c0.P, c1.P, c2.P, c3.P],
        weights: [c0.w, c1.w, c2.w, c3.w],
    };
}

/**
 * Translate a rational Bezier curve by a constant 3D offset.
 * Preserves the weight tuple exactly — partner shares the same
 * weight ratio as the source (k = 1 if both inputs are rational
 * with identical weights). Cylindrical analog of the non-rational
 * `makeCylindricalPartner` helper.
 */
function translateRational(
    curve: RationalBezierCubic,
    offset: Vector3,
): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            curve.controls[0].clone().add(offset),
            curve.controls[1].clone().add(offset),
            curve.controls[2].clone().add(offset),
            curve.controls[3].clone().add(offset),
        ],
        weights: [...curve.weights] as RationalBezierCubic['weights'],
    };
}

/**
 * Build a rational Bezier with weights scaled by a constant factor
 * `k`. The control points are unchanged — only the weights are
 * multiplied. This produces a curve with the IDENTICAL image in 3D
 * space (scaling all weights by a constant is a parameter-preserving
 * change of homogeneous representation), so geometry stays the same
 * but the weight ratio against the source is exactly `k`.
 */
function scaleWeights(
    curve: RationalBezierCubic,
    k: number,
): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
        weights: [
            curve.weights[0] * k,
            curve.weights[1] * k,
            curve.weights[2] * k,
            curve.weights[3] * k,
        ],
    };
}

/**
 * Build a non-rational cubic Bezier with the same control points as
 * a rational input, ignoring the weights. Used for the identity-
 * reduction test (non-rational pair vs equal-weight rational pair).
 */
function dropWeights(curve: RationalBezierCubic): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
    };
}

/**
 * Build a mesh with two parallel rational Bezier wire edges. The two
 * rails do not share a face yet — `makeDevelopableBezierFace` will
 * close the loop with two straight rulings and create the face.
 *
 * railA goes (P0 → P3) of curveA; railB goes (P3 → P0) of curveB so
 * the boundary loop walks CCW with the developable-bezier convention
 * (railA u=0→1, railB u=1→0). See ADR-002 / ADR-009.
 */
function makeRationalRailMesh(
    curveA: RationalBezierCubic,
    curveB: RationalBezierCubic,
) {
    const mesh = new HalfEdgeMesh();
    const va0 = mesh.addVertex(curveA.controls[0].clone());
    const va3 = mesh.addVertex(curveA.controls[3].clone());
    const railA = mesh.makeRationalBezierEdge(va0, va3, curveA);
    const vb0 = mesh.addVertex(curveB.controls[3].clone());
    const vb3 = mesh.addVertex(curveB.controls[0].clone());
    const railB = mesh.makeRationalBezierEdge(vb0, vb3, curveB);
    return { mesh, railA, railB };
}

// ─── isLangRoschelDevelopable on rational rails ─────────────────────

describe('isLangRoschelDevelopable on rational rails', () => {
    it('accepts a cylindrical rational pair (equal weights, translated controls)', () => {
        // Two quarter-circles, one at z=0 and one at z=3. The control
        // points are translated by (0,0,3) — coplanar rungs (each rung
        // is a parallelogram in a vertical plane). Weights are
        // identical (k = 1 trivially).
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        const { railA, railB } = makeRationalRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(true);
        expect(result.worstRatio).toBeLessThan(1e-10);
        // Rational path — weight-deviation field is reported.
        expect(result.worstWeightDeviation).toBeDefined();
        expect(result.worstWeightDeviation!).toBeLessThan(1e-12);
    });

    it('accepts a rational pair with constant non-unit weight ratio', () => {
        // Same geometry as above; railB has weights scaled by k = 2.5.
        // Scaling all weights by a constant doesn't change the curve
        // (it's the same homogeneous representation), so geometry is
        // identical to the unit-weight cylindrical case. The ratio
        // w_{B,j} / w_{A,j} = 2.5 constant across j — VI.15 satisfied.
        const a = quarterArcRationalCurve(5, 0);
        const bGeom = translateRational(a, new Vector3(0, 0, 3));
        const b = scaleWeights(bGeom, 2.5);
        const { railA, railB } = makeRationalRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(true);
        expect(result.worstRatio).toBeLessThan(1e-10);
        expect(result.worstWeightDeviation!).toBeLessThan(1e-12);
    });

    it('rejects a rational pair with mismatched weight ratios', () => {
        // Same translated geometry, but railB's weights aren't a
        // proportional scaling of railA's. Build by perturbing one
        // weight from the cylindrical partner.
        const a = quarterArcRationalCurve(5, 0);
        const bGeom = translateRational(a, new Vector3(0, 0, 3));
        const b: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                bGeom.controls[0].clone(),
                bGeom.controls[1].clone(),
                bGeom.controls[2].clone(),
                bGeom.controls[3].clone(),
            ],
            // Perturb middle weight — breaks proportionality.
            weights: [
                bGeom.weights[0],
                bGeom.weights[1] * 1.5,
                bGeom.weights[2],
                bGeom.weights[3],
            ],
        };
        const { railA, railB } = makeRationalRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/weight-proportionality/);
        // Diagnostic reports which index failed.
        expect(result.reason).toMatch(/j=1/);
        expect(result.worstWeightDeviation).toBeDefined();
        expect(result.worstWeightDeviation!).toBeGreaterThan(0.1);
    });

    it('rejects a rational pair with non-positive weights', () => {
        const a = quarterArcRationalCurve(5, 0);
        const bGeom = translateRational(a, new Vector3(0, 0, 3));
        const b: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                bGeom.controls[0].clone(),
                bGeom.controls[1].clone(),
                bGeom.controls[2].clone(),
                bGeom.controls[3].clone(),
            ],
            weights: [
                bGeom.weights[0],
                bGeom.weights[1],
                0, // Invalid: zero weight.
                bGeom.weights[3],
            ],
        };
        const { railA, railB } = makeRationalRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/non-positive/);
    });

    it('rejects a rational pair that satisfies weight-proportionality but violates the ladder', () => {
        // Two rational arcs with identical weights but a twist in the
        // partner's control 1: pushes the rung-0 four-tuple out of
        // its plane. Weight ratio is constant (k=1), but the ladder
        // triple product is nonzero at rung 0.
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        // Move b.controls[1] off the rung-0 plane along +X.
        const bTwisted: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                b.controls[0].clone(),
                b.controls[1].clone().add(new Vector3(2, 0, 0)),
                b.controls[2].clone(),
                b.controls[3].clone(),
            ],
            weights: [...b.weights] as RationalBezierCubic['weights'],
        };
        const { railA, railB } = makeRationalRailMesh(a, bTwisted);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/rung|ladder/);
        // Weight deviation should be ~0 (the proportionality check
        // passed before the ladder check ran).
        expect(result.worstWeightDeviation!).toBeLessThan(1e-12);
    });

    it('admits a mixed pair (one non-rational, one rational with unit weights)', () => {
        // A non-rational rail and a rational rail with all weights =
        // 1. The math should treat them identically (the non-rational
        // is `w ≡ 1`).
        const a = quarterArcRationalCurve(5, 0);
        const bRational = translateRational(a, new Vector3(0, 0, 3));
        // Build the non-rational rail from the same control points
        // (this won't be a circle — non-rational can't represent an
        // arc exactly — but the ladder math is on control points only,
        // and translated controls still satisfy coplanarity).
        const aNonRational: BezierCurve = dropWeights(a);
        // Build mesh by hand because makeRationalRailMesh expects
        // both rails rational.
        const mesh = new HalfEdgeMesh();
        const va0 = mesh.addVertex(aNonRational.controls[0].clone());
        const va3 = mesh.addVertex(aNonRational.controls[3].clone());
        const railA = mesh.makeBezierEdge(va0, va3, aNonRational);
        const vb0 = mesh.addVertex(bRational.controls[3].clone());
        const vb3 = mesh.addVertex(bRational.controls[0].clone());
        const railB = mesh.makeRationalBezierEdge(vb0, vb3, bRational);
        const result = isLangRoschelDevelopable(railA, railB);
        // Mixed pair — rail A is `w ≡ 1`, rail B has all weights = w_A
        // (cos(π/4), etc). So ratio is NOT constant. Should reject.
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/weight-proportionality/);
    });

    it('identity reduction: equal-weight rational pair matches non-rational pair on the same controls', () => {
        // Two identical-weight rational rails (cylindrical translated
        // partner). The Lang–Röschel check should pass with the same
        // worstRatio as the non-rational pair built from the same
        // control points — proving the rational generalization
        // reduces to the F2 ladder check when weights collapse.
        const aR = quarterArcRationalCurve(5, 0);
        const bR = translateRational(aR, new Vector3(0, 0, 3));
        const { railA: railAR, railB: railBR } = makeRationalRailMesh(aR, bR);
        const rationalResult = isLangRoschelDevelopable(railAR, railBR);

        // Non-rational pair built from the same control positions.
        const aN: BezierCurve = dropWeights(aR);
        const bN: BezierCurve = dropWeights(bR);
        const meshN = new HalfEdgeMesh();
        const va0 = meshN.addVertex(aN.controls[0].clone());
        const va3 = meshN.addVertex(aN.controls[3].clone());
        const railAN = meshN.makeBezierEdge(va0, va3, aN);
        const vb0 = meshN.addVertex(bN.controls[3].clone());
        const vb3 = meshN.addVertex(bN.controls[0].clone());
        const railBN = meshN.makeBezierEdge(vb0, vb3, bN);
        const nonRationalResult = isLangRoschelDevelopable(railAN, railBN);

        expect(rationalResult.ok).toBe(true);
        expect(nonRationalResult.ok).toBe(true);
        // Same control geometry → same ladder ratio.
        expect(
            Math.abs((rationalResult.worstRatio ?? 0) - (nonRationalResult.worstRatio ?? 0)),
        ).toBeLessThan(1e-12);
    });
});

// ─── makeDevelopableBezierFace on rational rails ────────────────────

describe('makeDevelopableBezierFace on rational rails', () => {
    it('builds a developable-bezier face from two rational rails (equal weights)', () => {
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);

        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();
        expect(isDevelopableBezier(face!.surface)).toBe(true);
        if (isDevelopableBezier(face!.surface)) {
            expect(face!.surface.railA).toBe(railA);
            expect(face!.surface.railB).toBe(railB);
        }

        // Boundary loop: 2 rational rails + 2 line rulings.
        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(4);
        const lineCount = halfEdges.filter((h) => h.curve.type === 'line').length;
        const rationalCount = halfEdges.filter(
            (h) => h.curve.type === 'rational-bezier-cubic',
        ).length;
        expect(lineCount).toBe(2);
        expect(rationalCount).toBe(2);
    });

    it('builds a developable-bezier face from rational rails with constant non-unit weight ratio', () => {
        const a = quarterArcRationalCurve(5, 0);
        const bGeom = translateRational(a, new Vector3(0, 0, 3));
        const b = scaleWeights(bGeom, 4.7);
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);

        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();
        expect(isDevelopableBezier(face!.surface)).toBe(true);
        // Validator clean.
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('developable-bezier'))).toEqual([]);
    });

    it('rejects rational rails with mismatched weight ratios', () => {
        const a = quarterArcRationalCurve(5, 0);
        const bGeom = translateRational(a, new Vector3(0, 0, 3));
        const b: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                bGeom.controls[0].clone(),
                bGeom.controls[1].clone(),
                bGeom.controls[2].clone(),
                bGeom.controls[3].clone(),
            ],
            weights: [
                bGeom.weights[0],
                bGeom.weights[1] * 1.5,
                bGeom.weights[2],
                bGeom.weights[3],
            ],
        };
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);

        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).toBeNull();
        // Mesh is untouched — no orphan ruling edges.
        expect(mesh.faces.size).toBe(0);
    });

    it('tessellation of the rational developable-bezier face produces points on both rails', () => {
        // Build a face from two quarter-arc rails; sample each rail
        // independently via `tessellateHalfEdge` and verify the
        // points trace the analytic circles.
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);
        const face = mesh.makeDevelopableBezierFace(railA, railB);
        if (!face || !isDevelopableBezier(face.surface)) {
            throw new Error('expected developable-bezier face');
        }

        // railA is the bottom arc (z = 0).
        const railASamples = tessellateHalfEdge(face.surface.railA, 0.01);
        expect(railASamples.length).toBeGreaterThan(2);
        for (const p of railASamples) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(Math.abs(r - 5)).toBeLessThan(1e-6);
            expect(Math.abs(p.z)).toBeLessThan(1e-9);
        }
        // railB is the top arc (z = 3).
        const railBSamples = tessellateHalfEdge(face.surface.railB, 0.01);
        expect(railBSamples.length).toBeGreaterThan(2);
        for (const p of railBSamples) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(Math.abs(r - 5)).toBeLessThan(1e-6);
            expect(Math.abs(p.z - 3)).toBeLessThan(1e-9);
        }
    });
});

// ─── MeshValidator on rational rails ────────────────────────────────

describe('MeshValidator developable-bezier rule on rational rails', () => {
    it('passes for a freshly-constructed rational-rail patch', () => {
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);
        mesh.makeDevelopableBezierFace(railA, railB);

        const errors = validateMesh(mesh);
        const ladderErrors = errors.filter((e) => e.includes('developable-bezier'));
        expect(ladderErrors).toEqual([]);
    });

    it('flags a face whose rail was post-construction-swapped to break weight proportionality', () => {
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);
        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();

        // Vandalism: swap railA's `curve` field for a copy with a
        // perturbed weight. Mirrors the F2 non-rational vandalism
        // test, which moves a control point on the shared curve to
        // simulate a mid-edit topology bug or analytic-cache
        // inconsistency. Here we replace the curve reference because
        // `weights` is structurally `readonly`; the underlying
        // runtime field is still writable, but we avoid casts.
        if (railA.curve.type === 'rational-bezier-cubic') {
            const broken: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    railA.curve.controls[0],
                    railA.curve.controls[1],
                    railA.curve.controls[2],
                    railA.curve.controls[3],
                ],
                weights: [
                    railA.curve.weights[0],
                    railA.curve.weights[1] * 3,
                    railA.curve.weights[2],
                    railA.curve.weights[3],
                ],
            };
            railA.curve = broken;
            // Twin shares the same curve reference per ADR-008 / 009.
            if (railA.twin) railA.twin.curve = broken;
        }

        const errors = validateMesh(mesh);
        const ladderErrors = errors.filter((e) =>
            e.includes('Lang–Röschel') || e.includes('weight-proportionality'),
        );
        expect(ladderErrors.length).toBeGreaterThanOrEqual(1);
    });
});

// ─── Serialization round-trip ───────────────────────────────────────

describe('rational-rail developable-bezier face serialization', () => {
    it('round-trips through toJSON / fromJSON preserving the rational rails', () => {
        const a = quarterArcRationalCurve(5, 0);
        const b = translateRational(a, new Vector3(0, 0, 3));
        const { mesh, railA, railB } = makeRationalRailMesh(a, b);
        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isDevelopableBezier(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (isDevelopableBezier(rf.surface)) {
            expect(rf.surface.railA.curve.type).toBe('rational-bezier-cubic');
            expect(rf.surface.railB.curve.type).toBe('rational-bezier-cubic');
        }

        // Validator clean on the restored mesh.
        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('developable-bezier'))).toEqual([]);
    });
});
