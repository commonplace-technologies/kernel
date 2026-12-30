/**
 * `deleteFacesAndLeftovers` on an open sheet: a face beside the sheet's
 * open edge goes with both halves of that edge. The edge's outer half has
 * no face, so it is not among the half-edges the deleted faces used; a
 * delete of the inner half alone left it behind on no edge, and the next
 * delete of its corners read their rings short of it (Thingi10K 41713,
 * a push through an open sheet's own walls with other bodies beside it).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { deleteFacesAndLeftovers } from './SheetCaps';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); }, 120_000);

/** A 4 × 4 × 4 box with no floor: its open edge is the floor's outline. */
function tray(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 0), new Vector3(0, 4, 0)], 4);
    deleteFacesAndLeftovers(mesh, new Set([faceWhere(mesh, (p) => p.z === 0)]));
    return mesh;
}

const faceWhere = (mesh: HalfEdgeMesh, test: (p: Vector3) => boolean) =>
    [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => test(v.position)))!.id;

describe('deleteFacesAndLeftovers on an open sheet', () => {
    it('takes both halves of an open edge, and leaves a valid sheet', () => {
        const mesh = tray();
        expect(validateMesh(mesh)).toEqual([]);
        // The wall at y = 0: its bottom edge is on the open edge.
        deleteFacesAndLeftovers(mesh, new Set([faceWhere(mesh, (p) => p.y === 0)]));
        expect([...mesh.halfEdges.values()].filter((h) => !h.twin).map((h) => h.id)).toEqual([]);
        expect(mesh.faces.size).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
        // Its corners stay: each is on another wall still.
        expect(mesh.vertices.size).toBe(8);
    });

    it('takes every face of the sheet, and leaves nothing', () => {
        const mesh = tray();
        deleteFacesAndLeftovers(mesh, new Set(mesh.faces.keys()));
        expect([mesh.faces.size, mesh.halfEdges.size, mesh.vertices.size]).toEqual([0, 0, 0]);
    });
});
