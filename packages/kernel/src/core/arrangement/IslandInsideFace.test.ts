/**
 * A quad drawn inside a face, across the top edge of a wall standing with
 * its corner on the face's outline, where a loose line leaves that corner:
 * the wall's corner is a vertex of its own beside the face's (ADR-110
 * parting), so reading the plane leaves the wall's edge out and the quad's
 * outline is an island in the face. The face's own cell is matched first;
 * the island is no longer taken for the face because a point inside the
 * face lies in it, and the quad is filled.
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

describe('a quad drawn inside a face across a wall standing on its outline', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('is a face, and a hole of the face round it', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[]): Promise<void> => {
            const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
            expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
        };
        await lines([[4, 1, 1], [6, 3, 1]]);
        await lines([[4, 1, 1], [6, 1, 1], [6, 1, 0], [4, 1, 0], [4, 1, 1]]);
        await lines([[3.1224, 0.5206, 1], [7.5104, 2.9176, 1], [8.9486, 0.2848, 1], [4.5606, -2.1122, 1], [3.1224, 0.5206, 1]]);
        await lines([[4.57895, 0.46165, 1], [6.77295, 1.66015, 1], [7.49205, 0.34375, 1], [5.29805, -0.85475, 1], [4.57895, 0.46165, 1]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const flat = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9));
        const areas = flat.map((f) => computeFaceSurfaceArea(mesh, f)).sort((a, b) => a - b);
        expect(areas.length).toBe(2);
        expect(areas[0]).toBeCloseTo(3.75, 2);
        expect(areas[1]).toBeCloseTo(11.25, 2);
    });
});
