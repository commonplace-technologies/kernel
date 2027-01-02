/**
 * A rectangle drawn round the end of a standing sheet's foot gets its face,
 * whichever corner it is drawn from and however many edges the foot has
 * (two walls side by side). It stayed open where the foot had more than one
 * edge, and on a floor where its last side was the one away from the foot.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { activeMesh } from '../verbs/VerbCore';
import { drawPolyline } from '../verbs/lineVerb';

type P = [number, number, number];

beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); }, 60_000);

const closed = async (ctx: MeshHostContext, points: P[]) => expect((await drawPolyline(ctx, { points, closed: true })).ok).toBe(true);

const feet: Array<[string, Array<[number, number, number, number]>]> = [
    ['one wall', [[1, 4, 1, 7]]],
    ['two walls in line', [[1, 4, 1, 6], [1, 6, 1, 7]]],
    ['two walls at an angle', [[1, 4, 1, 6], [1, 6, 1.5, 6]]],
    ['three walls at a point', [[1, 4, 1, 6], [1, 6, 1.5, 7], [1, 6, 0.5, 7]]],
];

describe.each(feet)('a rectangle round the foot of %s', (_name, walls) => {
    describe.each([[0, 1], [2, 1], [0, -1]])('at z = %d, the walls going %d', (z, up) => {
        const cases = [true, false].flatMap((floor) => [0, 1, 2, 3].flatMap((from) => [false, true].map((back) => [floor, from, back] as const)));
        it.each(cases)('gets its face (on a floor: %s, drawn from corner %d, the other way round: %s)', async (floor, from, back) => {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            if (floor) await closed(ctx, [[-2, 2, z], [4, 2, z], [4, 10, z], [-2, 10, z]]);
            for (const [x0, y0, x1, y1] of walls) await closed(ctx, [[x0, y0, z], [x1, y1, z], [x1, y1, z + up], [x0, y0, z + up]]);
            const corners: P[] = [[0, 5, z], [2, 5, z], [2, 8, z], [0, 8, z]];
            const order = [...corners.slice(from), ...corners.slice(0, from)];
            await closed(ctx, back ? order.reverse() : order);
            const mesh = activeMesh(ctx);
            const level = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - z) < 1e-9));
            const areas = level.map((f) => Number(computeFaceSurfaceArea(mesh, f).toFixed(6))).sort((a, b) => b - a);
            expect(areas).toEqual(floor ? [42, 6] : [6]);
            expect(mesh.faces.size).toBe(level.length + walls.length);
            expect(validateMesh(mesh, '+1')).toEqual([]);
        });
    });
});
