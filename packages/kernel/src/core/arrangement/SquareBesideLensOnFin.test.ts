/**
 * A square whose side runs along an edge that a standing sheet and a lens
 * already share gets its face: drawing 7724 of the random drawings
 * (https://github.com/commonplace-technologies/kernel/issues/1449). A
 * tilted rectangle ends on the line x = 4 of the plane z = 2; a circle and
 * a larger arc in that plane follow, the arc closing a lens against the
 * rectangle's edge. The square drawn beside the edge then closes a region
 * whose loop runs along both circles, and the faces on them are wound
 * against each other: the region takes corners of its own.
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

describe('a square beside an edge a sheet and a lens share', () => {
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
        await lines([[4, 3, 2], [4, 6, 2], [3, 6, 1.5], [3, 3, 1.5], [4, 3, 2]]);
        await arc([4, 3, 2], [5, 4, 2], [6, 3, 2]);
        await arc([6, 3, 2], [5, 2, 2], [4, 3, 2]);
        await arc([4, 3, 2], [4.7964, 5.714, 2], [7.5104, 4.9176, 2]);
        await lines([[4, 3, 2], [5, 3, 2], [5, 5, 2], [4, 5, 2], [4, 3, 2]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const flat = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 2) < 1e-9));
        // (The circle, the lens, and the square less the quarter of the
        // circle it holds: the square's part outside the circle is 2 - π/4.)
        expect(flat.reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0)).toBeCloseTo(Math.PI + 0.317 + 2 - Math.PI / 4, 2);
    });
});
