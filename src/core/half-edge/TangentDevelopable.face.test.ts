/**
 * ADR-031 F5c-kernel — tests for the `TangentDevelopableFaceSurface`
 * variant, the `makeTangentDevelopableFace` builder, JSON round-trip,
 * tessellation dispatch, and the MeshValidator rule.
 *
 * Mirrors `DevelopableBezierFace.test.ts` structure: each describe()
 * block targets one piece of the admission slice.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isTangentDevelopable } from './FaceSurface';
import type { BezierCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import {
    pointOnTangentDevelopable,
    firstFormTangentDevelopable,
} from '../math/TangentDevelopableMath';
import { tessellateTangentDevelopableFace } from './RuledSurface';
import { computeIsometryScore } from '../analysis/GaussianCurvature';
import { isDevelopable } from '../analysis/Developability';
import { unfoldFace } from '../analysis/Unfold';
import { rewriteFaceSurface } from './EdgeCurveCopy';

/**
 * Build a non-rational cubic Bezier directrix shaped like a helix
 * projection in the XY plane (rises in Z linearly across `t`). The
 * controls are not collinear so `c'(t)` is non-degenerate everywhere
 * and `c''(t)` is non-zero — the resulting tangent-developable surface
 * is genuinely curved.
 *
 * c(t) ≈ ((cos(πt) · radius), sin(πt) · radius, t · pitch)
 *
 * The cubic Bezier is a best-fit to that helical arc; for our tests we
 * just need a non-collinear cubic with a non-zero c''(t), which any
 * "bend in the middle" cubic gives.
 */
function makeHelixDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0.3),
            new Vector3(2, 1, 0.7),
            new Vector3(3, 0, 1),
        ],
    };
}

/**
 * Simple planar-in-Y directrix for verifying corner positions analytically:
 * a curve in the XZ plane that bends upward at the center.
 */
function makePlanarDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 1),
            new Vector3(2, 0, 1),
            new Vector3(3, 0, 0),
        ],
    };
}

describe('makeTangentDevelopableFace (ADR-031 F5c-kernel)', () => {
    it('builds a face with the tangent-developable descriptor', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeHelixDirectrix();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 1.0]);

        expect(face).not.toBeNull();
        expect(isTangentDevelopable(face!.surface)).toBe(true);
        if (isTangentDevelopable(face!.surface)) {
            // The face stores its own copy of the directrix (not the
            // original object reference) so caller-side mutations don't
            // corrupt the kernel.
            expect(face!.surface.directrix).not.toBe(directrix);
            const dir = face!.surface.directrix;
            expect('type' in dir && dir.type === 'bezier-cubic').toBe(true);
            // Control positions match the input.
            for (let i = 0; i < 4; i++) {
                expect(face!.surface.directrix.controls[i].x).toBeCloseTo(directrix.controls[i].x, 10);
                expect(face!.surface.directrix.controls[i].y).toBeCloseTo(directrix.controls[i].y, 10);
                expect(face!.surface.directrix.controls[i].z).toBeCloseTo(directrix.controls[i].z, 10);
            }
            expect(face!.surface.rulingRange[0]).toBeCloseTo(0.2, 10);
            expect(face!.surface.rulingRange[1]).toBeCloseTo(1.0, 10);
        }
    });

    it('produces a 4-edge boundary loop with 2 Bezier + 2 line edges', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.1, 0.8]);
        expect(face).not.toBeNull();

        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(4);
        const lineCount = halfEdges.filter((h) => h.curve.type === 'line').length;
        const bezierCount = halfEdges.filter((h) => h.curve.type === 'bezier-cubic').length;
        expect(lineCount).toBe(2);
        expect(bezierCount).toBe(2);
    });

    it('corner vertices match c(t_i) + s_j · c\'(t_i) at all four corners', () => {
        const directrix = makePlanarDirectrix();
        const sMin = 0.1;
        const sMax = 0.5;
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(directrix, [sMin, sMax]);
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // Analytic corners via the math substrate using the same
        // directrix shape — `pointOnTangentDevelopable` evaluates the
        // surface point exactly.
        const mathSurface = {
            type: 'tangent-developable' as const,
            directrix,
            sRange: [sMin, sMax] as const,
        };
        const corner00 = pointOnTangentDevelopable(mathSurface, 0, sMin);
        const corner10 = pointOnTangentDevelopable(mathSurface, 1, sMin);
        const corner01 = pointOnTangentDevelopable(mathSurface, 0, sMax);
        const corner11 = pointOnTangentDevelopable(mathSurface, 1, sMax);

        // Collect the mesh's four vertex positions.
        const verts = mesh.getFaceVertices(face!, 'outer');
        expect(verts.length).toBe(4);
        const positions = verts.map((v) => v.position);

        // Each analytic corner must appear in the mesh boundary.
        const matches = (target: Vector3, candidates: Vector3[]): boolean => {
            return candidates.some(
                (p) => p.distanceTo(target) < 1e-9,
            );
        };
        expect(matches(corner00, positions)).toBe(true);
        expect(matches(corner10, positions)).toBe(true);
        expect(matches(corner01, positions)).toBe(true);
        expect(matches(corner11, positions)).toBe(true);
    });

    it('rejects inverted sRange (s_min >= s_max)', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeHelixDirectrix();
        // s_min > s_max
        expect(mesh.makeTangentDevelopableFace(directrix, [1.0, 0.2])).toBeNull();
        // s_min == s_max (zero-width strip — also rejected by the
        // builder's strict `s_min < s_max` check).
        expect(mesh.makeTangentDevelopableFace(directrix, [0.5, 0.5])).toBeNull();

        // Mesh untouched on rejection.
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });

    it('rejects non-finite sRange components', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeHelixDirectrix();
        expect(mesh.makeTangentDevelopableFace(directrix, [NaN, 1])).toBeNull();
        expect(mesh.makeTangentDevelopableFace(directrix, [0, Infinity])).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects a degenerate directrix with all four controls coincident', () => {
        const mesh = new HalfEdgeMesh();
        const p = new Vector3(2, 1, 0);
        const collapsed: BezierCurve = {
            type: 'bezier-cubic',
            controls: [p.clone(), p.clone(), p.clone(), p.clone()],
        };
        expect(mesh.makeTangentDevelopableFace(collapsed, [0, 1])).toBeNull();
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });

    it('rejects a directrix with a non-finite control', () => {
        const mesh = new HalfEdgeMesh();
        const bad: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(NaN, 1, 0),
                new Vector3(2, 1, 0),
                new Vector3(3, 0, 0),
            ],
        };
        expect(mesh.makeTangentDevelopableFace(bad, [0, 1])).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });
});

