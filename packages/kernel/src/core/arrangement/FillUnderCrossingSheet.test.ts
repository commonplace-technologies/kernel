/**
 * A sheet that passes through a plane, its corner in the plane, leaves the
 * regions drawn round that corner to be filled as if it were not there: it
 * meets each only at the corner or along the loose line where it crosses
 * the plane (tool soak, seed 29).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';

type P = readonly [number, number, number];
type Line = readonly [P, P];

const loop = (...ps: P[]): Line[] => ps.map((p, i) => [p, ps[(i + 1) % ps.length]] as const);
/** A sheet through the ground at (0, 0, 0), which crosses it along y = x, off to (2.5, 2.5, 0). */
const STANDING = loop([0, 0, 0], [3, 1, 2], [5, 5, 0], [2, 4, -2]);
/** Four squares of the ground round the origin. */
const QUARTERS: Line[][] = [
    loop([0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]),
    loop([0, 0, 0], [0, 2, 0], [-2, 2, 0], [-2, 0, 0]),
    loop([0, 0, 0], [-2, 0, 0], [-2, -2, 0], [0, -2, 0]),
    loop([0, 0, 0], [0, -2, 0], [2, -2, 0], [2, 0, 0]),
];
const FRAMES: { name: string; place: (p: P) => Vector3 }[] = [
    { name: 'on the ground', place: (p) => new Vector3(...p) },
    { name: 'tilted, off the origin', place: (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(30, -12, 5)) },
];

function drawAll(place: (p: P) => Vector3, lines: readonly Line[], mesh = new HalfEdgeMesh()): HalfEdgeMesh {
    for (const [a, b] of lines) {
        const va = resolveDrawVertex(mesh, place(a));
        const vb = resolveDrawVertex(mesh, place(b));
        if (!mesh.findHalfEdge(va, vb)) sketchDrawSegment(mesh, va, vb);
    }
    return mesh;
}

/** The areas of the faces lying in the placed ground, sorted. */
function groundAreas(mesh: HalfEdgeMesh, place: (p: P) => Vector3): string[] {
    const o = place([0, 0, 0]);
    const n = place([0, 0, 1]).sub(o);
    const flat = (f: Face) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.clone().sub(o).dot(n)) < 1e-6);
    return [...mesh.faces.values()].filter(flat).map((f) => {
        const ps = mesh.getFaceVertices(f).map((v) => v.position.clone().sub(o));
        const sum = ps.reduce((s, p, i) => s.add(p.clone().cross(ps[(i + 1) % ps.length])), new Vector3());
        return Math.abs(sum.dot(n) / 2).toFixed(4);
    }).sort();
}

describe.each(FRAMES)('regions round the corner of a sheet through their plane ($name)', ({ place }) => {
    it.each([[[0, 1, 2, 3]], [[1, 2, 3, 0]], [[2, 0, 1, 3]], [[3, 2, 1, 0]], [[2, 3, 0, 1]], [[1, 3, 0, 2]]])('squares drawn in the order %j are all filled', (order) => {
        const squares = order.flatMap((i) => QUARTERS[i]);
        const mesh = drawAll(place, [...STANDING, ...squares]);
        expect(groundAreas(mesh, place)).toEqual(groundAreas(drawAll(place, squares), place));
        expect(mesh.faces.size).toBe(5);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a loose line over an edge beside the region, from other vertices, does not keep it open', () => {
        const floor = loop([0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]);
        const mesh = drawAll(place, floor);
        const over = [mesh.addVertex(place([1, 4, 0])), mesh.addVertex(place([5, 4, 0]))] as const;
        mesh.makeFaceEdge(over[0], over[1], true);
        drawAll(place, [[[6, 4, 0], [6, 7, 0]], [[6, 7, 0], [0, 7, 0]], [[0, 7, 0], [0, 4, 0]]], mesh);
        expect(groundAreas(mesh, place)).toEqual(['18.0000', '24.0000']);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('another sheet on an edge of the plane at that corner stays on it', () => {
        const mesh = drawAll(place, [
            ...loop([4, 4, 0], [5, 4, 0], [5, 5, 0], [4, 5, 0]),
            ...loop([4, 4, 0], [4, 6.632747685671118, 1.438276615812609], [4, 4.39815702328617, 1.3570081004945758]),
            // Stands on the square's diagonal, one edge of three faces.
            ...loop([4, 4, 0], [6, 6, 0], [6, 6, -2], [4, 4, -2]),
            ...loop([2, 1, 0], [5, 1, 0], [5, 5, 0], [2, 5, 0]),
        ]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(groundAreas(mesh, place)).toEqual(['0.5000', '0.5000', '11.0000']);
    });
});
