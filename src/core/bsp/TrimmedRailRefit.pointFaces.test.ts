/**
 * A flat facet the re-fit shrinks to a point (validator rule 34).
 *
 * OCCT `tests/boolean/bopfuse_simple/ZG4`: a 4 × 4 × 4 box fused with a
 * frustum (radii 3 and 2, height 4) centered at (2, 0, 0) and turned 30°
 * about z. The frustum's top circle touches the box's two side planes
 * x = 0 and x = 4 at its top edge. The BSP soup leaves a thin triangle at
 * each touch, between the two flat faces there and the wall; the re-fit
 * puts the triangle's corners on the circle, at one point, and the
 * triangle encloses nothing. Rule 34 (on by default since 2026-11-25)
 * then refused the re-fit, and the fuse came back faceted, its area and
 * volume off OCCT's. Corners closer than the kernel's resolution are one
 * point: the re-fit merges them and drops the facet.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { meshUnion } from './MeshBoolean';
import { emptyRefitReport } from './TrimmedRailRefit';
import { monogonHost } from './TrimmedRailRefit.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** OpenCASCADE's fuse of the same operands (cadquery-ocp 8.0.1.1.0, the corpus record). */
const OCCT = { area: 137.23783865358385, volume: 108.56074371617082 };

describe('a facet the re-fit shrinks to a point is merged away', () => {
    it('OCCT ZG4: box ∪ frustum touching at the top circle stays exact', () => {
        const cone = monogonHost('frustum', { radius: 3, height: 4, taper: 2 / 3, center: new Vector3(2, 0, 0) });
        const turn = new Matrix4().makeTranslation(2, 0, 0)
            .multiply(new Matrix4().makeRotationZ(Math.PI / 6))
            .multiply(new Matrix4().makeTranslation(-2, 0, 0));
        bakeRigidTransform(cone.mesh, turn);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });

        const report = emptyRefitReport();
        const r = meshUnion(box, cone.mesh, { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(report.bailed).toEqual([]);
        expect(report.refitted.length).toBeGreaterThan(0);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);

        let area = 0;
        for (const f of r.mesh.faces.values()) area += computeFaceSurfaceArea(r.mesh, f);
        expect(Math.abs(area - OCCT.area) / OCCT.area).toBeLessThan(1e-5);
        expect(Math.abs(computeSignedVolume(r.mesh) - OCCT.volume) / OCCT.volume).toBeLessThan(1e-5);
    });
});
