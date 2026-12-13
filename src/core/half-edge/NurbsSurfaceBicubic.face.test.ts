/**
 * ADR-035 Phase 1 — tests for the `NurbsSurfaceBicubicFaceSurface`
 * variant, the `makeNurbsSurfaceBicubicFace` builder, JSON round-trip,
 * tessellation dispatch (lazy + cached decomposition), MeshValidator
 * rule 7.8, and dispatch rejection paths (extrudeFace, offsetSurface,
 * unfoldFace, analyzeDevelopability).
 *
 * Mirrors `RationalBezierBicubicPatch.face.test.ts` structure: each
 * `describe()` block targets one piece of the admission slice.
 *
 * Conventions
 * -----------
 * The math substrate (`NurbsSurfaceMath.ts`) stores the
 * `countU × countV` control / weight net row-major with
 * `controls[i * countV + j] = P_{i,j}`, `i` indexing the u-direction
 * and `j` indexing the v-direction. The tests use small explicit nets
 * to make the algebraic assertions trivially checkable.
 *
 * For a 4×4 NURBS with no internal knots, the surface is a single
 * rational bicubic Bezier patch — so the boundary curves are exactly
 * the row/column edges of the control net, and the math values exactly
 * agree with `pointOnRationalBezierBicubic`.
 */
import { describe, it, expect } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    isNurbsSurfaceBicubicFace,
    faceSurfaceToMathNurbsSurface,
} from './FaceSurface';
import { validateMesh } from './MeshValidator';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { decomposeNurbsSurfaceToRationalBezierPatches } from '../math/NurbsSurfaceMath';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import {
    tessellateNurbsSurfaceBicubicFace,
    raycastFace,
} from './RuledSurface';
import { isDevelopable, analyzeDevelopability } from '../analysis/Developability';
import { unfoldFace } from '../analysis/Unfold';
import { offsetSurface } from './OffsetSurface';
import { rewriteFaceSurface } from './EdgeCurveCopy';
import { cachedNurbsPieces } from '../math/NurbsPieceCache';

/**
 * Build a flat 4×4 NURBS surface (planar in the xy plane). The 16
 * controls sit on a uniform 3×3 grid in xy with z = 0; all weights = 1
 * (non-rational); both knot vectors are the standard cubic-Bezier
 * clamped vector `[0, 0, 0, 0, 1, 1, 1, 1]` — yielding zero internal
 * knots, so the surface decomposes to ONE rational bicubic Bezier
 * patch (and the face's boundary loop has exactly 4 half-edges).
 *
 * The 4×4 control grid lies on a 3-unit-wide square in xy, with
 * `P_{i,j} = (i, j, 0)` for `i, j ∈ {0, 1, 2, 3}`.
 */
