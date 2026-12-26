/**
 * An arc drawn over a chord that is already drawn bounds the flat region
 * between the two, also where another line leaves the chord and comes back
 * to it out of the arc's plane.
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

function sketch() {
    const mesh = new HalfEdgeMesh();
    const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
    return {
        mesh,
        lines: (...points: P[]) => {
            points.slice(1).forEach((p, i) => {
                const a = at(points[i]);
                const b = at(p);
                if (a !== b && !mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
            });
        },
        arc: (start: P, through: P, end: P) => {
            const a = at(start);
            const b = at(end);
            sketchDrawCurve(mesh, a, b, arcFromThreePoints(a.position, new Vector3(...through), b.position), true);
        },
    };
}

/** The corners of each face, sorted. */
const corners = (mesh: HalfEdgeMesh): string[] => [...mesh.faces.values()]
    .map((f) => mesh.getFaceVertices(f).map((v) => v.position.toArray().map((x) => +x.toFixed(2)).join()).sort().join(' '))
    .sort();

describe('an arc over its chord', () => {
    it('is not closed as a curved face through a corner off the plane', () => {
        const { mesh, lines, arc } = sketch();
        lines([3, 4, 0], [3.8776, 4, 0.4794], [6.5916, 4, -0.317], [3, 4, 0]);
        lines([3, 4, 0], [5, 4, 0], [6, 7, 0], [3, 4, 0]);
        lines([3, 4, 0], [4, 4, 0], [3, 7, 0], [3, 4, 0]);
        lines([3, 4, 0], [7, 4, 0]);
        const before = new Set(corners(mesh));
        arc([7, 4, 0], [5, 3, 0], [3, 4, 0]);
        // (The flat region is a face, though its chord's edges bound several already.)
        expect(corners(mesh).filter((c) => !before.has(c))).toEqual(['3,4,0 4,4,0 5,4,0 5.51,4,0 7,4,0']);
        lines([6, 4, 0], [6, 0, 0]);
        expect(corners(mesh).filter((c) => !before.has(c))).toEqual([
            '3,4,0 4,4,0 5,4,0 5.51,4,0 6,3.21,0 6,4,0', '6,3.21,0 6,4,0 7,4,0',
        ]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
