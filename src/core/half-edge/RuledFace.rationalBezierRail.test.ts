/**
 * F5a Phase 2b — rational Bezier rails on `ruled` faces.
 *
 * Phase 2a admitted rational cubic Bezier to the `EdgeCurve` union
 * and wired curve-agnostic dispatch through `tessellateHalfEdge`,
 * `sampleHalfEdgeUniform`, `sampleHalfEdgeAtParameters`, and
 * `HalfEdgeMesh.sampleHalfEdgeAtParameter`. Together with the
 * existing `loftBetweenEdges` (which accepts any boundary half-edge
 * as a rail without type-checking the curve), this makes
 * **rational-Bezier-railed `ruled` faces a zero-code-change
 * capability** — the dispatch already handles every sampling
 * operation the kernel performs on a ruled face.
 *
 * This test file confirms the capability and prevents regression.
 *
 * Note on scope: Phase 2b at the `ruled` level is shown to work
 * here. Phase 2b at the `developable-bezier` level (admitting
 * rational rails to the Lang–Röschel-constrained kind) shipped
 * separately on 2026-05-11 — see
 * `DevelopableBezier.rationalRail.test.ts` and the Shelden
 * VI.13–VI.15 distillation in ADR-009's "F5a. Rational Bezier
 * rails" section.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isRationalBezier, type RationalBezierCubic } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';

/**
 * Hand-crafted rational cubic Bezier for a quarter-circle arc of
 * radius `r` in the XY plane. (Identical to the conic helper that
 * lands in Phase 2c; redefined here so this probe test doesn't
 * depend on a not-yet-merged PR.)
 */
function quarterArcCurve(r: number, zOffset = 0): RationalBezierCubic {
    // Phase 2c construction: quadratic → cubic degree elevation.
    const halfSweep = Math.PI / 4;
    const cosHalf = Math.cos(halfSweep);
    const P0 = new Vector3(r, 0, zOffset);
    const T = new Vector3(r, r * Math.tan(halfSweep), zOffset);
    const P2 = new Vector3(0, r, zOffset);
    // Degree elevate (cubic Bezier from quadratic):
    //   R'_0 = (P0, 1)
    //   R'_1 = (1/3)·(P0, 1) + (2/3)·(cosHalf·T, cosHalf)
    //   R'_2 = (2/3)·(cosHalf·T, cosHalf) + (1/3)·(P2, 1)
    //   R'_3 = (P2, 1)
    const w0 = 1, w1 = cosHalf, w2 = 1;
    const H0 = [P0.x * w0, P0.y * w0, P0.z * w0, w0] as const;
    const H1 = [T.x * w1,  T.y * w1,  T.z * w1,  w1] as const;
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

describe('F5a Phase 2b probe — rational Bezier rails on ruled faces', () => {
    it('makeRationalBezierEdge produces valid wire edges', () => {
        const mesh = new HalfEdgeMesh();
        const arc = quarterArcCurve(5);
        // Endpoints of the arc.
        const v1 = mesh.addVertex(arc.controls[0].clone());
        const v2 = mesh.addVertex(arc.controls[3].clone());
        const he = mesh.makeRationalBezierEdge(v1, v2, arc);
        expect(isRationalBezier(he.curve)).toBe(true);
        expect(he.face).toBeNull();
        expect(he.twin?.face).toBeNull();
        // Tessellation traces a circular arc.
        const samples = tessellateHalfEdge(he, 0.01);
        for (const p of samples) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(Math.abs(r - 5)).toBeLessThan(1e-6);
        }
    });

    it('loftBetweenEdges between two rational-Bezier rails produces a valid ruled face (Phase 2b)', () => {
        // Build the bottom rail: a quarter-circle in the XY plane,
        // radius 5, sweep π/2.
        const mesh = new HalfEdgeMesh();
        const bottomArc = quarterArcCurve(5);
        const v1 = mesh.addVertex(bottomArc.controls[0].clone());
        const v2 = mesh.addVertex(bottomArc.controls[3].clone());
        const bottomHE = mesh.makeRationalBezierEdge(v1, v2, bottomArc);

        // Build the top rail: same quarter-circle translated up by 3.
        const topArc = quarterArcCurve(5, 3); // translated up by z=3
        const v3 = mesh.addVertex(topArc.controls[0].clone());
        const v4 = mesh.addVertex(topArc.controls[3].clone());
        const topHE = mesh.makeRationalBezierEdge(v3, v4, topArc);

        // Loft between the two boundary half-edges.
        const face = mesh.loftBetweenEdges(bottomHE, topHE);
        expect(face).toBeTruthy();
        expect(face!.surface.kind).toBe('ruled');

        // The face's rails carry rational Bezier curves.
        if (face!.surface.kind !== 'ruled') throw new Error('type narrow');
        expect(isRationalBezier(face!.surface.railA.curve)).toBe(true);
        expect(isRationalBezier(face!.surface.railB.curve)).toBe(true);

        // Validator clean.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('tessellateHalfEdge on the loft\'s rail traces the original circular arc', () => {
        const mesh = new HalfEdgeMesh();
        const bottomArc = quarterArcCurve(5);
        const v1 = mesh.addVertex(bottomArc.controls[0].clone());
        const v2 = mesh.addVertex(bottomArc.controls[3].clone());
        const bottomHE = mesh.makeRationalBezierEdge(v1, v2, bottomArc);
        const topArc = quarterArcCurve(5, 3);
        const v3 = mesh.addVertex(topArc.controls[0].clone());
        const v4 = mesh.addVertex(topArc.controls[3].clone());
        const topHE = mesh.makeRationalBezierEdge(v3, v4, topArc);
        const face = mesh.loftBetweenEdges(bottomHE, topHE);
        if (!face || face.surface.kind !== 'ruled') throw new Error('expected ruled face');

        // The bottom rail's tessellation should trace the analytic
        // circle of radius 5 at z=0.
        const bottomSamples = tessellateHalfEdge(face.surface.railA, 0.01);
        for (const p of bottomSamples) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(Math.abs(r - 5)).toBeLessThan(1e-6);
            expect(Math.abs(p.z)).toBeLessThan(1e-9);
        }
        // The top rail's tessellation: same circle, z=3.
        const topSamples = tessellateHalfEdge(face.surface.railB, 0.01);
        for (const p of topSamples) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(Math.abs(r - 5)).toBeLessThan(1e-6);
            expect(Math.abs(p.z - 3)).toBeLessThan(1e-9);
        }
    });
});
