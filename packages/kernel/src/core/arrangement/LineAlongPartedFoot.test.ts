/**
 * A line drawn across a floor along the foot of a sheet standing on it
 * lifts the sheet, divides the floor and sets the sheet back on the new
 * edge (`LiftedFeet`). Where the sheet's corner at the line's end is a
 * vertex of its own beside the floor's (ADR-110 parting), the lift left
 * that corner empty and the foot was read by ends that no longer held it:
 * the route failed and the line stayed loose beside the foot. The foot is
 * now read by the line drawn under it.
 *
 * A rectangle whose last side crosses an arc of a sheet lying in the
 * rectangle's plane: that side is not drawn in another plane, past the
 * arc with no corner there, where the rectangle's own fill could not read
 * the plane.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { drawArc } from '../verbs/arcVerb';
import { activeMesh } from '../verbs/VerbCore';

type P = [number, number, number];

function drawing() {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const lines = async (points: P[]): Promise<void> => {
        const closed = points.length > 3 && points[0].join() === points[points.length - 1].join();
        expect((await drawPolyline(ctx, { points: closed ? points.slice(0, -1) : points, closed })).ok).toBe(true);
    };
    const arc = async (start: P, through: P, end: P): Promise<void> => {
        expect((await drawArc(ctx, { start, through, end })).ok).toBe(true);
    };
    return { ctx, lines, arc };
}

describe('a line along a standing sheet\'s foot', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('divides the floor and shares the foot where the sheet\'s corner is parted', async () => {
        const { ctx, lines } = drawing();
        await lines([[1, 3, 2], [6, 3, 2], [6, 5, 2], [1, 5, 2], [1, 3, 2]]);
        await lines([[1, 3, 2], [4, 4.5, 2], [4.2, 5.6, 6], [1, 3, 2]]);
        await lines([[1, 3, 2], [3, 3, 2], [4, 7, 6], [1, 3, 2]]);
        await lines([[1, 3, 2], [5, 5, 2]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const floor = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 2) < 1e-9));
        expect(floor.length).toBe(2);
        // (The foot: one edge, the sheet and both floor faces on it.)
        const at = (x: number, y: number) => (v: { position: { x: number; y: number; z: number } }) => Math.hypot(v.position.x - x, v.position.y - y, v.position.z - 2) < 1e-9;
        const foot = [...mesh.halfEdges.values()].find((h) => at(1, 3)(h.twin!.vertex) && at(4, 4.5)(h.vertex));
        expect(foot).toBeDefined();
        expect(new Set(halfEdgesOfEdge(foot!).flatMap((h) => (h.face ? [h.face.id] : []))).size).toBe(3);
    });

    it('leaves a rectangle drawn round an arc in its plane a face', async () => {
        const { ctx, lines, arc } = drawing();
        await lines([[3, 1, 0], [6.5104, 4.5104, 1.9176], [5.0722, 3.0722, 4.5504], [1.5618, -0.4382, 2.6328], [3, 1, 0]]);
        await arc([2, 0, 0], [3.95, 1.35, 1.5], [5, 1.5, 0]);
        await lines([[3, 1, 0], [6, -3, 0]]);
        await lines([[3, 1, 0], [4, 1, 0]]);
        await arc([4, 1, 0], [3.5, 1.5, 0.5], [3, 1, 0]);
        await lines([[3, 1, 0], [6.5104, 2.9176, 0], [3.4794, 0.1224, 0], [3, 1, 0]]);
        await lines([[3, 1, 0], [7, 1, 0], [7, 5, 4], [3, 5, 4], [3, 1, 0]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        // (The rectangle lies in y − z = 1, with the arc's lens: together they cover it.)
        const inPlane = (f: Face) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y - v.position.z - 1) < 1e-9);
        const area = [...mesh.faces.values()].filter(inPlane).reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0);
        expect(area).toBeGreaterThan(4 * 4 * Math.SQRT2 - 1e-6);
    });
});
