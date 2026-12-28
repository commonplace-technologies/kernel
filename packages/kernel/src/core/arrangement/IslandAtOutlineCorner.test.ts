/**
 * A region whose outline comes back to a corner, round a face of its plane
 * that meets the outline only there, gets its face when it needs corners of
 * its own: the last quad of drawing 2580 of the random drawings
 * (https://github.com/commonplace-technologies/kernel/issues/1291) lies in
 * the plane of a triangle inside it that touches its outline at (3, 0, 0),
 * and its side along the floor already has a floor face on each side. Its
 * face runs round the triangle, as face detection's loop round such an
 * island does, and the two cover the quad.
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

describe('a region round an island that meets its outline at a corner', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('gets its face beside the floor', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[]): Promise<void> => {
            const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
            expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
        };
        await lines([[2, 3, 0], [6, 3, 0], [6, 3, 2], [2, 3, 2], [2, 3, 0]]);
        await lines([[0, 3, 0], [2.6327476856711183, 3, 1.438276615812609], [0.7150455312543063, 3, 4.9486068633741], [-1.917702154416812, 3, 3.510330247561491], [0, 3, 0]]);
        await lines([[0, 3, 0], [3.510330247561491, 4.917702154416812, 0], [5.428032401978303, 1.407371906855321, 0], [1.917702154416812, -0.510330247561491, 0], [0, 3, 0]]);
        await lines([[3, 0, 0], [4, 0, 0], [3, 3, 0], [3, 0, 0]]);
        await lines([[3, 0, 0], [6.064230670414901, 1.8916844891606028, 1.438276615812609], [2.7838492299629087, 0.11132025545404761, 0.8775825618903728], [3, 0, 0]]);
        await lines([[1, -1, 0], [7, 2, 0], [7.9, 3.2, 3], [1.9, 0.2, 3], [1, -1, 0]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const at = (p: P) => (v: { position: { distanceTo(q: unknown): number } }) => v.position.distanceTo({ x: p[0], y: p[1], z: p[2] }) < 1e-9;
        const quad = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).some(at([7.9, 3.2, 3])));
        expect(quad).toHaveLength(1);
        const triangle = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).some(at([6.064230670414901, 1.8916844891606028, 1.438276615812609])));
        expect(triangle).toHaveLength(2);
        // (The quad is 20.62; the triangle inside it, 1.72.)
        expect(computeFaceSurfaceArea(mesh, quad[0])).toBeCloseTo(18.90, 2);
    });
});
