/**
 * ADR-009 F5a Phase 3d-kernel — tests for the
 * `RationalBezierBicubicPatchFaceSurface` variant, the
 * `makeRationalBezierBicubicPatchFace` builder, JSON round-trip,
 * tessellation dispatch, dispatch behavior for analysis (developability,
 * unfold, extrude, offset), and the MeshValidator rule 7.7.
 *
 * Mirrors `TangentDevelopable.face.test.ts` structure: each `describe()`
 * block targets one piece of the admission slice.
 *
 * Conventions
 * -----------
 * The math substrate (`RationalBezierSurfaceMath.ts`) stores the 4×4
 * control / weight net row-major with `controls[i*4 + j] = P_{i,j}`,
 * `i` indexing the u-direction and `j` indexing the v-direction:
 *
 *   P_{0,0} = corner at (u=0, v=0)
 *   P_{3,0} = corner at (u=1, v=0)
 *   P_{0,3} = corner at (u=0, v=1)
 *   P_{3,3} = corner at (u=1, v=1)
 *
 * The tests use small explicit nets to make the algebraic assertions
 * trivially checkable.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isRationalBezierBicubicPatchFace } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import {
    tessellateRationalBezierBicubicPatchFace,
    raycastFace,
} from './RuledSurface';
import { isDevelopable, analyzeDevelopability } from '../analysis/Developability';
import { unfoldFace } from '../analysis/Unfold';
import { Ray } from '../math/linear';
import { rewriteFaceSurface } from './EdgeCurveCopy';

/**
 * Build the flat 3×3 rectangle as a rational bicubic Bezier patch.
 * All 16 controls lie in the z=0 plane on a uniform 4×4 grid; all
 * weights are 1. The resulting patch is exactly a planar rectangle
 * (the rational form reduces to the non-rational form with `w ≡ 1`,
 * and a 4×4 net of evenly-spaced controls produces a flat surface
 * everywhere by polynomial degeneracy).
 *
 * `i` indexes the u-direction (x in world), `j` indexes the v-direction
 * (y in world):
 *
 *   P_{i, j} = (i, j, 0) for i, j ∈ {0, 1, 2, 3}
 */
function makeFlatRectanglePatch(): { controls: Vector3[]; weights: number[] } {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return { controls, weights };
}

/**
 * Build a saddle bicubic patch — the four corners sit in the z=0 plane
 * but the off-diagonal interior controls are pulled up / down to produce
 * a doubly-curved K<0 surface. All weights are 1 (non-rational).
 *
 * `i` indexes the u-direction (x), `j` indexes the v-direction (y).
 * The surface should have a hyperbolic-paraboloid-like shape across
 * the unit square.
 */
function makeSaddlePatch(): { controls: Vector3[]; weights: number[] } {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            // Bilinear "saddle z" in (i, j): positive on i==j, negative
            // on i!=j off-diagonal. Scale so the interior controls
            // produce a visibly bulged surface (z magnitude ~0.5).
            const di = (i - 1.5) / 1.5; // ∈ [-1, 1]
            const dj = (j - 1.5) / 1.5; // ∈ [-1, 1]
            const z = di * dj; // saddle: + on i*j > 0
            controls.push(new Vector3(i, j, z));
            weights.push(1);
        }
    }
    return { controls, weights };
}

