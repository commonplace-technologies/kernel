/**
 * A circle drawn round a small lens that touches it at one corner gets its
 * face: drawing 4148 of the random drawings
 * (https://github.com/commonplace-technologies/kernel/issues/1449). A
 * triangle stands on the floor along (3, 2, 0)-(5, 2, 0); an arc from
 * (3, 2, 0) crosses that foot and closes a lens with it. A circle through
 * (3, 2, 0) round both then needs corners of its own beside the foot, and
 * its loop comes back to (3, 2, 0) round the lens. The circle's face and
 * the lens cover the circle.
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

describe('a circle round a lens that touches it at a corner', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('gets its face', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[]): Promise<void> => {
            const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
            expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
        };
        const arc = async (start: P, through: P, end: P): Promise<void> => {
            expect((await drawArc(ctx, { start, through, end })).ok).toBe(true);
        };
        await lines([[3, 2, 0], [5, 2, 0], [6, 5, 3], [3, 2, 0]]);
        await lines([[1, 2, 0], [2.6, 3.3, 2]]);
        await lines([[4, 1, 2], [8, 5, 5]]);
        await arc([3, 2, 0], [4.67595, 2.0609, 0], [5.6328, 3.4382, 0]);
        await arc([3, 2, 0], [5, 4, 0], [7, 2, 0]);
        await arc([7, 2, 0], [5, 0, 0], [3, 2, 0]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const flat = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9));
        expect(flat).toHaveLength(2);
        // (The circle is 4π; the lens is one of the two.)
        expect(flat.reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0)).toBeCloseTo(4 * Math.PI, 2);
    });
});
