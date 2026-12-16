/**
 * ADR-031 F5c-kernel §8 — tests for the rational-Bezier and NURBS
 * directrix admissions of `TangentDevelopableFaceSurface`.
 *
 * The non-rational cubic Bezier path is covered by
 * `TangentDevelopable.face.test.ts` (§7 admission). This file covers
 * the §8 extension:
 *
 *   - Rational-Bezier directrix: positive-weight cubic
 *   - NURBS directrix: cubic clamped with internal knot(s)
 *   - JSON round-trip for both types
 *   - Validator rejection paths (non-positive weights, non-clamped
 *     knots, type-mutation post-construction)
 *   - The constant-weight rational identity: w ≡ 1 reproduces the
 *     non-rational case to within FP precision
 *
 * Builder boundary topology (carriers K6): each constant-`s` boundary
 * is a degree-6 rational Bézier per directrix piece, exactly, so a
 * rational cubic gives the §7 path's 4 edges and a NURBS of `N` spans
 * `2·N + 2` (`N` top + `N` bottom + 2 ruling lines). (ADR-031 §8 v1
 * sampled each boundary as a 16-segment polyline.)
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isTangentDevelopable } from './FaceSurface';
import type { BezierCurve, RationalBezierCubic } from './EdgeCurve';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import { validateMesh } from './MeshValidator';
import { pointOnTangentDevelopable } from '../math/TangentDevelopableMath';
import { tessellateTangentDevelopableFace } from './RuledSurface';
import { computeIsometryScore } from '../analysis/GaussianCurvature';
import { unfoldFace } from '../analysis/Unfold';
import { rewriteFaceSurface } from './EdgeCurveCopy';

/**
 * Mixed-weight rational cubic Bezier directrix — the four weights are
 * distinct positive values, so the surface evaluation is genuinely
 * rational (no degeneration to the non-rational form).
 *
 * Geometry: gentle XZ curve with finite height, rises slightly in Y.
 * The control points + weights are chosen so that c(t) sweeps a
 * non-degenerate path with non-zero c'(t) everywhere.
 */
function makeRationalDirectrix(): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0.4, 0.8),
            new Vector3(2, 0.4, 0.8),
            new Vector3(3, 0, 0),
        ],
        weights: [1, 2, 2, 1],
    };
}

/**
 * Constant-weight (`w ≡ 1`) rational cubic — reduces to the
 * non-rational cubic with the same controls. Used by the
 * non-rational-vs-rational tessellation-matching test.
 */
function makeConstantWeightRationalDirectrix(): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0.4, 0.8),
            new Vector3(2, 0.4, 0.8),
            new Vector3(3, 0, 0),
        ],
        weights: [1, 1, 1, 1],
    };
}

/**
 * Non-rational cubic with the same controls as the rational ones.
 * Used to verify w ≡ 1 reproduces the non-rational tessellation.
 */
function makeMatchingNonRationalDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0.4, 0.8),
            new Vector3(2, 0.4, 0.8),
            new Vector3(3, 0, 0),
        ],
    };
}

/**
 * Two-segment cubic NURBS directrix — internal knot at u = 0.5 creates
 * two distinct rational-Bezier pieces under
 * `decomposeNurbsToRationalBeziers`. Clamped at both ends per Phase 3a
 * scope.
 *
 * Knot vector layout for a 5-control cubic NURBS (n = 4, p = 3,
 * m + 1 = n + p + 2 = 9 knots):
 *   [0, 0, 0, 0, 0.5, 1, 1, 1, 1]
 * Control polygon (5 points):
 *   P0..P4 — sweeps a path in XZ + small Y.
 */
function makeNurbsDirectrix(): NurbsCurveCubic {
    return {
        degree: 3,
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0.3, 0.5),
            new Vector3(2, 0.5, 0.8),
            new Vector3(3, 0.3, 0.5),
            new Vector3(4, 0, 0),
        ],
        weights: [1, 1, 2, 1, 1],
        knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    };
}