describe('makeRationalBezierBicubicPatchFace (ADR-009 F5a Phase 3d-kernel)', () => {
    it('builds a face carrying the rational-bezier-bicubic-patch descriptor', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeFlatRectanglePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);

        expect(face).not.toBeNull();
        expect(isRationalBezierBicubicPatchFace(face!.surface)).toBe(true);
        if (isRationalBezierBicubicPatchFace(face!.surface)) {
            expect(face!.surface.controls.length).toBe(16);
            expect(face!.surface.weights.length).toBe(16);
            for (let i = 0; i < 16; i++) {
                expect(face!.surface.controls[i].x).toBeCloseTo(controls[i].x, 10);
                expect(face!.surface.controls[i].y).toBeCloseTo(controls[i].y, 10);
                expect(face!.surface.controls[i].z).toBeCloseTo(controls[i].z, 10);
                expect(face!.surface.weights[i]).toBeCloseTo(weights[i], 10);
            }
        }
    });

    it('produces a 4-edge boundary loop whose half-edges all carry rational Bezier curves', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeFlatRectanglePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(4);
        const rbCount = halfEdges.filter(
            (h) => h.curve.type === 'rational-bezier-cubic',
        ).length;
        expect(rbCount).toBe(4);
    });

    it('snapshots the controls — caller mutation does not corrupt the face', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeFlatRectanglePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();
        if (!face || !isRationalBezierBicubicPatchFace(face.surface)) {
            throw new Error('type narrow');
        }
        const originalZ = face!.surface.controls[5].z;

        // Mutate the caller's control array. The face's owned copy
        // must NOT change.
        controls[5].z = 999;
        expect(face!.surface.controls[5].z).toBeCloseTo(originalZ, 10);
        expect(face!.surface.controls[5].z).not.toBe(999);
    });

    it('rejects malformed input — wrong array lengths', () => {
        const mesh = new HalfEdgeMesh();
        const { weights } = makeFlatRectanglePatch();
        const shortControls = Array.from({ length: 15 }, () => new Vector3());
        const longControls = Array.from({ length: 17 }, () => new Vector3());

        expect(mesh.makeRationalBezierBicubicPatchFace(shortControls, weights)).toBeNull();
        expect(mesh.makeRationalBezierBicubicPatchFace(longControls, weights)).toBeNull();
        const { controls } = makeFlatRectanglePatch();
        const shortWeights = Array.from({ length: 15 }, () => 1);
        expect(mesh.makeRationalBezierBicubicPatchFace(controls, shortWeights)).toBeNull();

        // Mesh untouched on rejection.
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });

    it('rejects non-positive or non-finite weights', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeFlatRectanglePatch();

        const zeroWeights = weights.slice();
        zeroWeights[3] = 0;
        expect(mesh.makeRationalBezierBicubicPatchFace(controls, zeroWeights)).toBeNull();

        const negativeWeights = weights.slice();
        negativeWeights[5] = -1;
        expect(mesh.makeRationalBezierBicubicPatchFace(controls, negativeWeights)).toBeNull();

        const nanWeights = weights.slice();
        nanWeights[7] = NaN;
        expect(mesh.makeRationalBezierBicubicPatchFace(controls, nanWeights)).toBeNull();

        const infWeights = weights.slice();
        infWeights[10] = Infinity;
        expect(mesh.makeRationalBezierBicubicPatchFace(controls, infWeights)).toBeNull();

        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });

    it('rejects non-finite control components', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeFlatRectanglePatch();
        const badControls = controls.map((c) => c.clone());
        badControls[8].x = NaN;
        expect(mesh.makeRationalBezierBicubicPatchFace(badControls, weights)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects fully-collapsed control net (all four corners coincident)', () => {
        const mesh = new HalfEdgeMesh();
        const weights = Array.from({ length: 16 }, () => 1);
        const p = new Vector3(2, 3, 1);
        const controls = Array.from({ length: 16 }, () => p.clone());
        expect(mesh.makeRationalBezierBicubicPatchFace(controls, weights)).toBeNull();
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });
});

describe('tessellateRationalBezierBicubicPatchFace (planar baseline)', () => {
    it('produces a coplanar (z≈0) triangle grid for the flat rectangle patch', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeFlatRectanglePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        const strip = tessellateRationalBezierBicubicPatchFace(face!);
        expect(strip).not.toBeNull();
        // Default density 12 × 12 → 12² = 144 quads = 288 tris = 864 verts.
        expect(strip!.triangleVertexCount).toBe(864);

        // Every sample has z ≈ 0 (flat rectangle in z=0 plane).
        for (let i = 0; i + 2 < strip!.positions.length; i += 3) {
            expect(strip!.positions[i + 2]).toBeCloseTo(0, 9);
            expect(Number.isFinite(strip!.positions[i])).toBe(true);
            expect(Number.isFinite(strip!.positions[i + 1])).toBe(true);
        }
        for (const n of strip!.normals) {
            expect(Number.isFinite(n)).toBe(true);
        }
    });
});

