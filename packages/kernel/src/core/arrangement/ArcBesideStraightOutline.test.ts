/**
 * An arc that closes a region with a straight run of a face's outline
 * fills it: drawing 8557 of the random drawings
 * (https://github.com/commonplace-technologies/kernel/issues/1449). A
 * floor along y = 0 holds a line from (3, 0, 0) to (7, 0, 0). Two arcs in
 * the plane y = z then close a loop through (3, 0, 0). The second crosses
 * the line at about (6.02, 0, 0) and divides the loop there: above the
 * line a face, below it a region of the arc and two pieces of the line,
 * each a side of that face. The region lies beside the face, no opening
 * of it, and takes its own face.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { drawArc } from '../verbs/arcVerb';
import { activeMesh } from '../verbs/VerbCore';

type P = [number, number, number];

describe('an arc closing a region with a straight run of a face outline', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('fills the region beside the face', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[]): Promise<void> => {
            const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
            expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
        };
        const arc = async (start: P, through: P, end: P): Promise<void> => {
            expect((await drawArc(ctx, { start, through, end })).ok).toBe(true);
        };
        await lines([[3, 0, 0], [7, 0, 0]]);
        await arc([7, 0, 0], [5, -1, 0], [3, 0, 0]);
        await lines([[3, 0, 0], [6, 0, 0], [6, -1, 0], [3, -1, 0], [3, 0, 0]]);
        await arc([3, 0, 0], [3.5973, 2.0355, 2.0355], [5.6328, 1.4382, 1.4382]);
        await arc([5.6328, 1.4382, 1.4382], [5.0355, -0.5973, -0.5973], [3, 0, 0]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const tilted = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y - v.position.z) < 1e-9));
        expect(tilted).toHaveLength(2);
        // (The loop of the two arcs, as one face before the line divided it.)
        expect(tilted.reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0)).toBeCloseTo(11.151, 2);
    });
});