describe('tangent-developable tessellation', () => {
    it('produces a non-degenerate triangle grid', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();

        const strip = tessellateTangentDevelopableFace(face!);
        expect(strip).not.toBeNull();
        // Default density 16 × 4 → 16 × 4 = 64 quads = 128 tris = 384 vertex-triples.
        expect(strip!.triangleVertexCount).toBe(384);
        // Positions / normals arrays are parallel and well-formed.
        expect(strip!.positions.length).toBe(384 * 3);
        expect(strip!.normals.length).toBe(384 * 3);
        // No NaN/Infinity in the output.
        for (const v of strip!.positions) {
            expect(Number.isFinite(v)).toBe(true);
        }
        for (const n of strip!.normals) {
            expect(Number.isFinite(n)).toBe(true);
        }
    });
});

describe('tangent-developable analysis dispatch', () => {
    it('isometry score is exactly 0 (developable by construction)', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        expect(computeIsometryScore(face!, mesh)).toBe(0);
    });

    it('isDevelopable returns true', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        expect(isDevelopable(face!)).toBe(true);
    });

    it('unfold returns a non-null analytic flat pattern (dispatch)', () => {
        // An earlier change wired `unfoldFace` to dispatch on tangent-developable
        // surfaces via the math substrate's `unfoldTangentDevelopable`.
        // This previously asserted the "not yet implemented" throw; it
        // now sanity-checks that the dispatch produces a flat pattern.
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        const result = unfoldFace(face!);
        expect(result).not.toBeNull();
        expect(result!.boundary.length).toBeGreaterThan(0);
        expect(result!.rulings.length).toBeGreaterThan(0);
        expect(result!.svg).toMatch(/^<svg /);
    });
});