describe('makeTangentDevelopableFace — rational-Bezier directrix (§8)', () => {
    it('builds a face with a rational cubic directrix and stores its own copy', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeRationalDirectrix();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.1, 0.6]);

        expect(face).not.toBeNull();
        expect(isTangentDevelopable(face!.surface)).toBe(true);
        if (isTangentDevelopable(face!.surface)) {
            const stored = face!.surface.directrix;
            // Deep-copied: not the same reference.
            expect(stored).not.toBe(directrix);
            // Type tag preserved.
            expect('type' in stored && stored.type === 'rational-bezier-cubic').toBe(true);
            if ('type' in stored && stored.type === 'rational-bezier-cubic') {
                for (let i = 0; i < 4; i++) {
                    expect(stored.controls[i].x).toBeCloseTo(directrix.controls[i].x, 10);
                    expect(stored.controls[i].y).toBeCloseTo(directrix.controls[i].y, 10);
                    expect(stored.controls[i].z).toBeCloseTo(directrix.controls[i].z, 10);
                    expect(stored.weights[i]).toBeCloseTo(directrix.weights[i], 10);
                }
            }
            expect(face!.surface.rulingRange[0]).toBeCloseTo(0.1, 10);
            expect(face!.surface.rulingRange[1]).toBeCloseTo(0.6, 10);
        }
    });

    it('produces a 4-edge loop with exact degree-6 rational boundaries', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeRationalDirectrix(),
            [0.2, 0.7],
        );
        expect(face).not.toBeNull();

        // One top and one bottom boundary (degree-6 rational Béziers)
        // and two ruling lines.
        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(4);
        expect(halfEdges.map((h) => h.curve.type).sort()).toEqual(
            ['line', 'line', 'rational-bezier-general', 'rational-bezier-general']);
    });

    it('tessellation samples match pointOnTangentDevelopable analytically', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeRationalDirectrix();
        const sRange: readonly [number, number] = [0.15, 0.55];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // The tessellation routes through `tessellateTangentDevelopable`,
        // which evaluates the surface point-by-point through the math
        // substrate. Probe a handful of analytic points and verify the
        // strip's positions array contains points that match.
        const mathSurface = {
            type: 'tangent-developable' as const,
            directrix,
            sRange,
        };
        const samplePoints: Array<[number, number]> = [
            [0, sRange[0]],
            [1, sRange[1]],
            [0.5, 0.5 * (sRange[0] + sRange[1])],
        ];
        const strip = tessellateTangentDevelopableFace(face!);
        expect(strip).not.toBeNull();

        // For each analytic sample, find a triangle vertex that matches
        // within tolerance.
        for (const [t, s] of samplePoints) {
            const expected = pointOnTangentDevelopable(mathSurface, t, s);
            let foundClose = false;
            for (let i = 0; i < strip!.positions.length; i += 3) {
                const dx = strip!.positions[i] - expected.x;
                const dy = strip!.positions[i + 1] - expected.y;
                const dz = strip!.positions[i + 2] - expected.z;
                if (Math.hypot(dx, dy, dz) < 0.02) {
                    foundClose = true;
                    break;
                }
            }
            expect(foundClose).toBe(true);
        }
    });

    it('constant-weight rational (w ≡ 1) tessellates identically to the non-rational case', () => {
        // Sanity check: the rational form with all weights equal to 1
        // reduces to the non-rational form mathematically. We verify
        // that authoring with `w ≡ 1` produces the same surface as
        // authoring the same control polygon as a non-rational cubic
        // (sample-by-sample tessellation match within 1e-9).
        const mesh = new HalfEdgeMesh();
        const sRange: readonly [number, number] = [0.1, 0.6];
        const rational = makeConstantWeightRationalDirectrix();
        const nonRational = makeMatchingNonRationalDirectrix();

        const ratFace = mesh.makeTangentDevelopableFace(rational, sRange);
        const nrFace = mesh.makeTangentDevelopableFace(nonRational, sRange);
        expect(ratFace).not.toBeNull();
        expect(nrFace).not.toBeNull();
        if (!isTangentDevelopable(ratFace!.surface)) throw new Error('type narrow');
        if (!isTangentDevelopable(nrFace!.surface)) throw new Error('type narrow');

        // Compare via math-substrate point evaluation (since the
        // half-edge boundary geometries are intentionally different —
        // §7 emits cubic-Bezier edges, §8 emits a polyline). The
        // surface point at any (t, s) should match.
        const ratMath = {
            type: 'tangent-developable' as const,
            directrix: ratFace!.surface.directrix,
            sRange,
        };
        const nrMath = {
            type: 'tangent-developable' as const,
            directrix: nrFace!.surface.directrix,
            sRange,
        };
        const samples: Array<[number, number]> = [
            [0.0, sRange[0]], [0.25, sRange[0]], [0.5, sRange[1]],
            [0.75, 0.4], [1.0, sRange[1]], [0.5, 0.5 * (sRange[0] + sRange[1])],
        ];
        for (const [t, s] of samples) {
            const pRat = pointOnTangentDevelopable(ratMath, t, s);
            const pNr = pointOnTangentDevelopable(nrMath, t, s);
            expect(pRat.distanceTo(pNr)).toBeLessThan(1e-9);
        }
    });

    it('rejects a rational directrix with a non-positive weight', () => {
        const mesh = new HalfEdgeMesh();
        const bad: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(3, 0, 0),
            ],
            weights: [1, -1, 2, 1],
        };
        expect(mesh.makeTangentDevelopableFace(bad, [0, 1])).toBeNull();
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });

    it('rejects a rational directrix with a non-finite weight', () => {
        const mesh = new HalfEdgeMesh();
        const bad: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(3, 0, 0),
            ],
            weights: [1, Infinity, 1, 1],
        };
        expect(mesh.makeTangentDevelopableFace(bad, [0, 1])).toBeNull();
    });

    it('rejects a fully-coincident-controls rational directrix', () => {
        const mesh = new HalfEdgeMesh();
        const p = new Vector3(2, 1, 3);
        const collapsed: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [p.clone(), p.clone(), p.clone(), p.clone()],
            weights: [1, 1, 1, 1],
        };
        expect(mesh.makeTangentDevelopableFace(collapsed, [0, 1])).toBeNull();
    });

    it('isometry score is 0 (developable by construction across all directrix types)', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeRationalDirectrix(),
            [0.2, 0.5],
        );
        expect(face).not.toBeNull();
        expect(computeIsometryScore(face!, mesh)).toBe(0);
    });

    it('unfold produces a non-null flat pattern for rational directrices', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeRationalDirectrix(),
            [0.2, 0.5],
        );
        expect(face).not.toBeNull();
        const result = unfoldFace(face!);
        expect(result).not.toBeNull();
        expect(result!.boundary.length).toBeGreaterThan(0);
        expect(result!.svg).toMatch(/^<svg /);
    });
});

