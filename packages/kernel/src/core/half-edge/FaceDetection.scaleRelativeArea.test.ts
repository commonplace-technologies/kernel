/**
 * ADR-083 — the `detectFace` degenerate-area floor, routed scale-relative.
 *
 * The gate under test (`FaceDetection.ts`, the "Check for Degenerate Area"
 * cascade step) compares a candidate loop's `|Newell|²` — an `[L⁴]` quantity —
 * against a floor. Historically that floor was the ABSOLUTE `1e-10`, i.e. any
 * loop with area < 5e-6 model-units² was declared degenerate. At the ADR's
 * ~2 mm watch scale every legitimate rectangle falls under it, so watch-scale
 * authoring was impossible (found by the ADR-083 3-scale fuzz corpus).
 *
 * The floor is now `(AREA_REL · L²)²` with `L`
 * the loop's OWN AABB diagonal — calibrated to reproduce `1e-10` exactly at
 * unit extent, so the verdict is unchanged at the calibration anchor and
 * becomes an ASPECT-RATIO (true degeneracy) test at the extremes.
 *
 * @see packages/kernel/src/core/math/ScaleRelativeTolerance.ts — AREA_REL calibration
 * @see ADR-083
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import {
    degenerateLoopAreaFloorSq,
    LEGACY_DEGENERATE_AREA_SQ,
} from './FaceDetection';

/**
 * Author a `w × d` rectangle as a wire loop at z = 0 and return the face
 * `detectFace` minted on closure (`null` when the degenerate-area gate — or
 * any other cascade step — rejected the loop).
 */
function drawRect(mesh: HalfEdgeMesh, w: number, d: number): Face | null {
    const v0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(w, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(w, d, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, d, 0));
    return mesh.makeFaceEdge(v3, v0).face;
}

describe('degenerateLoopAreaFloorSq — scale-relative floor', () => {
    it('tracks the loop\'s own extent, and matches the historical floor at unit extent', () => {
        expect(LEGACY_DEGENERATE_AREA_SQ).toBe(1e-10);
        const unitLoop = [
            { x: 0, y: 0, z: 0 },
            { x: 1, y: 0, z: 0 },
        ];
        expect(degenerateLoopAreaFloorSq(unitLoop)).toBeCloseTo(LEGACY_DEGENERATE_AREA_SQ, 20);
        const watchLoop = [
            { x: 0, y: 0, z: 0 },
            { x: 2e-3, y: 0, z: 0 },
        ];
        expect(degenerateLoopAreaFloorSq(watchLoop)).toBeLessThan(LEGACY_DEGENERATE_AREA_SQ);
    });

    it('rejects a ZERO-EXTENT loop via a +Infinity floor (historical parity)', () => {
        const coincident = [
            { x: 4, y: 5, z: 6 },
            { x: 4, y: 5, z: 6 },
            { x: 4, y: 5, z: 6 },
        ];
        expect(degenerateLoopAreaFloorSq(coincident)).toBe(Number.POSITIVE_INFINITY);
    });
});

describe('detectFace degenerate-area gate — unit scale is unchanged (the calibration promise)', () => {
    it('a unit 1 × 1 rectangle gets a face', () => {
        const mesh = new HalfEdgeMesh();
        expect(drawRect(mesh, 1, 1)).not.toBeNull();
    });

    it('unit-extent verdicts straddle the historical boundary (d = 4e-6 rejected, 6e-6 admitted)', () => {
        // At L ≈ 1 the floor is 1e-10 ⇒ |Newell| = 2·w·d floor 1e-5
        // ⇒ the verdict flips at d = 5e-6, as the absolute floor's did.
        expect(drawRect(new HalfEdgeMesh(), 1, 4e-6)).toBeNull();
        expect(drawRect(new HalfEdgeMesh(), 1, 6e-6)).not.toBeNull();
    });
});

describe('detectFace degenerate-area gate — watch scale (the unblocked case)', () => {
    it('admits a legitimate 2.4 mm × 1.6 mm rectangle (the old absolute floor rejected it)', () => {
        const mesh = new HalfEdgeMesh();
        expect(drawRect(mesh, 2.4e-3, 1.6e-3)).not.toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('authors a full watch-scale cuboid shell (χ = 2, validator clean)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(2.4e-3, 1.6e-3, 1.2e-3),
        });
        const V = mesh.vertices.size;
        const E = mesh.halfEdges.size / 2;
        const F = mesh.faces.size;
        expect([V, E, F]).toEqual([8, 12, 6]);
        expect(V - E + F).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('detectFace degenerate-area gate — degeneracy stays degenerate', () => {
    it('still rejects a true sliver at watch scale (aspect 1e-6)', () => {
        // 2.4 mm × 2.4 nm — geometrically a line, whatever the units.
        expect(drawRect(new HalfEdgeMesh(), 2.4e-3, 2.4e-9)).toBeNull();
    });

    it('rejects a site-scale sliver the ABSOLUTE floor admitted (documented divergence direction)', () => {
        // 1 km × 1 mm strip: |Newell|² = 4 — far above the absolute 1e-10, which
        // minted a face; its aspect ratio (1e-6) is below AREA_REL, so
        // the scale-relative floor calls it degenerate. Relativizing a
        // DEGENERACY test necessarily makes it an aspect-ratio test: at large
        // extents the relative floor is the stricter side. Locked here as
        // intentional, not incidental — see the AREA_REL note.
        expect(drawRect(new HalfEdgeMesh(), 1e3, 1e-3)).toBeNull();
    });
});
