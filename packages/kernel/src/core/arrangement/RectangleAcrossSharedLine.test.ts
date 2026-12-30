/**
 * Two sheets that meet along a line share it as one edge
 * (https://github.com/commonplace-technologies/kernel/issues/1561). A
 * standing sheet and a tilted one cross along a line through the corner of
 * a rectangle drawn on the ground, and the ground is divided along that
 * line. A crossing that cut only one sheet, where the other was already
 * divided along the line, gave the cut sheet a copy of the line on corners
 * of its own; a rectangle drawn across the line then stayed lines. Now the
 * copy joins the line, an edge with four faces round it, and the rectangle
 * gets its faces (decision 2026-11-28: two sheets whose crossing stops
 * inside one share one line).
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

describe('a rectangle drawn across a line two sheets meet along', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('gets its faces', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[]): Promise<void> => {
            const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
            expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
        };
        await lines([[0, 0, 0], [1, 0.5, 0], [2.2, 2.1, 4], [1.2, 1.6, 4], [0, 0, 0]]);
        await lines([[-2.04284, -1.26112, -0.9588], [3.06426, 1.89168, 1.4382], [3.92874, 1.44632, -2.0722], [-1.17836, -1.70648, -4.4692], [-2.04284, -1.26112, -0.9588]]);
        await lines([[0, 0, 0], [3, -3, -3]]);
        await lines([[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0], [0, 0, 0]]);
        await lines([[0.5, 0.25, 0], [1.5, 0.25, 0], [1.5, 0.75, 0], [0.5, 0.75, 0], [0.5, 0.25, 0]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const ground = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9));
        // (The rectangle and the ground round it, each halved by the line.)
        expect(ground.map((f) => computeFaceSurfaceArea(mesh, f)).sort((a, b) => a - b).map((a) => +a.toFixed(3))).toEqual([0.25, 0.25, 0.75, 0.75]);
    });
});
