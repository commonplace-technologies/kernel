/**
 * Sweeping a chain of edges out of its plane makes the face of each edge,
 * and returns it, whatever else meets the chain; or the sweep is refused
 * with a reason and nothing changes. In most of the drawings here a sweep
 * once left a face out, or put it on another edge between the same two
 * corners, and was returned as done all the same.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawCurve, sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { MeshHistory } from '../commands/MeshHistory';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { type HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { distanceToEdgeCurve } from '../half-edge/SplitPiece';
import { loadKernel } from '../kernelLoad';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { chainLiftStep, type OffsetNotice } from './OffsetCore';
import { edgeEndpoints, openPlanarChain } from './OffsetOperands';

beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); }, 60_000);

type P = [number, number, number];
interface Drawing {
    what: string;
    /** Polylines, and arcs by start, a point on the way and end, in drawing order. */
    draw: ({ line: P[] } | { arc: [P, P, P] })[];
    /** The middles of the chain's edges. */
    chainAt: P[];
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

function chainAt(mesh: HalfEdgeMesh, middles: P[]) {
    const edges = middles.map((p) => [...mesh.halfEdges.values()].find((h) => h.twin && middle(mesh, h).distanceTo(new Vector3(...p)) < 1e-3)!);
    return openPlanarChain(mesh, edges)!;
}

function lift(mesh: HalfEdgeMesh, input: Parameters<typeof chainLiftStep>[1]) {
    const notices: OffsetNotice[] = [];
    const history = new MeshHistory();
    const step = chainLiftStep(mesh, input, {
        notify: (n) => notices.push(n), formatDistance: (d) => d.toFixed(3), execute: (command) => history.execute(command),
    });
    return { ...step, notices };
}

const drawings: Drawing[] = [
    {
        what: 'a line and the arc it crosses, from the same corner',
        draw: [{ arc: [[0, 4, 2], [1.5, 3.25, 2], [3, 4, 2]] }, { line: [[0, 4, 2], [2, 3, 2]] }],
        chainAt: [[0.75, 3.625, 2], [2.3385, 3.4479, 2]], by: [0, 0, 0.58],
    },
    {
        what: 'an arc cut by a line: the arc\'s piece over the line\'s, and the piece after it',
        draw: [{ arc: [[2, 2, 0], [3, 3, 0], [4, 2, 0]] }, { line: [[5, 6, 0], [2, 2, 0]] }],
        chainAt: [[2.2, 2.6, 0], [3.6, 2.8, 0]], by: [0.68, 0.24, -2.17],
    },
    {
        what: 'an arc cut in two by a line in another plane',
        draw: [{ line: [[1, 2, 0], [2, 2, -3]] }, { arc: [[0, 2, 0], [1, 2, -0.5], [2, 2, 0]] }],
        chainAt: [[0.5153, 2, -0.4022], [1.6309, 2, -0.3291]], by: [0.01, -0.96, 0.53],
    },
    {
        what: 'an arc and a line, one leaving in the other\'s wall',
        draw: [{ line: [[2, 0, 1], [5, 3, 1]] }, { arc: [[2, 0, 1], [3, 1, 2], [4, 2, 1]] }],
        chainAt: [[3, 1, 2], [4.5, 2.5, 1]], by: [0.55, -0.55, 0],
    },
    {
        what: 'two lines beside an arc from the corner they share',
        draw: [{ arc: [[4, 2, 0], [3.75, 2.5, -0.125], [4, 3, 0]] }, { line: [[4, 2, 0], [8, 2, 0]] }, { line: [[4, 2, 0], [8, 3, 1]] }],
        chainAt: [[6, 2, 0], [6, 2.5, 0.5]], by: [-0.22, 0.61, -0.38],
    },
    {
        what: 'a line crossing the side of the first wall',
        draw: [{ line: [[3, 0, 2], [6, 0, 2]] }, { line: [[3, -1, 2], [3, 0, 2]] }, { line: [[3, 0, 1], [7, 0, -1]] }],
        chainAt: [[4.5, 0, 2], [3, -0.5, 2]], by: [0, 0, -0.9],
    },
    {
        what: 'an edge of a triangle, swept into the triangle\'s plane, and a line down from it',
        draw: [{ line: [[2, 1, 0], [4, 1, 0]] }, { line: [[5, 3, 0], [2, 1, 0]] }, { line: [[4, 1, 0], [4, 1, -1]] }],
        chainAt: [[3, 1, 0], [4, 1, -0.5]], by: [0, 1, 0],
    },
    {
        what: 'an arc whose wall has a side cut in two, and the line after it',
        draw: [{ arc: [[0, 0, 0], [1, 1, 0], [2, 0, 0]] }, { line: [[2, 0, 0], [4, 0, 0]] }, { line: [[2, -1, 1], [2, 1, 1]] }],
        chainAt: [[1, 1, 0], [3, 0, 0]], by: [0, 0, 2],
    },
    {
        what: 'the outline of a square but for one side, a line from its corner',
        draw: [{ line: [[1, 1, 0], [6, 1, 0], [6, -1, 0], [1, -1, 0], [1, 1, 0]] }, { line: [[1, 1, 0], [5, 4, 2]] }],
        chainAt: [[3.5, 1, 0], [6, 0, 0], [3.5, -1, 0]], by: [0, 0, 1.5],
    },
];

