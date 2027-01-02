/**
 * A flat region that lines and arcs close beside sheets of other planes gets
 * its face. Each of these, cut down from a random drawing, ended with the
 * region open.
 */
import { beforeAll, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { activeMesh } from '../verbs/VerbCore';
import { drawArc } from '../verbs/arcVerb';
import { drawPolyline } from '../verbs/lineVerb';

type P = [number, number, number];
type Step = { arc: boolean; points: P[] };
const line = (...points: P[]): Step => ({ arc: false, points });
const arc = (...points: P[]): Step => ({ arc: true, points });

beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); }, 60_000);

const drawings: Array<[string, Step[], P[]]> = [
    ["closed by a line that got its two faces in another plane: an arc's chord", [
        line([4, 0, 1], [6.2, 2.1, 5]),
        arc([4, 0, 1], [4.5, 0.5, 1.25], [4, 1, 1]),
        line([0, 0, 0], [0, 1, 1]),
        line([2.2448, -0.9588, 1], [6.6328, 1.4382, 1], [5.674, 3.1934, 1], [1.286, 0.7964, 1], [2.2448, -0.9588, 1]),
        line([4, 0, 1], [6, -1, 1]),
        line([4, 0, 1], [4, 3, 1]),
    ], [[4.225, 0.5, 1.1125]]],
    ['closed by a line along an edge two half discs share', [
        line([0, 0, 0], [4, 0, 0], [4, -4, -4], [0, -4, -4], [0, 0, 0]),
        line([0, 0, 0], [4, 4, 0]),
        arc([0, 0, 0], [0, 2, 2], [0, 4, 0]),
        arc([0, 4, 0], [0, 2, -2], [0, 0, 0]),
        line([0, 0, 0], [2, 0, 0], [2, -1, 0], [0, -1, 0], [0, 0, 0]),
        line([0, 0, 0], [2, 0, 0], [2, 4, 0], [0, 4, 0], [0, 0, 0]),
    ], [[1, 2.5, 0]]],
    ["beside another sheet's edge on the same line", [
        arc([0, 3, 1], [0.5, 3.5, 1.25], [1, 4, 1]),
        line([0, 3, 1], [4, 0, 1]),
        line([0, 3, 1], [3.5104, 6.5104, 2.9176], [2.3158, 5.3158, -1.1534], [0, 3, 1]),
        line([0, 3, 1], [2, 3, 1], [2, 7, 1], [0, 7, 1], [0, 3, 1]),
        line([-1, 3, 1], [3, 3, 1], [3, 0, 1], [-1, 0, 1], [-1, 3, 1]),
    ], [[0.978, 1.133, 1], [1.522, 2.429, 1]]],
    ['beside a sheet whose corners lie along one of its sides', [
        line([0, 3, 0], [1.7552, 3, 0.9588], [4.5504, 3, -2.0722], [0, 3, 0]),
        line([0, 3, 0], [2, 3, 0], [2, 3, -3], [0, 3, 0]),
        line([0, 3, 0], [0.9588, 4.7552, 0.4794], [-1.674, 6.1934, -0.837], [-2.6328, 4.4382, -1.3164], [0, 3, 0]),
        line([-0.4185, 3.79835, -0.20925], [0.0609, 4.67595, 0.03045], [-1.2555, 5.39505, -0.62775], [-1.7349, 4.51745, -0.86745], [-0.4185, 3.79835, -0.20925]),
        line([0, 3, 0], [-0.4185, 3.79835, -0.20925]),
        line([-2, 3, 0], [4, 3, 0], [4, 1, -2], [-2, 1, -2], [-2, 3, 0]),
        line([-1.7552, 3, -0.9588], [0.8776, 3, 0.4794], [0.3982, 3, 1.357], [-2.2346, 3, -0.0812], [-1.7552, 3, -0.9588]),
        line([0, 3, 0], [4, 3, 0], [4, 5, 0], [0, 5, 0], [0, 3, 0]),
    ], [[1.978, 3.25, 0]]],
];

it.each(drawings)('a region %s', async (_name, steps, inside) => {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    for (const { arc: curved, points } of steps) {
        const closed = points.length > 3 && String(points[0]) === String(points[points.length - 1]);
        const drawn = curved ? await drawArc(ctx, { start: points[0], through: points[1], end: points[2] })
            : await drawPolyline(ctx, closed ? { points: points.slice(0, -1), closed: true } : { points });
        expect(drawn.ok).toBe(true);
    }
    const mesh = activeMesh(ctx);
    for (const at of inside) {
        const p = new Vector3(...at);
        const over = [...mesh.faces.values()].filter((f) => {
            const n = flatFaceNormal(mesh, f);
            return n && Math.abs(n.dot(p.clone().sub(f.outerLoop!.vertex.position))) < 1e-3 && mesh.pointInFaceTrimmed(p, f);
        });
        expect(over).toHaveLength(1);
    }
    expect(validateMesh(mesh, '+1')).toEqual([]);
});
