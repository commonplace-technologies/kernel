/**
 * Sweeping an edge makes the face between the edge and its moved copy, and
 * returns it, whatever else meets the edge. Each drawing here once made
 * another face, made none, or did not name the one it made, and the sweep
 * was returned as done all the same.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawCurve, sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { type HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { distanceToEdgeCurve } from '../half-edge/SplitPiece';
import { loadKernel } from '../kernelLoad';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { ladderFin } from './OffsetLadder';

beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); }, 60_000);

type P = [number, number, number];
interface Drawing {
    what: string;
    /** Polylines, and arcs by start, a point on the way and end, in drawing order. */
    draw: ({ line: P[] } | { arc: [P, P, P] })[];
    /** The middles of the edges to sweep by the same vector, in order. */
    edgesAt: P[];
    by: P;
}

const middle = (mesh: HalfEdgeMesh, h: HalfEdge): Vector3 => sampleHalfEdgeUniform(h, 3, mesh)[1];

function drawn(steps: Drawing['draw']): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
    for (const step of steps) {
        if ('arc' in step) {
            const [a, b] = [at(step.arc[0]), at(step.arc[2])];
            sketchDrawCurve(mesh, a, b, arcFromThreePoints(a.position, new Vector3(...step.arc[1]), b.position)!, true);
            continue;
        }
        step.line.slice(1).forEach((q, i) => {
            const [a, b] = [at(step.line[i]), at(q)];
            if (!mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
        });
    }
    return mesh;
}

const drawings: Drawing[] = [
    {
        what: 'an arc over a drawn chord',
        draw: [{ line: [[4, 1, 0], [4, 3, 4]] }, { line: [[4, 1, 0], [8, 1, 0]] }, { arc: [[8, 1, 0], [6, 2, 0], [4, 1, 0]] }],
        edgesAt: [[6, 2, 0]], by: [0.64, 0.61, 1.73],
    },
    ...([0.5, -0.5] as const).map((z): Drawing => ({
        what: `the ${z > 0 ? 'upper' : 'lower'} of two arcs with the same ends`,
        draw: [
            { arc: [[0, 3, 0], [0.5, 3, 0.5], [1, 3, 0]] }, { arc: [[1, 3, 0], [0.5, 3, -0.5], [0, 3, 0]] },
            { line: [[0, 3, 0], [1, 4, 0], [2, 1, 0]] },
        ],
        edgesAt: [[0.5, 3, z]], by: [0.99, -1.9, 1.79],
    })),
    {
        what: 'an arc from a triangle\'s corner, a loose line at the arc',
        draw: [
            { arc: [[3, 1, 2], [4, 1.5, 2], [5, 1, 2]] }, { line: [[3, 1, 2], [6, 1, 2], [6, -2, 2], [3, 1, 2]] },
            { line: [[4, 2, 1], [5, 3, 5]] },
        ],
        edgesAt: [[4, 1.5, 2]], by: [-1.06, 0.89, -0.91],
    },
    {
        what: 'a loose arc from the corner of a standing square',
        draw: [{ line: [[1, 0, 0], [1, 2, 0], [1, 2, 4], [1, 0, 4], [1, 0, 0]] }, { arc: [[1, 0, 0], [3, 2, 0], [5, 0, 0]] }],
        edgesAt: [[3, 2, 0]], by: [0.62, 0.14, 1.68],
    },
    {
        what: 'an edge of a triangle with two loose lines at its corner',
        draw: [{ line: [[3, 3, 2], [5, 5, 2], [4, 4, 5], [3, 3, 2]] }, { line: [[3, 3, 2], [5.5516, 6.6728, 2]] }, { line: [[3, 3, 2], [3.8, 2.4, -2]] }],
        edgesAt: [[4, 4, 2]], by: [-1.66, 0.16, 0.16],
    },
    {
        what: 'an edge of a triangle in the corner of two other sheets',
        draw: [
            { line: [[0, 3, 2], [3, 3, 2], [3, 3, 5], [0, 3, 5], [0, 3, 2]] }, { line: [[0, 3, 2], [3, 3, 2], [0, 5, 4], [0, 3, 2]] },
            { line: [[0, 3, 2], [2, 3, 2], [0, 1, 2], [0, 3, 2]] },
        ],
        edgesAt: [[1, 2, 2]], by: [0.15, -1.73, -1.52],
    },
    {
        what: 'side by side: a square\'s edges and a loose line from its corner',
        draw: [{ line: [[1, 1, 0], [6, 1, 0], [6, -1, 0], [1, -1, 0], [1, 1, 0]] }, { line: [[1, 1, 0], [5, 4, 2]] }],
        edgesAt: [[3.5, 1, 0], [3, 2.5, 1], [1, 0, 0], [3.5, -1, 0]], by: [1.88, -1.41, -1.1],
    },
    {
        what: 'side by side: two edges of a square and two loose lines at one corner',
        draw: [{ line: [[3, 3, 0], [3, 5, 0], [3, 5, 4], [3, 3, 4], [3, 3, 0]] }, { line: [[3, 3, 0], [6.6, 5.3, 2]] }, { line: [[3, 3, 0], [4, 3, -4]] }],
        edgesAt: [[3.5, 3, -2], [3, 3, 2], [4.8, 4.15, 1], [3, 4, 0]], by: [-1.23, 0.78, -0.36],
    },
    {
        what: 'side by side: a chord and its arc, which nearly lies in the chord\'s wall',
        draw: [{ line: [[0, 1, 0], [1, 2, 0]] }, { arc: [[1, 2, 0], [0.5, 1.5, -0.5], [0, 1, 0]] }, { line: [[0, 1, 0], [-0.56, 4.11, 0]] }],
        edgesAt: [[0.5, 1.5, 0], [0.5, 1.5, -0.5], [-0.28, 2.555, 0]], by: [0.32, 0.18, -1.83],
    },
];

describe('ladderFin: the face of a swept edge', () => {
    it.each(drawings)('$what', ({ draw, edgesAt, by }) => {
        const mesh = drawn(draw);
        const offset = new Vector3(...by);
        for (const edgeAt of edgesAt) {
            const at = new Vector3(...edgeAt);
            const edge = [...mesh.halfEdges.values()].find((h) => h.face === null && middle(mesh, h).distanceTo(at) < 1e-6);
            expect(edge).toBeDefined();
            const [a, b] = [edge!.twin!.vertex.position.clone(), edge!.vertex.position.clone()];
            const faces = mesh.faces.size;

            const id = ladderFin(mesh, edge!, offset);

            const face = mesh.faces.get(id ?? '');
            expect(face).toBeDefined();
            expect(mesh.faces.size).toBe(faces + 1);
            const outline = mesh.getFaceHalfEdges(face!);
            // The edge, its copy and the two sides, each at its middle.
            for (const p of [at, at.clone().add(offset), a.addScaledVector(offset, 0.5), b.addScaledVector(offset, 0.5)]) {
                expect(Math.min(...outline.map((h) => distanceToEdgeCurve(mesh, h, p)))).toBeLessThan(1e-6);
            }
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});