function makeFlatNurbs4x4(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        countU: 4,
        countV: 4,
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

/**
 * Build a 4×4 curved NURBS surface — a dome shape. Corners sit in
 * z = 0, the four interior controls are pushed up to z = 1 to produce
 * a positive-curvature dome.
 */
function makeDomeNurbs4x4(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            // z = 1 on the interior 2×2 block, z = 0 on the boundary.
            const z = (i === 1 || i === 2) && (j === 1 || j === 2) ? 1 : 0;
            controls.push(new Vector3(i, j, z));
            weights.push(1);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        countU: 4,
        countV: 4,
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

/**
 * Build a 5×4 NURBS surface — 1 internal knot in u, 0 internal knots
 * in v. So the surface decomposes into 2 × 1 = 2 rational bicubic
 * Bezier patches arranged along u. The boundary loop has
 * 2 + 1 + 2 + 1 = 6 half-edges.
 *
 * Topology: a flat rectangle (`z = 0` for every control) at
 * x ∈ [0, 4], y ∈ [0, 3]. Controls are placed at integer grid
 * positions on a 5-wide × 4-tall control net.
 */
function makeFlatNurbs5x4(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        countU: 5,
        countV: 4,
        // knotsU = `[0, 0, 0, 0, 0.5, 1, 1, 1, 1]` — internal knot at 0.5.
        knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

/**
 * Build a 4×4 NURBS surface with a non-trivial weight pattern — the
 * four interior controls' weights are 2 instead of 1. Verifies the
 * rational case (rational form != non-rational form) — the analytic
 * sample at `(0.5, 0.5)` must agree between the kernel face's
 * tessellation and a direct `pointOnRationalBezierBicubic` call on the
 * decomposed single patch.
 */
function makeRationalDomeNurbs4x4(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            // Boundary at z=0, interior at z=1 — same shape as the
            // non-rational dome, but with weighted interior controls.
            const z = (i === 1 || i === 2) && (j === 1 || j === 2) ? 1 : 0;
            const w = (i === 1 || i === 2) && (j === 1 || j === 2) ? 2 : 1;
            controls.push(new Vector3(i, j, z));
            weights.push(w);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        countU: 4,
        countV: 4,
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

describe('makeNurbsSurfaceBicubicFace (ADR-035 Phase 1) — construction', () => {
    it('builds a face carrying the nurbs-surface-bicubic descriptor (4×4, no internal knots)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);

        expect(face).not.toBeNull();
        expect(isNurbsSurfaceBicubicFace(face!.surface)).toBe(true);
        if (isNurbsSurfaceBicubicFace(face!.surface)) {
            const stored = faceSurfaceToMathNurbsSurface(face!.surface);
            expect(stored.countU).toBe(4);
            expect(stored.countV).toBe(4);
            expect(stored.controls.length).toBe(16);
            expect(stored.weights.length).toBe(16);
            expect(stored.knotsU.length).toBe(8);
            expect(stored.knotsV.length).toBe(8);
            // Controls preserved exactly.
            for (let i = 0; i < 16; i++) {
                expect(stored.controls[i].x).toBeCloseTo(surface.controls[i].x, 10);
                expect(stored.controls[i].y).toBeCloseTo(surface.controls[i].y, 10);
                expect(stored.controls[i].z).toBeCloseTo(surface.controls[i].z, 10);
                expect(stored.weights[i]).toBeCloseTo(surface.weights[i], 10);
            }
        }
    });

    it('produces 4 boundary half-edges for a 4×4 NURBS (1 sub-edge per side)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        // 4×4 with no internal knots in either direction:
        // 2 · 1 (in u) + 2 · 1 (in v) = 4 half-edges.
        expect(halfEdges.length).toBe(4);
        // All boundary half-edges are rational cubic Beziers.
        for (const he of halfEdges) {
            expect(he.curve.type).toBe('rational-bezier-cubic');
        }
    });

    it('produces 6 boundary half-edges for a 5×4 NURBS (1 internal u-knot, 0 internal v-knots)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs5x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        // 5×4 with 1 internal u-knot, 0 internal v-knots:
        // 2 · 2 (in u: 2 sub-edges per u-boundary)
        //   + 2 · 1 (in v: 1 sub-edge per v-boundary) = 6.
        expect(halfEdges.length).toBe(6);
        for (const he of halfEdges) {
            expect(he.curve.type).toBe('rational-bezier-cubic');
        }
    });

    it('snapshots the surface — caller mutation does not corrupt the face', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();
        if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('type narrow');

        const originalZ = face!.surface.surface.controls[5].z; // P_{1,1}
        // Mutate the caller's control array (and weights array). The
        // face's owned copy must NOT change.
        (surface.controls[5] as Vector3).z = 999;
        (surface.weights as number[])[5] = 999;
        expect(face!.surface.surface.controls[5].z).toBeCloseTo(originalZ, 10);
        expect(face!.surface.surface.controls[5].z).not.toBe(999);
        expect(face!.surface.surface.weights[5]).toBeCloseTo(1, 10);
    });
});