describe('tangent-developable JSON round-trip', () => {
    it('round-trips through toJSON / fromJSON preserving directrix + sRange', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeHelixDirectrix();
        const sRange: readonly [number, number] = [0.15, 0.85];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        // Find the restored tangent-developable face.
        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isTangentDevelopable(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (!isTangentDevelopable(rf.surface)) throw new Error('type narrow');

        // Directrix controls preserved.
        for (let i = 0; i < 4; i++) {
            expect(rf.surface.directrix.controls[i].x).toBeCloseTo(directrix.controls[i].x, 10);
            expect(rf.surface.directrix.controls[i].y).toBeCloseTo(directrix.controls[i].y, 10);
            expect(rf.surface.directrix.controls[i].z).toBeCloseTo(directrix.controls[i].z, 10);
        }
        // sRange preserved.
        expect(rf.surface.rulingRange[0]).toBeCloseTo(sRange[0], 10);
        expect(rf.surface.rulingRange[1]).toBeCloseTo(sRange[1], 10);

        // Boundary topology preserved.
        const halfEdges = restored.getFaceHalfEdges(rf, 'outer');
        expect(halfEdges.length).toBe(4);

        // Validator clean on the restored mesh.
        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('tangent-developable'))).toEqual([]);
    });
});

describe('MeshValidator tangent-developable rule (7.6)', () => {
    it('passes for a freshly-constructed tangent-developable face', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.1, 0.9]);
        expect(face).not.toBeNull();

        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('tangent-developable'))).toEqual([]);
    });

    it('flags a face whose directrix was mutated to a non-Bezier shape', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.1, 0.9]);
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // Vandalism: poke the directrix's type so it no longer reads
        // as `bezier-cubic`. The validator's 7.6a guard should catch
        // this and emit an error rather than crashing on substrate eval.
        rewriteFaceSurface<typeof face.surface>(face!, (x) => { (x.directrix as unknown as { type: string }).type = 'arc'; });

        const errors = validateMesh(mesh);
        const tdErrors = errors.filter((e) => e.includes('tangent-developable'));
        expect(tdErrors.length).toBeGreaterThanOrEqual(1);
        // §8 widened the directrix admission to include
        // rational-bezier-cubic + NurbsCurveCubic, so the error wording
        // changed from "has type 'arc'" to "has unknown type 'arc'".
        expect(tdErrors[0]).toMatch(/directrix has unknown type/);
    });

    it('flags a face whose directrix has a non-finite control', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.1, 0.9]);
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // Vandalism: NaN one of the controls.
        rewriteFaceSurface<typeof face.surface>(face!, (x) => { x.directrix.controls[1].x = NaN; });

        const errors = validateMesh(mesh);
        const tdErrors = errors.filter((e) => e.includes('tangent-developable'));
        expect(tdErrors.length).toBeGreaterThanOrEqual(1);
        expect(tdErrors[0]).toMatch(/non-finite/);
    });

    it('flags a face whose sRange got inverted post-construction', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.1, 0.9]);
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // Cast away the readonly to simulate mutation; `validateMesh`
        // should refuse the result.
        rewriteFaceSurface(face!, (x) => { (x as unknown as { rulingRange: [number, number] }).rulingRange = [0.9, 0.1]; });

        const errors = validateMesh(mesh);
        const tdErrors = errors.filter((e) => e.includes('tangent-developable'));
        expect(tdErrors.length).toBeGreaterThanOrEqual(1);
        expect(tdErrors[0]).toMatch(/s_min >= s_max/);
    });

    it('first-form gMixed is finite along the patch interior', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeHelixDirectrix(), [0.1, 0.9]);
        expect(face).not.toBeNull();
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('type narrow');

        // Defensive sanity-check: a clean construction must yield
        // finite first-form metrics across the interior. The validator
        // already enforces this; we verify here so future kernel
        // refactors that perturb the surface descriptor would surface
        // a clean error.
        const mathSurface = {
            type: 'tangent-developable' as const,
            directrix: face!.surface.directrix,
            sRange: face!.surface.rulingRange,
        };
        const samples: Array<[number, number]> = [
            [0, 0.1], [0, 0.9], [1, 0.1], [1, 0.9],
            [0.5, 0.5], [0.25, 0.7], [0.75, 0.3],
        ];
        for (const [t, s] of samples) {
            const form = firstFormTangentDevelopable(mathSurface, t, s);
            expect(Number.isFinite(form.ds_dt_norm)).toBe(true);
            expect(Number.isFinite(form.ds_ds_norm)).toBe(true);
            expect(Number.isFinite(form.gMixed)).toBe(true);
        }
    });
});