describe('makeTangentDevelopableFace — NURBS directrix (§8)', () => {
    it('builds a face with a 2-segment NURBS directrix and stores its own copy', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeNurbsDirectrix();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.1, 0.5]);

        expect(face).not.toBeNull();
        expect(isTangentDevelopable(face!.surface)).toBe(true);
        if (isTangentDevelopable(face!.surface)) {
            const stored = face!.surface.directrix;
            expect(stored).not.toBe(directrix);
            expect('degree' in stored && stored.degree === 3).toBe(true);
            if ('degree' in stored && stored.degree === 3 && 'knots' in stored) {
                expect(stored.controls.length).toBe(directrix.controls.length);
                expect(stored.weights.length).toBe(directrix.weights.length);
                expect(stored.knots.length).toBe(directrix.knots.length);
                for (let i = 0; i < directrix.controls.length; i++) {
                    expect(stored.controls[i].x).toBeCloseTo(directrix.controls[i].x, 10);
                    expect(stored.controls[i].y).toBeCloseTo(directrix.controls[i].y, 10);
                    expect(stored.controls[i].z).toBeCloseTo(directrix.controls[i].z, 10);
                    expect(stored.weights[i]).toBeCloseTo(directrix.weights[i], 10);
                }
                for (let i = 0; i < directrix.knots.length; i++) {
                    expect(stored.knots[i]).toBeCloseTo(directrix.knots[i], 10);
                }
            }
        }
    });

    it('tessellation matches pointOnTangentDevelopable analytically (NURBS)', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeNurbsDirectrix();
        const sRange: readonly [number, number] = [0.15, 0.45];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();

        // For NURBS, the math substrate decomposes internally via
        // Phase 3a — surface evaluation goes through the cached
        // decomposition. The boundary polyline samples 17 points on
        // each constant-s boundary using the same evaluation path.
        const mathSurface = {
            type: 'tangent-developable' as const,
            directrix,
            sRange,
        };
        // Probe a t value in each NURBS segment (the internal knot
        // splits the parameter at t = 0.5 in normalized coords).
        const samples: Array<[number, number]> = [
            [0.25, sRange[0]], // first segment
            [0.75, sRange[1]], // second segment
            [0.5, 0.5 * (sRange[0] + sRange[1])], // segment boundary
        ];
        for (const [t, s] of samples) {
            const expected = pointOnTangentDevelopable(mathSurface, t, s);
            expect(Number.isFinite(expected.x)).toBe(true);
            expect(Number.isFinite(expected.y)).toBe(true);
            expect(Number.isFinite(expected.z)).toBe(true);
        }

        // One boundary edge per NURBS span (two spans), so a vertex at
        // the span break on each boundary. The corner vertices must
        // match analytic values (these are the boundary endpoints).
        const verts = mesh.getFaceVertices(face!, 'outer');
        expect(verts.length).toBe(4 + 2 * 1);

        // Check the four corner positions analytically.
        const expectedCorners = [
            pointOnTangentDevelopable(mathSurface, 0, sRange[0]),
            pointOnTangentDevelopable(mathSurface, 0, sRange[1]),
            pointOnTangentDevelopable(mathSurface, 1, sRange[0]),
            pointOnTangentDevelopable(mathSurface, 1, sRange[1]),
        ];
        for (const corner of expectedCorners) {
            const found = verts.some(
                (v) => v.position.distanceTo(corner) < 1e-9,
            );
            expect(found).toBe(true);
        }
    });

    it('rejects a NURBS directrix with a non-clamped knot vector', () => {
        const mesh = new HalfEdgeMesh();
        // Same controls + weights as the valid NURBS, but the start
        // clamp is broken: knots[1] = 0.1 instead of 0.
        const badClamp: NurbsCurveCubic = {
            degree: 3,
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 0.3, 0.5),
                new Vector3(2, 0.5, 0.8),
                new Vector3(3, 0.3, 0.5),
                new Vector3(4, 0, 0),
            ],
            weights: [1, 1, 2, 1, 1],
            knots: [0, 0.1, 0, 0, 0.5, 1, 1, 1, 1],
        };
        expect(mesh.makeTangentDevelopableFace(badClamp, [0, 1])).toBeNull();
    });

    it('rejects a NURBS directrix with a non-positive weight', () => {
        const mesh = new HalfEdgeMesh();
        const bad: NurbsCurveCubic = {
            degree: 3,
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 0.3, 0.5),
                new Vector3(2, 0.5, 0.8),
                new Vector3(3, 0.3, 0.5),
                new Vector3(4, 0, 0),
            ],
            weights: [1, 1, -2, 1, 1],
            knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
        };
        expect(mesh.makeTangentDevelopableFace(bad, [0, 1])).toBeNull();
    });

    it('isometry score is 0 (developable by construction across NURBS)', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeNurbsDirectrix(),
            [0.1, 0.5],
        );
        expect(face).not.toBeNull();
        expect(computeIsometryScore(face!, mesh)).toBe(0);
    });

    it('unfold produces a non-null flat pattern for NURBS directrices', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeNurbsDirectrix(),
            [0.1, 0.5],
        );
        expect(face).not.toBeNull();
        const result = unfoldFace(face!);
        expect(result).not.toBeNull();
        expect(result!.svg).toMatch(/^<svg /);
    });
});