describe('makeNurbsSurfaceBicubicFace — rejection paths', () => {
    it('rejects degreeU !== 3 or degreeV !== 3', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        // Cast to allow mutation past the const literal `3` types.
        const wrongDegreeU: NurbsSurfaceBicubic = {
            ...surface,
            degreeU: 2 as 3,
        };
        const wrongDegreeV: NurbsSurfaceBicubic = {
            ...surface,
            degreeV: 4 as 3,
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(wrongDegreeU)).toBeNull();
        expect(mesh.makeNurbsSurfaceBicubicFace(wrongDegreeV)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects countU < 4 or countV < 4', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const wrongCountU: NurbsSurfaceBicubic = {
            ...surface,
            countU: 3,
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(wrongCountU)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects mismatched controls / weights array lengths', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const shortControls: NurbsSurfaceBicubic = {
            ...surface,
            controls: surface.controls.slice(0, 15),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(shortControls)).toBeNull();
        const shortWeights: NurbsSurfaceBicubic = {
            ...surface,
            weights: surface.weights.slice(0, 15),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(shortWeights)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects non-positive / non-finite weights', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();

        const zeroWeights: NurbsSurfaceBicubic = {
            ...surface,
            weights: surface.weights.map((w, i) => (i === 5 ? 0 : w)),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(zeroWeights)).toBeNull();

        const negWeights: NurbsSurfaceBicubic = {
            ...surface,
            weights: surface.weights.map((w, i) => (i === 5 ? -1 : w)),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(negWeights)).toBeNull();

        const nanWeights: NurbsSurfaceBicubic = {
            ...surface,
            weights: surface.weights.map((w, i) => (i === 7 ? NaN : w)),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(nanWeights)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects non-finite control components', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const badControls: NurbsSurfaceBicubic = {
            ...surface,
            controls: surface.controls.map((c, i) =>
                i === 8 ? new Vector3(NaN, c.y, c.z) : c,
            ),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(badControls)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects non-clamped knot vectors', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const wrongKnotsU: NurbsSurfaceBicubic = {
            ...surface,
            // Replace clamp at start with non-clamped values.
            knotsU: [0, 0.1, 0.2, 0.3, 0.7, 1, 1, 1],
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(wrongKnotsU)).toBeNull();
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects fully-collapsed corner case (all four corners coincident)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const p = new Vector3(2, 3, 1);
        const collapsed: NurbsSurfaceBicubic = {
            ...surface,
            controls: surface.controls.map(() => p.clone()),
        };
        expect(mesh.makeNurbsSurfaceBicubicFace(collapsed)).toBeNull();
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(0);
    });
});

describe('tessellateNurbsSurfaceBicubicFace — flat surface', () => {
    it('produces a coplanar (z ≈ 0) triangle grid for the 4×4 flat NURBS', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const strip = tessellateNurbsSurfaceBicubicFace(face!);
        expect(strip).not.toBeNull();
        // 1 patch × default density 8 → 1 · 8² = 64 quads = 128 tris = 384 verts.
        expect(strip!.triangleVertexCount).toBe(384);

        // Every sample has z ≈ 0 (flat in z=0 plane).
        for (let i = 2; i < strip!.positions.length; i += 3) {
            expect(strip!.positions[i]).toBeCloseTo(0, 9);
        }
        for (const v of strip!.positions) expect(Number.isFinite(v)).toBe(true);
        for (const n of strip!.normals) expect(Number.isFinite(n)).toBe(true);
    });
});

