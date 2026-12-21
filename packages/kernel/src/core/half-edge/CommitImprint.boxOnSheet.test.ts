/**
 * The imprint on commit and a box made on a sheet, one corner of the box
 * on the sheet's outline.
 *
 * A sheet lies in the plane of a box's bottom, under part of it; one
 * corner of the bottom is a corner of the sheet. The bottom and the sheet
 * share that vertex, and the imprint skipped pairs that share one unless
 * they crossed past it, so it never cut them against each other: the
 * walls' feet alone were laid on the sheet, as copies of the box's edges
 * stopping inside it. A later push of a wall then left the sheet's outline
 * running back along itself (rule 43; tool soak 2026-12-20, seed 19).
 * Two faces of one plane covering a common area at a vertex they share
 * are now solved as two faces lying on each other, and the sheet's piece
 * under the box is joined to the bottom (step 3).
 *
 * The fixture is the mesh just after the box was made (Offset on an
 * upright rectangle) and before the imprint, with the subject.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';
import { loadCoincidentFaces } from './CoincidentFacesCore';
import fixture from './CommitImprint.boxOnSheet.fixture.json';

describe('commit imprint: a box made on a sheet it shares a corner with', () => {
    beforeAll(async () => {
        await loadCommitImprint();
        await loadCoincidentFaces();
    });

    it('cuts the sheet along the box and joins the piece under it to the bottom', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        expect(validateMesh(mesh)).toEqual([]);
        const faces = mesh.faces.size;
        const report = commitImprintImplOrNull()!.imprintCommitted(mesh, fixture.subject);
        expect(report.joinedFaces).toBe(1);
        expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
        // No free edge is left lying on the sheet: every edge has a face.
        const wires = [...mesh.halfEdges.values()].filter((h) => !h.face && !h.twin?.face);
        expect(wires).toEqual([]);
        // The bottom is divided along the sheet's edge; the sheet keeps
        // the piece beside the box, on the box's own corners.
        expect(mesh.faces.size).toBe(faces + 1);
        const sheet = mesh.faces.get('z06k0jps_ar')!;
        const corners = new Set(mesh.getFaceVertices(sheet).map((v) => v.id));
        for (const id of ['z06k0jps_a1', 'z06k0jps_b1n', 'z06k0jps_ad']) expect(corners.has(id)).toBe(true);
    });
});
