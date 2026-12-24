/**
 * A sheet standing through a flat face leaves the line where the two cross
 * as a loose line of its own, over the face's edges but from other
 * vertices. A line drawn on the face beside it is still the arrangement's
 * (tool soak, seed 29): the loose copy divides nothing there, and stays.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { isDetachedWire } from '../half-edge/VertexRing';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

type P = readonly [number, number, number];

/**
 * A 6 × 4 sheet on the ground divided at x = 2, a sheet standing through it
 * from that line's lower end, and the line the two share as two loose
 * pieces of the standing sheet's own.
 */
function crossedSheet(place: (p: P) => Vector3, middle: P, end: P): { mesh: HalfEdgeMesh; copy: readonly Vertex[]; draw: (a: P, b: P) => string[] } {
    const mesh = new HalfEdgeMesh();
    const draw = (a: P, b: P): string[] => {
        const tally: string[] = [];
        setEngineTally((e) => tally.push(e));
        try {
            sketchDrawSegment(mesh, resolveDrawVertex(mesh, place(a)), resolveDrawVertex(mesh, place(b)));
        } finally {
            setEngineTally(null);
        }
        return tally.filter((e) => e.startsWith('draw:'));
    };
    const outline: P[] = [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]];
    outline.forEach((p, i) => draw(p, outline[(i + 1) % 4]));
    const standing: P[] = [[2, 0, 0], [5, 3, 3], [3, 5, 1], [0, 2, -2]];
    standing.forEach((p, i) => draw(p, standing[(i + 1) % 4]));
    draw([2, 0, 0], [2, 4, 0]);
    const copy = [mesh.findVertexAt(place([2, 0, 0]))!, mesh.addVertex(place(middle)), mesh.addVertex(place(end))];
    mesh.makeFaceEdge(copy[0], copy[1], true);
    mesh.makeFaceEdge(copy[1], copy[2], true);
    return { mesh, copy, draw };
}

const FRAMES: { name: string; place: (p: P) => Vector3 }[] = [
    { name: 'on the ground', place: (p) => new Vector3(...p) },
    { name: 'tilted, off the origin', place: (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(30, -12, 5)) },
];

describe.each(FRAMES)('a loose line over a face\'s edge, from other vertices ($name)', ({ place }) => {
    it.each([['part of it', [2, 3, 0]], ['all of it', [2, 4, 0]]] as const)('%s: a line on the face beside it divides the face on the arrangement route', (_name, end) => {
        const { mesh, copy, draw } = crossedSheet(place, [2, 2, 0], end);
        expect(mesh.faces.size).toBe(3);
        expect(draw([4, 0, 0], [4, 4, 0])).toEqual(['draw:routed']);
        expect(mesh.faces.size).toBe(4);
        for (const k of [0, 1]) {
            const kept = mesh.findHalfEdge(copy[k], copy[k + 1]);
            expect(kept && isDetachedWire(kept)).toBe(true);
        }
        expect(validateMesh(mesh)).toEqual([]);
    });
});