describe('tessellateNurbsSurfaceBicubicFace — curved surface', () => {
    it('matches pointOnRationalBezierBicubic on the decomposed single-patch dome', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        // Density picked so that (u=0.5, v=0.5) lands exactly on the
        // tessellated grid.
        const density = 4;
        const strip = tessellateNurbsSurfaceBicubicFace(face!, density);
        expect(strip).not.toBeNull();

        // Decompose the source NURBS to get the single rational bicubic
        // Bezier patch (4×4 with no internal knots → 1 patch). The
        // analytic value at (0.5, 0.5) must appear in the tessellated
        // sample set.
        const patches = decomposeNurbsSurfaceToRationalBezierPatches(surface);
        expect(patches.length).toBe(1);
        expect(patches[0].length).toBe(1);
        const analytic = pointOnRationalBezierBicubic(patches[0][0], 0.5, 0.5);

        // Non-planar surface: analytic.z must be positive (the interior
        // dome controls push the center up).
        expect(analytic.z).toBeGreaterThan(0.01);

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

describe('tessellateNurbsSurfaceBicubicFace — 5×4 (2 patches in u)', () => {
    it('produces a grid covering both patches of the decomposed NURBS', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs5x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const strip = tessellateNurbsSurfaceBicubicFace(face!);
        expect(strip).not.toBeNull();
        // 2 patches (numPiecesU × numPiecesV = 2 × 1) × default density 8:
        // 2 · 8² = 128 quads = 256 tris = 768 verts.
        expect(strip!.triangleVertexCount).toBe(768);

        // Flat in z=0. Verify all samples are finite and on the plane.
        for (let i = 2; i < strip!.positions.length; i += 3) {
            expect(strip!.positions[i]).toBeCloseTo(0, 9);
        }
    });
});

describe('tessellateNurbsSurfaceBicubicFace — rational case', () => {
    it('matches analytic pointOnRationalBezierBicubic for non-trivial weights', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeRationalDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        // Decomposed NURBS with no internal knots → single patch.
        const patches = decomposeNurbsSurfaceToRationalBezierPatches(surface);
        expect(patches.length).toBe(1);
        expect(patches[0].length).toBe(1);
        const analytic = pointOnRationalBezierBicubic(patches[0][0], 0.5, 0.5);

        // The rational weights push the interior z higher than the
        // non-rational baseline; confirm it's well above zero.
        expect(analytic.z).toBeGreaterThan(0.01);

        // Density chosen so (0.5, 0.5) is on the sample grid.
        const density = 4;
        const strip = tessellateNurbsSurfaceBicubicFace(face!, density);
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

describe('nurbs-surface-bicubic face JSON round-trip', () => {
    it('preserves controls + weights + counts + knot vectors (4×4 case)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isNurbsSurfaceBicubicFace(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (!isNurbsSurfaceBicubicFace(rf.surface)) throw new Error('type narrow');

        const restoredSurface = rf.surface.surface;
        expect(restoredSurface.countU).toBe(surface.countU);
        expect(restoredSurface.countV).toBe(surface.countV);
        expect(restoredSurface.controls.length).toBe(16);
        for (let i = 0; i < 16; i++) {
            expect(restoredSurface.controls[i].x).toBeCloseTo(surface.controls[i].x, 10);
            expect(restoredSurface.controls[i].y).toBeCloseTo(surface.controls[i].y, 10);
            expect(restoredSurface.controls[i].z).toBeCloseTo(surface.controls[i].z, 10);
            expect(restoredSurface.weights[i]).toBeCloseTo(surface.weights[i], 10);
        }
        for (let i = 0; i < surface.knotsU.length; i++) {
            expect(restoredSurface.knotsU[i]).toBeCloseTo(surface.knotsU[i], 10);
        }
        for (let i = 0; i < surface.knotsV.length; i++) {
            expect(restoredSurface.knotsV[i]).toBeCloseTo(surface.knotsV[i], 10);
        }

        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('nurbs-surface-bicubic'))).toEqual([]);
    });

    it('preserves internal knots (5×4 case)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs5x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isNurbsSurfaceBicubicFace(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (!isNurbsSurfaceBicubicFace(rf.surface)) throw new Error('type narrow');

        const restoredSurface = rf.surface.surface;
        expect(restoredSurface.countU).toBe(5);
        expect(restoredSurface.countV).toBe(4);
        // Critical: the internal knot at 0.5 in knotsU must round-trip
        // exactly.
        expect(restoredSurface.knotsU).toEqual([0, 0, 0, 0, 0.5, 1, 1, 1, 1]);
        expect(restoredSurface.knotsV).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);

        // Boundary topology preserved: 6 half-edges, all rational
        // cubic Beziers.
        const halfEdges = restored.getFaceHalfEdges(rf, 'outer');
        expect(halfEdges.length).toBe(6);
    });
});

