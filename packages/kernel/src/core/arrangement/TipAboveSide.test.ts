/**
 * A line's end that stands straight below a face's side is not on that
 * side. Read in the face's plane alone it was, and the last line of a
 * triangle hung from a sheet's side was refused.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { arcFromThreePoints } from '../math/ArcMath';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawCurve, sketchDrawSegment } from './ArrangementFaceSync';

type P = readonly [number, number, number];

beforeAll(async () => {
    await loadKernel();
    await loadCurveIntersectionSolver();
}, 60000);

describe('a line to a point straight below a side of a face', () => {
    it('closes a triangle hung from a square beside two circles', () => {
        const mesh = new HalfEdgeMesh();
        const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
        const arc = (start: P, through: P, end: P): void => {
            const a = at(start);
            const b = at(end);
            sketchDrawCurve(mesh, a, b, arcFromThreePoints(a.position, new Vector3(...through), b.position), true);
        };
        const lines = (...points: P[]): void => {
            points.slice(1).forEach((p, i) => {
                const a = at(points[i]);
                const b = at(p);
                if (a !== b && !mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
            });
        };
        arc([0, 1, 1], [2.6, 2.8, 3], [4, 3, 1]);
        arc([4, 3, 1], [1.4, 1.2, -1], [0, 1, 1]);
        arc([0, 1, 1], [1.5, 2.5, 1], [3, 1, 1]);
        arc([3, 1, 1], [1.5, -0.5, 1], [0, 1, 1]);
        lines([0, 1, 1], [1, 1, 1], [1, 2, 1], [0, 2, 1], [0, 1, 1]);
        const before = mesh.faces.size;
        // Its corner (1, 1, 0) lies under the square's side.
        lines([0, 1, 1], [2, 1, 1], [1, 1, 0], [0, 1, 1]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBeGreaterThan(before);
        const triangle = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).some((v) => v.position.z === 0));
        expect(triangle).toHaveLength(1);
    });
});
