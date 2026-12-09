/**
 * F5b-kernel — `BezierGeneralEdgeCurve` and `RationalBezierGeneralEdgeCurve`
 * admission to the `EdgeCurve` union.
 *
 * Tests cover (per ADR-009 §11 "D2 reversal (F5b)"):
 *
 *   1. Type guards `isBezierGeneral` / `isRationalBezierGeneral` are
 *      strict — only return true for their own variant.
 *   2. JSON round-trip preserves controls + weights at every supported
 *      degree (2 / 3 / 4 / 5).
 *   3. `makeBezierGeneralEdge` / `makeRationalBezierGeneralEdge`
 *      happy-path wire-only construction.
 *   4. Validation rejection (degree 0, mismatched weights, non-positive
 *      weight, NaN coord).
 *   5. Face-split rejection (general-degree edges are wire-only at
 *      F5b-kernel admission).
 *   6. Tessellation dispatches to the math substrate and stays on the
 *      analytic curve within 1e-9.
 *   7. Twin-direction resolution — twin tessellates the same curve in
 *      reverse order.
 *   8. Identity equivalence: a cubic admitted as `BezierGeneral`
 *      tessellates identically to the same curve admitted as
 *      `BezierCurve` within 1e-9.
 *   9. Rational reduction: equal-weight `RationalBezierGeneral` agrees
 *      with non-rational `BezierGeneral` within 1e-9.
 *  10. Bounding box uses the convex hull of the control polygon.
 *
 * The math substrate itself (`BezierGeneralMath.ts`) ships its own
 * unit tests for evaluation, degree elevation, and the cubic
 * converters; this file covers ONLY the kernel-admission seam.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    LINE_CURVE,
    edgeCurveToJSON,
    edgeCurveFromJSON,
    isBezier,
    isRationalBezier,
    isBezierGeneral,
    isRationalBezierGeneral,
    isArc,
    type BezierCurve,
    type BezierGeneralEdgeCurve,
    type RationalBezierGeneralEdgeCurve,
} from './EdgeCurve';
import {
    tessellateHalfEdge,
    sampleHalfEdgeUniform,
    sampleHalfEdgeAtParameters,
} from './EdgeTessellation';
import {
    pointOnBezierGeneral,
    pointOnRationalBezierGeneral,
} from '../math/BezierGeneralMath';
import { pointOnBezier } from '../math/BezierMath';

// ─── Sample-curve factories (one per degree we test) ────────────────

function makeBezierGeneralDegree2(): BezierGeneralEdgeCurve {
    // Degree-2 (quadratic) arc-shaped curve.
    return {
        type: 'bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(2, 0, 0),
        ],
    };
}

function makeBezierGeneralDegree3(): BezierGeneralEdgeCurve {
    // Degree-3 (cubic) S-shape — identical control polygon to the cubic
    // helper below, used for the identity-equivalence test.
    return {
        type: 'bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(3, 2, 0),
            new Vector3(4, 0, 0),
        ],
    };
}

function makeBezierGeneralDegree4(): BezierGeneralEdgeCurve {
    return {
        type: 'bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 3, 0),
            new Vector3(2, -1, 0),
            new Vector3(3, 3, 0),
            new Vector3(4, 0, 0),
        ],
    };
}

function makeBezierGeneralDegree5(): BezierGeneralEdgeCurve {
    return {
        type: 'bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(2, -2, 1),
            new Vector3(3, 3, -1),
            new Vector3(4, 1, 1),
            new Vector3(5, 0, 0),
        ],
    };
}

function makeRationalBezierGeneralDegree4(): RationalBezierGeneralEdgeCurve {
    return {
        type: 'rational-bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 3, 0),
            new Vector3(2, -1, 0),
            new Vector3(3, 3, 0),
            new Vector3(4, 0, 0),
        ],
        weights: [1, 2, 0.5, 3, 1],
    };
}

// ────────────────────────────────────────────────────────────────────

describe('EdgeCurve — F5b-kernel admission (BezierGeneral + RationalBezierGeneral)', () => {
    describe('type guards', () => {
        it('isBezierGeneral / isRationalBezierGeneral are strict', () => {
            const bg = makeBezierGeneralDegree3();
            const rbg = makeRationalBezierGeneralDegree4();
            const cubic: BezierCurve = {
                type: 'bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
            };
            // The general types only register as their own variant.
            expect(isBezierGeneral(bg)).toBe(true);
            expect(isRationalBezierGeneral(bg)).toBe(false);
            expect(isBezier(bg)).toBe(false);
            expect(isRationalBezier(bg)).toBe(false);
            expect(isArc(bg)).toBe(false);

            expect(isRationalBezierGeneral(rbg)).toBe(true);
            expect(isBezierGeneral(rbg)).toBe(false);
            expect(isRationalBezier(rbg)).toBe(false);

            // A cubic curve admitted as the cubic variant is NOT a
            // bezier-general — strict tags.
            expect(isBezierGeneral(cubic)).toBe(false);
            expect(isBezier(cubic)).toBe(true);

            // Sanity on other variants.
            expect(isBezierGeneral(LINE_CURVE)).toBe(false);
            expect(isRationalBezierGeneral(LINE_CURVE)).toBe(false);
        });
    });

    describe('JSON round-trip', () => {
        it('preserves a degree-2 bezier-general exactly', () => {
            const curve = makeBezierGeneralDegree2();
            const json = edgeCurveToJSON(curve);
            expect(json.type).toBe('bezier-general');
            const back = edgeCurveFromJSON(json);
            if (!isBezierGeneral(back)) throw new Error('type narrow failed');
            expect(back.controls.length).toBe(3);
            for (let i = 0; i < 3; i++) {
                expect(back.controls[i].distanceTo(curve.controls[i]))
                    .toBeLessThan(1e-10);
            }
        });

        it('preserves a degree-5 bezier-general exactly', () => {
            const curve = makeBezierGeneralDegree5();
            const json = edgeCurveToJSON(curve);
            const back = edgeCurveFromJSON(json);
            if (!isBezierGeneral(back)) throw new Error('type narrow failed');
            expect(back.controls.length).toBe(6);
            for (let i = 0; i < 6; i++) {
                expect(back.controls[i].distanceTo(curve.controls[i]))
                    .toBeLessThan(1e-10);
            }
        });

        it('preserves a degree-4 rational-bezier-general exactly (controls + weights)', () => {
            const curve = makeRationalBezierGeneralDegree4();
            const json = edgeCurveToJSON(curve);
            expect(json.type).toBe('rational-bezier-general');
            const back = edgeCurveFromJSON(json);
            if (!isRationalBezierGeneral(back)) {
                throw new Error('type narrow failed');
            }
            expect(back.controls.length).toBe(5);
            expect(back.weights.length).toBe(5);
            for (let i = 0; i < 5; i++) {
                expect(back.controls[i].distanceTo(curve.controls[i]))
                    .toBeLessThan(1e-10);
                expect(back.weights[i]).toBeCloseTo(curve.weights[i], 12);
            }
        });
    });

    describe('makeBezierGeneralEdge', () => {
        it('creates a wire edge carrying the curve (degree 2)', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(2, 0, 0));
            const curve = makeBezierGeneralDegree2();
            const he = mesh.makeBezierGeneralEdge(v1, v2, curve);
            expect(he.curve).toBe(curve);
            expect(he.face).toBeNull();
            expect(he.twin).toBeTruthy();
            expect(he.twin!.curve).toBe(curve);
            expect(he.twin!.face).toBeNull();
        });

        it('creates wire edges at degree 3, 4, 5', () => {
            for (const factory of [
                makeBezierGeneralDegree3,
                makeBezierGeneralDegree4,
                makeBezierGeneralDegree5,
            ]) {
                const curve = factory();
                const last = curve.controls[curve.controls.length - 1];
                const mesh = new HalfEdgeMesh();
                const v1 = mesh.addVertex(new Vector3(0, 0, 0));
                const v2 = mesh.addVertex(last.clone());
                const he = mesh.makeBezierGeneralEdge(v1, v2, curve);
                expect(he.curve).toBe(curve);
                expect(isBezierGeneral(he.curve)).toBe(true);
            }
        });

        it('is idempotent when called twice on the same vertex pair', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const curve = makeBezierGeneralDegree3();
            const first = mesh.makeBezierGeneralEdge(v1, v2, curve);
            const second = mesh.makeBezierGeneralEdge(v1, v2, curve);
            expect(second).toBe(first);
        });

        it('rejects face-splitting (v1 and v2 share a face)', () => {
            const mesh = new HalfEdgeMesh();
            // Build a closed quad face so v1 and v3 share it.
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0)).vertex;
            const v3 = mesh.makeEdgeVertex(v2, new Vector3(2, 2, 0)).vertex;
            const v4 = mesh.makeEdgeVertex(v3, new Vector3(0, 2, 0)).vertex;
            mesh.makeFaceEdge(v4, v1);
            const curve = makeBezierGeneralDegree3();
            expect(
                () => mesh.makeBezierGeneralEdge(v1, v3, curve),
            ).toThrowError(/does not run between the two points/);
        });
    });

    describe('makeRationalBezierGeneralEdge', () => {
        it('creates a wire edge carrying a degree-4 rational curve', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const curve = makeRationalBezierGeneralDegree4();
            const he = mesh.makeRationalBezierGeneralEdge(v1, v2, curve);
            expect(he.curve).toBe(curve);
            expect(he.face).toBeNull();
            expect(he.twin).toBeTruthy();
            expect(he.twin!.curve).toBe(curve);
        });

        it('rejects face-splitting', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0)).vertex;
            const v3 = mesh.makeEdgeVertex(v2, new Vector3(2, 2, 0)).vertex;
            const v4 = mesh.makeEdgeVertex(v3, new Vector3(0, 2, 0)).vertex;
            mesh.makeFaceEdge(v4, v1);
            const curve = makeRationalBezierGeneralDegree4();
            expect(
                () => mesh.makeRationalBezierGeneralEdge(v1, v3, curve),
            ).toThrowError(/does not run between the two points/);
        });
    });

    describe('validation', () => {
        it('rejects degree-0 (controls.length < 2)', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const bad: BezierGeneralEdgeCurve = {
                type: 'bezier-general',
                controls: [new Vector3(0, 0, 0)],
            };
            expect(
                () => mesh.makeBezierGeneralEdge(v1, v2, bad),
            ).toThrowError(/degree must be ≥ 1|controls.length must be ≥ 2/);
        });

        it('rejects mismatched weights length on rational variant', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const bad: RationalBezierGeneralEdgeCurve = {
                type: 'rational-bezier-general',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 1, 0),
                    new Vector3(2, 0, 0),
                ],
                weights: [1, 1], // mismatched
            };
            expect(
                () => mesh.makeRationalBezierGeneralEdge(v1, v2, bad),
            ).toThrowError(/weights.length.*must equal.*controls.length/);
        });

        it('rejects non-positive weight on rational variant', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const bad: RationalBezierGeneralEdgeCurve = {
                type: 'rational-bezier-general',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 1, 0),
                    new Vector3(2, 0, 0),
                ],
                weights: [1, 0, 1],
            };
            expect(
                () => mesh.makeRationalBezierGeneralEdge(v1, v2, bad),
            ).toThrowError(/weight.*must be strictly positive/);
        });

        it('rejects NaN coordinate on a control point', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const bad: BezierGeneralEdgeCurve = {
                type: 'bezier-general',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(NaN, 1, 0),
                    new Vector3(2, 0, 0),
                ],
            };
            expect(
                () => mesh.makeBezierGeneralEdge(v1, v2, bad),
            ).toThrowError(/non-finite coordinate/);
        });
    });

    describe('tessellation dispatch', () => {
        it('tessellateHalfEdge stays on the analytic curve (degree 4 non-rational)', () => {
            const mesh = new HalfEdgeMesh();
            const curve = makeBezierGeneralDegree4();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const he = mesh.makeBezierGeneralEdge(v1, v2, curve);
            const samples = tessellateHalfEdge(he);
            expect(samples.length).toBeGreaterThan(2);
            // First / last samples snap to topology.
            expect(samples[0].distanceTo(v1.position)).toBeLessThan(1e-9);
            expect(samples[samples.length - 1].distanceTo(v2.position))
                .toBeLessThan(1e-9);
            // Each interior sample lies on the analytic curve at the
            // corresponding uniform-t parameter (the tessellator uses
            // uniform-t for general-degree).
            const N = samples.length - 1;
            for (let i = 1; i < N; i++) {
                const t = i / N;
                const analytic = pointOnBezierGeneral(curve, t);
                expect(samples[i].distanceTo(analytic)).toBeLessThan(1e-9);
            }
        });

        it('tessellateHalfEdge stays on the analytic curve (degree 4 rational)', () => {
            const mesh = new HalfEdgeMesh();
            const curve = makeRationalBezierGeneralDegree4();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const he = mesh.makeRationalBezierGeneralEdge(v1, v2, curve);
            const samples = tessellateHalfEdge(he);
            expect(samples.length).toBeGreaterThan(2);
            expect(samples[0].distanceTo(v1.position)).toBeLessThan(1e-9);
            expect(samples[samples.length - 1].distanceTo(v2.position))
                .toBeLessThan(1e-9);
            const N = samples.length - 1;
            for (let i = 1; i < N; i++) {
                const t = i / N;
                const analytic = pointOnRationalBezierGeneral(curve, t);
                expect(samples[i].distanceTo(analytic)).toBeLessThan(1e-9);
            }
        });

        it('sampleHalfEdgeUniform produces N evenly-spaced curve samples', () => {
            const mesh = new HalfEdgeMesh();
            const curve = makeBezierGeneralDegree5();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(5, 0, 0));
            const he = mesh.makeBezierGeneralEdge(v1, v2, curve);
            const samples = sampleHalfEdgeUniform(he, 8);
            expect(samples.length).toBe(8);
            expect(samples[0].distanceTo(v1.position)).toBeLessThan(1e-9);
            expect(samples[7].distanceTo(v2.position)).toBeLessThan(1e-9);
            // Interior samples lie on the curve.
            for (let i = 1; i < 7; i++) {
                const t = i / 7;
                const analytic = pointOnBezierGeneral(curve, t);
                expect(samples[i].distanceTo(analytic)).toBeLessThan(1e-9);
            }
        });

        it('sampleHalfEdgeAtParameters honors arbitrary parameter arrays', () => {
            const mesh = new HalfEdgeMesh();
            const curve = makeBezierGeneralDegree3();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const he = mesh.makeBezierGeneralEdge(v1, v2, curve);
            const params = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
            const out = sampleHalfEdgeAtParameters(he, params);
            expect(out.length).toBe(7);
            // Endpoint snap.
            expect(out[0].distanceTo(v1.position)).toBeLessThan(1e-9);
            expect(out[6].distanceTo(v2.position)).toBeLessThan(1e-9);
            // Interior values match the analytic curve.
            for (let i = 1; i < 6; i++) {
                const analytic = pointOnBezierGeneral(curve, params[i]);
                expect(out[i].distanceTo(analytic)).toBeLessThan(1e-9);
            }
        });
    });

    describe('twin-direction resolution', () => {
        it('twin walks the same general-degree curve in reverse order', () => {
            const mesh = new HalfEdgeMesh();
            const curve = makeBezierGeneralDegree4();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const he = mesh.makeBezierGeneralEdge(v1, v2, curve);
            const forward = tessellateHalfEdge(he);
            const reverse = tessellateHalfEdge(he.twin!);
            expect(forward.length).toBe(reverse.length);
            for (let i = 0; i < forward.length; i++) {
                const f = forward[i];
                const r = reverse[forward.length - 1 - i];
                expect(f.distanceTo(r)).toBeLessThan(1e-6);
            }
        });

        it('twin walks the same rational general-degree curve in reverse', () => {
            const mesh = new HalfEdgeMesh();
            const curve = makeRationalBezierGeneralDegree4();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const he = mesh.makeRationalBezierGeneralEdge(v1, v2, curve);
            const forward = tessellateHalfEdge(he);
            const reverse = tessellateHalfEdge(he.twin!);
            expect(forward.length).toBe(reverse.length);
            for (let i = 0; i < forward.length; i++) {
                expect(
                    forward[i].distanceTo(reverse[forward.length - 1 - i]),
                ).toBeLessThan(1e-6);
            }
        });
    });

    describe('identity equivalence with cubic admission', () => {
        it('cubic admitted as bezier-general matches cubic admitted as bezier-cubic within 1e-9', () => {
            // Same control polygon (P0..P3) — once as BezierGeneral with 4
            // controls (degree 3), once as BezierCurve. They must
            // tessellate to bit-identical points modulo float noise.
            const controls: [Vector3, Vector3, Vector3, Vector3] = [
                new Vector3(0, 0, 0),
                new Vector3(1, 2, 0),
                new Vector3(3, 2, 0),
                new Vector3(4, 0, 0),
            ];
            const general: BezierGeneralEdgeCurve = {
                type: 'bezier-general',
                controls: controls.map((c) => c.clone()),
            };
            const cubic: BezierCurve = {
                type: 'bezier-cubic',
                controls: [
                    controls[0].clone(),
                    controls[1].clone(),
                    controls[2].clone(),
                    controls[3].clone(),
                ],
            };

            const meshA = new HalfEdgeMesh();
            const a1 = meshA.addVertex(new Vector3(0, 0, 0));
            const a2 = meshA.addVertex(new Vector3(4, 0, 0));
            const heGeneral = meshA.makeBezierGeneralEdge(a1, a2, general);

            const meshB = new HalfEdgeMesh();
            const b1 = meshB.addVertex(new Vector3(0, 0, 0));
            const b2 = meshB.addVertex(new Vector3(4, 0, 0));
            const heCubic = meshB.makeBezierEdge(b1, b2, cubic);

            // Compare uniform-t samples on both edges at matching `u`.
            const N = 12;
            const samplesGeneral = sampleHalfEdgeUniform(heGeneral, N);
            const samplesCubic = sampleHalfEdgeUniform(heCubic, N);

            // Endpoints are snapped exactly in both cases.
            for (let i = 0; i < N; i++) {
                expect(samplesGeneral[i].distanceTo(samplesCubic[i]))
                    .toBeLessThan(1e-9);
            }
        });

        it('analytic cubic Bezier == analytic bezier-general at degree 3', () => {
            // Belt-and-braces: the math substrates themselves agree, so
            // it's not just the renderer/sampler quotient that cancels.
            const cubic: BezierCurve = {
                type: 'bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
            };
            const general: BezierGeneralEdgeCurve = {
                type: 'bezier-general',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
            };
            for (let i = 0; i <= 16; i++) {
                const t = i / 16;
                const a = pointOnBezier(cubic, t);
                const b = pointOnBezierGeneral(general, t);
                expect(a.distanceTo(b)).toBeLessThan(1e-9);
            }
        });
    });

    describe('rational reduction to non-rational', () => {
        it('equal-weight rational-bezier-general matches bezier-general within 1e-9', () => {
            // With all weights equal, the rational curve reduces to the
            // non-rational case. Sample both at uniform-t and verify
            // sample-by-sample agreement.
            const controls = [
                new Vector3(0, 0, 0),
                new Vector3(1, 3, 0),
                new Vector3(2, -1, 0),
                new Vector3(3, 3, 0),
                new Vector3(4, 0, 0),
            ];
            const nonRational: BezierGeneralEdgeCurve = {
                type: 'bezier-general',
                controls: controls.map((c) => c.clone()),
            };
            const rational: RationalBezierGeneralEdgeCurve = {
                type: 'rational-bezier-general',
                controls: controls.map((c) => c.clone()),
                weights: [2.7, 2.7, 2.7, 2.7, 2.7], // constant weight = identity
            };

            const meshA = new HalfEdgeMesh();
            const a1 = meshA.addVertex(new Vector3(0, 0, 0));
            const a2 = meshA.addVertex(new Vector3(4, 0, 0));
            const heA = meshA.makeBezierGeneralEdge(a1, a2, nonRational);

            const meshB = new HalfEdgeMesh();
            const b1 = meshB.addVertex(new Vector3(0, 0, 0));
            const b2 = meshB.addVertex(new Vector3(4, 0, 0));
            const heB = meshB.makeRationalBezierGeneralEdge(b1, b2, rational);

            const samplesA = sampleHalfEdgeUniform(heA, 10);
            const samplesB = sampleHalfEdgeUniform(heB, 10);
            for (let i = 0; i < 10; i++) {
                expect(samplesA[i].distanceTo(samplesB[i])).toBeLessThan(1e-9);
            }
        });
    });

    describe('bounding box', () => {
        it('expands the mesh BB to include the control hull (non-rational)', () => {
            const mesh = new HalfEdgeMesh();
            // Endpoints at (0,0,0) and (4,0,0) — degree-4 curve with a
            // y=3 peak at control point P1. The BB must include y=3.
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const curve = makeBezierGeneralDegree4();
            mesh.makeBezierGeneralEdge(v1, v2, curve);
            const bb = mesh.getBoundingBox();
            expect(bb).not.toBeNull();
            expect(bb!.max.y).toBeGreaterThanOrEqual(3 - 1e-12);
            // ymin should pick up the y=-1 control too.
            expect(bb!.min.y).toBeLessThanOrEqual(-1 + 1e-12);
        });

        it('expands the mesh BB to include the control hull (rational)', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 0, 0));
            const curve = makeRationalBezierGeneralDegree4();
            mesh.makeRationalBezierGeneralEdge(v1, v2, curve);
            const bb = mesh.getBoundingBox();
            expect(bb).not.toBeNull();
            expect(bb!.max.y).toBeGreaterThanOrEqual(3 - 1e-12);
            expect(bb!.min.y).toBeLessThanOrEqual(-1 + 1e-12);
        });
    });
});