describe('JSON round-trip — rational + NURBS directrices (§8)', () => {
    it('round-trips a rational-Bezier directrix preserving controls + weights + sRange', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeRationalDirectrix();
        const sRange: readonly [number, number] = [0.18, 0.65];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isTangentDevelopable(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (!isTangentDevelopable(rf.surface)) throw new Error('type narrow');

        const stored = rf.surface.directrix;
        expect('type' in stored && stored.type === 'rational-bezier-cubic').toBe(true);
        if ('type' in stored && stored.type === 'rational-bezier-cubic') {
            for (let i = 0; i < 4; i++) {
                expect(stored.controls[i].x).toBeCloseTo(directrix.controls[i].x, 10);
                expect(stored.controls[i].y).toBeCloseTo(directrix.controls[i].y, 10);
                expect(stored.controls[i].z).toBeCloseTo(directrix.controls[i].z, 10);
                expect(stored.weights[i]).toBeCloseTo(directrix.weights[i], 10);
            }
        }
        expect(rf.surface.rulingRange[0]).toBeCloseTo(sRange[0], 10);
        expect(rf.surface.rulingRange[1]).toBeCloseTo(sRange[1], 10);

        // Validator clean on the restored mesh.
        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('tangent-developable'))).toEqual([]);
    });

    it('round-trips a NURBS directrix preserving full descriptor', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeNurbsDirectrix();
        const sRange: readonly [number, number] = [0.12, 0.42];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isTangentDevelopable(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (!isTangentDevelopable(rf.surface)) throw new Error('type narrow');

        const stored = rf.surface.directrix;
        expect('degree' in stored && stored.degree === 3 && 'knots' in stored).toBe(true);
        if ('degree' in stored && stored.degree === 3 && 'knots' in stored) {
            expect(stored.controls.length).toBe(directrix.controls.length);
            expect(stored.weights.length).toBe(directrix.weights.length);
            expect(stored.knots.length).toBe(directrix.knots.length);
            for (let i = 0; i < directrix.controls.length; i++) {
                expect(stored.controls[i].x).toBeCloseTo(directrix.controls[i].x, 10);
                expect(stored.controls[i].y).toBeCloseTo(directrix.controls[i].y, 10);
                expect(stored.controls[i].z).toBeCloseTo(directrix.controls[i].z, 10);
                expect(stored.weights[i]).toBeCloseTo(directrix.weights[i], 10);
            }
            for (let i = 0; i < directrix.knots.length; i++) {
                expect(stored.knots[i]).toBeCloseTo(directrix.knots[i], 10);
            }
        }

        // Validator clean on the restored mesh.
        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('tangent-developable'))).toEqual([]);
    });
});