describe('MeshValidator nurbs-surface-bicubic rule (7.8)', () => {
    it('passes for a freshly-constructed face', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('nurbs-surface-bicubic'))).toEqual([]);
    });

    it('flags a face whose weight became non-positive', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();
        if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('type narrow');

        // Simulate post-construction vandalism: mutate one of the
        // weights to zero. The validator's job is to catch this
        // breakage (the builder caught it on construction; this is
        // defense-in-depth for file corruption / runtime mutation).
        rewriteFaceSurface<typeof face.surface>(face!, (x) => { (x.surface.weights as number[])[5] = 0; });
        const errors = validateMesh(mesh);
        const nurbsErrors = errors.filter((e) => e.includes('nurbs-surface-bicubic'));
        expect(nurbsErrors.length).toBeGreaterThanOrEqual(1);
        expect(nurbsErrors[0]).toMatch(/positive finite/);
    });

    it('flags a face whose controls were mutated to non-finite values', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();
        if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('type narrow');

        rewriteFaceSurface<typeof face.surface>(face!, (x) => { (x.surface.controls[5] as Vector3).x = NaN; });
        const errors = validateMesh(mesh);
        const nurbsErrors = errors.filter((e) => e.includes('nurbs-surface-bicubic'));
        expect(nurbsErrors.length).toBeGreaterThanOrEqual(1);
        expect(nurbsErrors[0]).toMatch(/non-finite/);
    });

    it('flags a face whose knot vector was mutated to non-clamped', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs5x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();
        if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('type narrow');

        // Vandalize the start clamp while preserving non-decreasing —
        // the source knotsU is `[0, 0, 0, 0, 0.5, 1, 1, 1, 1]`; we
        // bump the boundary entries `[0, 1, 2, 3]` so they're no
        // longer all equal but the sequence stays non-decreasing.
        rewriteFaceSurface<typeof face.surface>(face!, (x) => {
            const k = x.surface.knotsU as number[];
            k[0] = 0;
            k[1] = 0.05;
            k[2] = 0.1;
            k[3] = 0.15;
        });
        const errors = validateMesh(mesh);
        const nurbsErrors = errors.filter((e) => e.includes('nurbs-surface-bicubic'));
        expect(nurbsErrors.length).toBeGreaterThanOrEqual(1);
        expect(nurbsErrors[0]).toMatch(/clamped/);
    });
});

describe('nurbs-surface-bicubic analysis dispatch', () => {
    it('developability analysis returns false (generally non-developable)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        expect(isDevelopable(face!)).toBe(false);
        const result = analyzeDevelopability(face!);
        expect(result.isDevelopable).toBe(false);
        // Its curvature is measured off the surface: a dome's |K| is finite and well above the band.
        expect(Number.isFinite(result.maxDeviation)).toBe(true);
        expect(result.maxDeviation).toBeGreaterThan(0);
        expect(result.samples.length).toBeGreaterThan(0);
    });

    it('unfold returns null (NOT throws) — NURBS surfaces are generally non-developable', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        let result: ReturnType<typeof unfoldFace> | undefined;
        expect(() => {
            result = unfoldFace(face!);
        }).not.toThrow();
        expect(result).toBeNull();
    });

    it('extrudeFace rejects nurbs-surface-bicubic sources with the documented message', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        expect(() => mesh.extrudeFace(face!, 1)).toThrow(
            /NURBS surface extrude is a follow-up slice — translate the entire control net by the extrude vector. Not yet wired/,
        );
    });

    it('offsetSurface rejects nurbs-surface-bicubic sources with the documented OffsetSurgeryFallback', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        expect(() => offsetSurface(mesh, face!, 1)).toThrow(
            /curved-host \(nurbs-surface-bicubic\)/,
        );
    });

    it('raycast against the NURBS surface tracks the curved interior', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        // Aim straight down at the center of the patch (in xy).
        // The dome's interior z bulges above z=0; a ray that starts
        // well above and aims straight down at (x=1.5, y=1.5) must
        // hit the tessellated surface somewhere.
        const verts = mesh.getFaceVertices(face!);
        const ray = new Ray(new Vector3(1.5, 1.5, 5), new Vector3(0, 0, -1));
        const hit = new Vector3();
        const hitFound = raycastFace(face!, verts, ray, hit);
        expect(hitFound).toBe(true);
        // Hit should be near (1.5, 1.5, somewhere above 0) — verifying
        // raycast dispatch reaches the NURBS strip path, not the flat
        // corner fan.
        expect(hit.x).toBeCloseTo(1.5, 2);
        expect(hit.y).toBeCloseTo(1.5, 2);
        expect(Number.isFinite(hit.z)).toBe(true);
        expect(hit.z).toBeGreaterThan(0);
    });
});

