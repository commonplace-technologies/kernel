// Regression for docs/limitations/retired/a-boolean-whose-cutter-has-an-edge-in-a-sheet-s-plane-may-leave-the-sheet-uncut.md
import { describe, it, expect, beforeAll } from 'vitest';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { meshDifference } from '../../bsp/MeshBoolean';
import { addOrientedCuboidShell } from '../CuboidBuilder';
import { loadCommitImprint } from '../CommitImprintCore';
import { RADIAL_FRAMES, at, boxWithTwoFins } from '../RadialFixtures.testutil';
import { computeFaceSurfaceArea } from '../FaceArea';

// ---------------------------------------------------------------------------
// ADR-110 Q6 — a cutter's edge lying in a sheet's plane (found 2026-10-15;
// CLOSED 2026-10-15)
// ---------------------------------------------------------------------------
// docs/limitations/retired/a-boolean-whose-cutter-has-an-edge-in-a-sheet-s-plane-may-leave-the-sheet-uncut.md.
// The fixture's second fin leans 45° up from the box's top edge, and the
// cube [1.5, 2.5]³ that cuts the box's corner away has its edge
// y = z = 2.5 in that fin's plane. The fin is cut along the cube's face
// x = 1.5 and along that edge. The face × face solver used to clip the
// line where the fin's plane meets the cube's face y = 2.5 (along that
// face's edge) by which side of the edge the line's last bit fell on: in
// the rotated frame the cut came back from x = 5/3, not 1.5, the two cuts
// did not meet, and the fin was kept whole. A plane through a face's
// straight edge now meets the face along the whole edge
// (`FaceTrimRegion.regionLineClip`).
describe('regression: ADR-110 Q6 — a cutter\'s edge lying in a sheet\'s plane may leave the sheet uncut (found 2026-10-15) — CLOSED 2026-10-15', () => {
    const f = RADIAL_FRAMES['rotated, off the origin'];
    const cube = () => {
        const c = new HalfEdgeMesh();
        addOrientedCuboidShell(c, [at(f, 1.5, 1.5, 1.5), at(f, 2.5, 1.5, 1.5), at(f, 2.5, 2.5, 1.5), at(f, 1.5, 2.5, 1.5)], f.s);
        return c;
    };
    const sheetAreas = (m: HalfEdgeMesh) => [...m.faces.values()]
        .filter((face) => m.getFaceEdges(face).some((h) => !h.twin!.face))
        .map((face) => computeFaceSurfaceArea(m, face))
        .sort((a, b) => a - b);
    beforeAll(async () => {
        await loadKernel();
        await loadCommitImprint();
    }, 120_000);

    it('notches both fins where the cube takes the corner, the mesh valid', () => {
        const r = meshDifference(boxWithTwoFins(f).mesh, cube());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const areas = sheetAreas(r.mesh);
        expect(areas[0]).toBeCloseTo(2.4 - 0.5 * 0.5 * Math.SQRT2, 6);
        expect(areas[1]).toBeCloseTo(2.4 - 0.5 * (0.5 / Math.cos((20 * Math.PI) / 180)), 6);
        expect(r.sheets).toEqual({ attached: 2, loose: 0 });
        expect(validateMesh(r.mesh, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
    });

});