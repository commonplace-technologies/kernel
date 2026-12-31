/**
 * A loop closed along an edge that already has faces is a sheet of its own
 * (`SheetOnSharedEdge`), and it was refused wherever another face passed
 * through it: a wall drawn round a square already standing in its plane,
 * through a tilted sheet, stayed lines. A face lying in the loop's plane
 * still refuses it; one passing through the plane is cut along the
 * crossing when the drawing is committed, as it is for a loop the plane's
 * own fill takes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { activeMesh } from '../verbs/VerbCore';

type P = [number, number, number];

describe('a wall drawn through a tilted sheet', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('is a face, and the sheet is cut where the wall passes', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[]): Promise<void> => {
            const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
            expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
        };
        // A square standing in the plane y = 2, a sheet tilted through it, then the wall.
        await lines([[2, 2, 0], [4.6328, 2, 1.4382], [6.071, 2, -1.1946], [3.4382, 2, -2.6328], [2, 2, 0]]);
        await lines([[2, 2, 1], [6, 4, 1], [5.1, 2.8, -2], [1.1, 0.8, -2], [2, 2, 1]]);
        await lines([[1, 2, 0], [5, 2, 0], [5, 2, 2], [1, 2, 2], [1, 2, 0]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const inWall = (f: Parameters<typeof mesh.getFaceVertices>[0]) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y - 2) < 1e-9);
        const faces = [...mesh.faces.values()];
        // (The square, and the wall round the part of the square it covers.)
        const wall = faces.filter(inWall);
        const at = (x: number, z: number) => wall.some((f) => mesh.getFaceVertices(f).some((v) => Math.hypot(v.position.x - x, v.position.y - 2, v.position.z - z) < 1e-9));
        expect(at(1, 2) && at(5, 2)).toBe(true);
        expect(+wall.reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0).toFixed(3)).toBe(14.702);
        // (The tilted sheet, in two pieces either side of the wall.)
        expect(faces.filter((f) => !inWall(f)).length).toBe(2);
    });
});