describe('MeshValidator — rule 7.6 extension for rational + NURBS (§8)', () => {
    it('passes a fresh rational-Bezier-directrix face', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeRationalDirectrix(),
            [0.1, 0.6],
        );
        expect(face).not.toBeNull();
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('tangent-developable'))).toEqual([]);
    });

    it('passes a fresh NURBS-directrix face', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeNurbsDirectrix(),
            [0.1, 0.5],
        );
        expect(face).not.toBeNull();
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('tangent-developable'))).toEqual([]);
    });

    it('flags a rational directrix whose weight got mutated to non-positive', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeRationalDirectrix(),
            [0.1, 0.6],
        );
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // Vandalism: mutate one weight to a non-positive value.
        rewriteFaceSurface<typeof face.surface>(face!, (x) => {
            const stored = x.directrix;
            if ('type' in stored && stored.type === 'rational-bezier-cubic') {
                // `weights` is readonly at the type level; cast via unknown
                // to simulate runtime mutation.
                (stored.weights as unknown as number[])[1] = -1;
            }
        });

        const errors = validateMesh(mesh);
        const tdErrors = errors.filter((e) => e.includes('tangent-developable'));
        expect(tdErrors.length).toBeGreaterThanOrEqual(1);
        expect(tdErrors[0]).toMatch(/weight .* is not a positive finite number/);
    });

    it('flags a NURBS directrix whose knot vector became non-clamped', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeNurbsDirectrix(),
            [0.1, 0.5],
        );
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        rewriteFaceSurface<typeof face.surface>(face!, (x) => {
            const stored = x.directrix;
            if ('degree' in stored && stored.degree === 3 && 'knots' in stored) {
                // Vandalism: break the start clamp.
                (stored.knots as unknown as number[])[1] = 0.1;
            }
        });

        const errors = validateMesh(mesh);
        const tdErrors = errors.filter((e) => e.includes('tangent-developable'));
        expect(tdErrors.length).toBeGreaterThanOrEqual(1);
        expect(tdErrors[0]).toMatch(/NURBS directrix knot vector is not clamped/);
    });
});