describe('A chain swept out of its plane makes the face of each edge', () => {
    it.each(drawings)('$what', ({ draw, chainAt: at, by }) => {
        const mesh = drawn(draw);
        expect(validateMesh(mesh)).toEqual([]);
        const chain = chainAt(mesh, at);
        const offset = new Vector3(...by);
        const feet = chain.edges.map((h) => {
            const { a, b } = edgeEndpoints(h);
            const m = middle(mesh, h).clone();
            return [m, m.clone().add(offset), a.position.clone().addScaledVector(offset, 0.5), b.position.clone().addScaledVector(offset, 0.5)];
        });
        const step = lift(mesh, { vertexIds: chain.vertices.map((v) => v.id), edgeIds: chain.edges.map((h) => h.id), offset });
        expect(step.notices).toEqual([]);
        expect(step.committed).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        // Each edge's face runs along it, along its copy, and up both sides.
        const around = step.made.map((id) => mesh.getFaceHalfEdges(mesh.faces.get(id)!));
        const missing = feet.filter((points) => !around.some((loop) => points.every((p) => loop.some((h) => distanceToEdgeCurve(mesh, h, p) < 1e-4))));
        expect(missing).toEqual([]);
        expect(step.made).toHaveLength(at.length);
    });

    it('a wall whose lower half stands already gets the rest, on both edges', () => {
        const mesh = drawn([{ line: [[0, 0, 0], [4, 0, 0], [4, 3, 0]] }, { line: [[4, 0, 0], [4, 0, 1], [0, 0, 1], [0, 0, 0]] }]);
        const chain = chainAt(mesh, [[2, 0, 0], [4, 1.5, 0]]);
        const step = lift(mesh, { vertexIds: chain.vertices.map((v) => v.id), edgeIds: chain.edges.map((h) => h.id), offset: new Vector3(0, 0, 2) });
        expect(step.notices).toEqual([]);
        expect(step.committed).toBe(true);
        expect(mesh.faces.size).toBe(3);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('A chain with two edges between the same corners', () => {
    const draw: Drawing['draw'] = [{ line: [[0, 0, 0], [2, 0, 0], [2, 3, 0]] }, { arc: [[0, 0, 0], [1, -1, 0], [2, 0, 0]] }];

    it.each([['line', 1, 0], ['arc', 1, -1]] as const)('named by its edges, sweeps the %s', (type, x, y) => {
        const mesh = drawn(draw);
        const chain = chainAt(mesh, [[x, y, 0], [2, 1.5, 0]]);
        const step = lift(mesh, { vertexIds: chain.vertices.map((v) => v.id), edgeIds: chain.edges.map((h) => h.id), offset: new Vector3(0, 0, 1) });
        expect(step.committed).toBe(true);
        const kinds = step.made.map((id) => mesh.getFaceHalfEdges(mesh.faces.get(id)!).filter((h) => h.curve.type === 'arc').length);
        expect(kinds.sort()).toEqual(type === 'arc' ? [0, 2] : [0, 0]);
    });

    it('named by its corners alone is refused, and nothing changes', () => {
        const mesh = drawn(draw);
        const before = JSON.stringify(mesh.toJSON());
        const step = lift(mesh, { vertexIds: chainAt(mesh, [[1, 0, 0], [2, 1.5, 0]]).vertices.map((v) => v.id), offset: new Vector3(0, 0, 1) });
        expect(step.committed).toBe(false);
        expect(step.notices.map((n) => n.detail)).toEqual(['two edges of different shapes run between the same corners of the chain.']);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