describe('nurbs-surface-bicubic bounding box', () => {
    it('mesh bounding box covers the interior controls (not just the corners)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs4x4();
        // Push one interior control up to z = 5 (corners at z=0).
        // The mesh BB must include z = 5 even though no boundary
        // half-edge nor mesh vertex has z > 0.
        const surf: NurbsSurfaceBicubic = {
            ...surface,
            controls: surface.controls.map((c, i) =>
                i === 5 ? new Vector3(c.x, c.y, 5) : c,
            ),
        };
        const face = mesh.makeNurbsSurfaceBicubicFace(surf);
        expect(face).not.toBeNull();

        const bb = mesh.getBoundingBox();
        expect(bb).not.toBeNull();
        expect(bb!.max.z).toBeGreaterThanOrEqual(5);
    });
});

describe('nurbs-surface-bicubic decomposition cache', () => {
    it('two successive tessellation calls produce identical output (cache integrity)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeDomeNurbs4x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();
        if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('type narrow');

        // First call populates the cache.
        expect(cachedNurbsPieces(face!.surface)).toBeUndefined();
        const strip1 = tessellateNurbsSurfaceBicubicFace(face!);
        expect(strip1).not.toBeNull();
        // After tessellation, the cache must be populated.
        expect(cachedNurbsPieces(face!.surface)).toBeDefined();
        const cachedRef = cachedNurbsPieces(face!.surface);

        // Second call must use the SAME cache object (object identity)
        // and produce byte-identical output.
        const strip2 = tessellateNurbsSurfaceBicubicFace(face!);
        expect(strip2).not.toBeNull();
        expect(cachedNurbsPieces(face!.surface)).toBe(cachedRef);

        expect(strip1!.positions.length).toBe(strip2!.positions.length);
        expect(strip1!.normals.length).toBe(strip2!.normals.length);
        expect(strip1!.triangleVertexCount).toBe(strip2!.triangleVertexCount);
        for (let i = 0; i < strip1!.positions.length; i++) {
            expect(strip1!.positions[i]).toBe(strip2!.positions[i]);
        }
        for (let i = 0; i < strip1!.normals.length; i++) {
            expect(strip1!.normals[i]).toBe(strip2!.normals[i]);
        }
    });
});

describe('nurbs-surface-bicubic boundary loop topology', () => {
    it('boundary loop endpoints walk continuously corner-to-corner (5×4 case)', () => {
        const mesh = new HalfEdgeMesh();
        const surface = makeFlatNurbs5x4();
        const face = mesh.makeNurbsSurfaceBicubicFace(surface);
        expect(face).not.toBeNull();

        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(6);

        // Walk the loop: each half-edge's destination vertex must equal
        // the next half-edge's origin vertex (= twin's destination).
        for (let i = 0; i < halfEdges.length; i++) {
            const cur = halfEdges[i];
            const next = halfEdges[(i + 1) % halfEdges.length];
            const curDest = cur.vertex;
            const nextOrigin = next.twin!.vertex;
            expect(curDest).toBe(nextOrigin);
        }

        // The four corner positions of the 5×4 NURBS are at (0,0,0),
        // (4,0,0), (4,3,0), (0,3,0). The closed loop must visit all
        // four (and 2 additional interior boundary vertices at the
        // u=0.5 internal knot).
        const visitedPositions = new Set<string>();
        for (const he of halfEdges) {
            const p = he.vertex.position;
            visitedPositions.add(`${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`);
        }
        // 6 distinct vertices total (4 corners + 2 interior seams at
        // the internal u-knot 0.5 on top and bottom boundaries).
        expect(visitedPositions.size).toBe(6);
        // All four corners present.
        expect(visitedPositions.has('0.000,0.000,0.000')).toBe(true);
        expect(visitedPositions.has('4.000,0.000,0.000')).toBe(true);
        expect(visitedPositions.has('4.000,3.000,0.000')).toBe(true);
        expect(visitedPositions.has('0.000,3.000,0.000')).toBe(true);
    });
});