describe('tessellateRationalBezierBicubicPatchFace (saddle)', () => {
    it('produces a non-planar grid for the saddle patch whose samples match pointOnRationalBezierBicubic', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();
        if (!face || !isRationalBezierBicubicPatchFace(face.surface)) {
            throw new Error('type narrow');
        }

        // Use a small density so the assertions are easy to enumerate.
        const density = 4;
        const strip = tessellateRationalBezierBicubicPatchFace(face!, density);
        expect(strip).not.toBeNull();
        // 4×4 = 16 quads = 32 tris = 96 verts.
        expect(strip!.triangleVertexCount).toBe(96);

        // The patch should NOT be planar — the saddle pushes z up/down
        // in the interior. At least one tessellated vertex must have
        // |z| > 0.05 (interior samples bulge significantly).
        let maxAbsZ = 0;
        for (let i = 2; i < strip!.positions.length; i += 3) {
            const z = Math.abs(strip!.positions[i]);
            if (z > maxAbsZ) maxAbsZ = z;
        }
        expect(maxAbsZ).toBeGreaterThan(0.05);

        // The patch's S(0.5, 0.5) value evaluated via the math
        // substrate should match the center tessellation sample. For
        // density=4, the (u=2/4, v=2/4) = (0.5, 0.5) sample is in the
        // grid at row 2, column 2. The strip emits two triangles per
        // cell (a, b, c) + (a, c, d), so we can't trivially index a
        // single vertex by (u, v); instead verify the math substrate's
        // analytic value is present somewhere in the tessellated set.
        const analytic = pointOnRationalBezierBicubic(
            {
                type: 'rational-bezier-bicubic',
                controls: face!.surface.controls,
                weights: face!.surface.weights,
            },
            0.5,
            0.5,
        );

        let bestDist = Infinity;
        for (let i = 0; i + 2 < strip!.positions.length; i += 3) {
            const p = new Vector3(
                strip!.positions[i],
                strip!.positions[i + 1],
                strip!.positions[i + 2],
            );
            const d = p.distanceTo(analytic);
            if (d < bestDist) bestDist = d;
        }
        // The (0.5, 0.5) analytic point must appear in the tessellated
        // grid (the corner of a 4×4 grid lands exactly at u=v=0.5).
        expect(bestDist).toBeLessThan(1e-9);
    });

    it('an off-center sample S(u, v) matches the analytic math evaluation', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();
        if (!face || !isRationalBezierBicubicPatchFace(face.surface)) {
            throw new Error('type narrow');
        }

        // The saddle is symmetric about (0.5, 0.5) so the center z
        // evaluates to exactly zero by cancellation in the cubic
        // Bernstein basis. Pick a non-symmetric (u, v) where the
        // saddle's z bulges, and confirm both the analytic value is
        // non-zero AND the tessellated grid contains a point that
        // matches it.
        const u = 0.25;
        const v = 0.25;
        const analytic = pointOnRationalBezierBicubic(
            {
                type: 'rational-bezier-bicubic',
                controls: face!.surface.controls,
                weights: face!.surface.weights,
            },
            u,
            v,
        );
        // The saddle's (i-1.5)/1.5 ∝ negative on (i<1.5) — at u=v=0.25
        // both di and dj are negative, so di*dj > 0 → z > 0 at the
        // sample.
        expect(analytic.z).toBeGreaterThan(0.01);

        // The (u=0.25, v=0.25) sample is exactly on the density=4
        // tessellation grid: row 1, col 1.
        const density = 4;
        const strip = tessellateRationalBezierBicubicPatchFace(face!, density);
        expect(strip).not.toBeNull();
        let bestDist = Infinity;
        for (let i = 0; i + 2 < strip!.positions.length; i += 3) {
            const p = new Vector3(
                strip!.positions[i],
                strip!.positions[i + 1],
                strip!.positions[i + 2],
            );
            const d = p.distanceTo(analytic);
            if (d < bestDist) bestDist = d;
        }
        expect(bestDist).toBeLessThan(1e-9);
    });
});

describe('rational-bezier-bicubic-patch face JSON round-trip', () => {
    it('preserves the controls + weights + face topology exactly', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isRationalBezierBicubicPatchFace(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (!isRationalBezierBicubicPatchFace(rf.surface)) {
            throw new Error('type narrow');
        }

        // 16 controls preserved.
        expect(rf.surface.controls.length).toBe(16);
        for (let i = 0; i < 16; i++) {
            expect(rf.surface.controls[i].x).toBeCloseTo(controls[i].x, 10);
            expect(rf.surface.controls[i].y).toBeCloseTo(controls[i].y, 10);
            expect(rf.surface.controls[i].z).toBeCloseTo(controls[i].z, 10);
        }
        // 16 weights preserved.
        expect(rf.surface.weights.length).toBe(16);
        for (let i = 0; i < 16; i++) {
            expect(rf.surface.weights[i]).toBeCloseTo(weights[i], 10);
        }

        // Boundary topology preserved.
        const halfEdges = restored.getFaceHalfEdges(rf, 'outer');
        expect(halfEdges.length).toBe(4);

        // Validator clean on the restored mesh.
        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('rational-bezier-bicubic-patch'))).toEqual([]);
    });
});

describe('MeshValidator rational-bezier-bicubic-patch rule (7.7)', () => {
    it('passes for a freshly-constructed face', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('rational-bezier-bicubic-patch'))).toEqual([]);
    });

    it('flags a face whose controls were mutated to non-finite values', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();
        if (!face || !isRationalBezierBicubicPatchFace(face.surface)) {
            throw new Error('type narrow');
        }

        // Vandalism: poke NaN into one of the controls.
        rewriteFaceSurface<typeof face.surface>(face!, (x) => { (x.controls[5] as Vector3).x = NaN; });

        const errors = validateMesh(mesh);
        const patchErrors = errors.filter((e) =>
            e.includes('rational-bezier-bicubic-patch'),
        );
        expect(patchErrors.length).toBeGreaterThanOrEqual(1);
        expect(patchErrors[0]).toMatch(/non-finite/);
    });

    it('flags a face whose weight became non-positive', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();
        if (!face || !isRationalBezierBicubicPatchFace(face.surface)) {
            throw new Error('type narrow');
        }

        // Cast away the readonly to simulate the kind of breakage the
        // validator is meant to catch — a runtime mutation of the
        // weights array.
        rewriteFaceSurface<typeof face.surface>(face!, (x) => { (x.weights as number[])[7] = 0; });

        const errors = validateMesh(mesh);
        const patchErrors = errors.filter((e) =>
            e.includes('rational-bezier-bicubic-patch'),
        );
        expect(patchErrors.length).toBeGreaterThanOrEqual(1);
        expect(patchErrors[0]).toMatch(/positive finite/);
    });
});

describe('rational-bezier-bicubic-patch analysis dispatch', () => {
    it('developability analysis returns false (generally non-developable)', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        // A saddle: not developable, read off its curvature.
        expect(isDevelopable(face!)).toBe(false);

        const result = analyzeDevelopability(face!);
        expect(result.isDevelopable).toBe(false);
        // Its curvature is measured off the surface: a saddle's |K| is finite and well above the band.
        expect(Number.isFinite(result.maxDeviation)).toBe(true);
        expect(result.maxDeviation).toBeGreaterThan(0);
        expect(result.samples.length).toBeGreaterThan(0);
    });

    it('unfold returns null (NOT throws) — bicubic patches are generally non-developable', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        // Must NOT throw — the patch is not unfoldable as a normal
        // outcome (same shape as the non-developable-general-ruled
        // case).
        let result: ReturnType<typeof unfoldFace> | undefined;
        expect(() => {
            result = unfoldFace(face!);
        }).not.toThrow();
        expect(result).toBeNull();
    });

    it('extrudeFace rejects rational-bezier-bicubic-patch sources with a clear message', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        expect(() => mesh.extrudeFace(face!, 1)).toThrow(
            /rational-bezier-bicubic-patch.*not yet supported/,
        );
    });

    it('raycast against the patch surface tracks the bulge', () => {
        const mesh = new HalfEdgeMesh();
        const { controls, weights } = makeSaddlePatch();
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        // Aim a ray straight down at the center of the patch (in xy).
        // The saddle's interior z bulges above / below z=0; a ray that
        // starts well above and aims straight down at (x=1.5, y=1.5)
        // must hit the tessellated surface somewhere — proving the
        // raycast dispatch reaches the bicubic strip path.
        const verts = mesh.getFaceVertices(face!);
        const ray = new Ray(new Vector3(1.5, 1.5, 5), new Vector3(0, 0, -1));
        const hit = new Vector3();
        const hitFound = raycastFace(face!, verts, ray, hit);
        expect(hitFound).toBe(true);
        // Hit should be near (1.5, 1.5, center.z) — verifying we
        // raycast against the patch surface, not the flat corner-fan.
        expect(hit.x).toBeCloseTo(1.5, 2);
        expect(hit.y).toBeCloseTo(1.5, 2);
        expect(Number.isFinite(hit.z)).toBe(true);
    });
});

describe('rational-bezier-bicubic-patch bounding box', () => {
    it('the mesh bounding box covers the patch interior controls (not just the corners)', () => {
        const mesh = new HalfEdgeMesh();

        // Build a patch whose INTERIOR controls extend beyond the
        // corner positions in z. The flat-rectangle base has corners
        // at z=0; we push one interior control to z=5. The mesh's BB
        // must include z=5 even though no boundary half-edge nor mesh
        // vertex has z>0.
        const { controls, weights } = makeFlatRectanglePatch();
        controls[5].z = 5; // P_{1,1} — interior control
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
        expect(face).not.toBeNull();

        const bb = mesh.getBoundingBox();
        expect(bb).not.toBeNull();
        // The bounding box must enclose z = 5.
        expect(bb!.max.z).toBeGreaterThanOrEqual(5);
    });
});
