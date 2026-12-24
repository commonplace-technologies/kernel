/**
 * A straight line inside a flat face whose plane cannot be read as one
 * arrangement is divided in that face alone (`tryFaceDraw`), and a line
 * that only shares its ends with a face does not divide it. Found by the
 * fuzz soak: `drawPlainLine` divided flat faces no route had taken, twice
 * into parts that were not the face.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

type P = readonly [number, number, number];

beforeAll(async () => { await loadKernel(); }, 60_000);

/** Draws each open polyline, one segment at a time; returns the draw events of the last segment. */
function draw(mesh: HalfEdgeMesh, ...lines: P[][]): string[] {
    let tally: string[] = [];
    for (const line of lines) {
        for (let i = 0; i + 1 < line.length; i++) {
            const a = resolveDrawVertex(mesh, new Vector3(...line[i]));
            const b = resolveDrawVertex(mesh, new Vector3(...line[i + 1]));
            if (a === b || mesh.findHalfEdge(a, b)) continue;
            tally = [];
            setEngineTally((e) => tally.push(e));
            try { sketchDrawSegment(mesh, a, b); } finally { setEngineTally(null); }
        }
    }
    return tally.filter((e) => e.startsWith('draw:') || e.startsWith('divide:'));
}

const area = (mesh: HalfEdgeMesh, f: Face): number => {
    const ps = mesh.getFaceVertices(f).map((v) => v.position);
    return ps.reduce((s, p, i) => s.add(p.clone().cross(ps[(i + 1) % ps.length])), new Vector3()).length() / 2;
};
const groundAreas = (mesh: HalfEdgeMesh): number[] => [...mesh.faces.values()]
    .filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9))
    .map((f) => +area(mesh, f).toFixed(6)).sort((a, b) => a - b);

/** Drawn in this order, the last line crosses a face at whose corner (3, 2, 0) a wall stands and two loose lines leave outside it. */
const PINCHED: P[][] = [
    [[0, 0, 0], [2.6327476856711183, 1.438276615812609, 0], [4.071024301483727, -1.1944710698585093, 0], [0, 0, 0]],
    [[1, 0, 0], [2.7551651237807455, 0.958851077208406, 0], [3.7140162009891515, -0.7963140465723395, 0]],
    [[1.958851077208406, -1.7551651237807455, 0], [1, 0, 0]],
    [[2, 0, 0], [3, 1, 0], [5, 3, -3], [2, 0, 0]],
    [[3, 2, 0], [7, 6, 0], [7, 6, 1], [3, 2, 1], [3, 2, 0]],
    [[1, 2, 0], [4, 2, 0], [4, -2, 0]],
    [[1, -2, 0], [1, 2, 0]],
    [[2, 3, 0], [3, 3, 0], [3, 0, 0], [2, 3, 0]],
    [[2, 0, 0], [4, 0, 0]],
];

describe('a line across one flat face', () => {
    it('beside an edge a wall stands on and another hangs from, in a plane whose faces also meet along a free edge: divides its face, on a route', () => {
        const mesh = new HalfEdgeMesh();
        draw(mesh,
            [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [0, 0, 0]],
            [[2, 0, 0], [2, 2, 0], [2, 4, 0]],
            [[2, 2, 0], [2, 2, 3], [2, 0, 3], [2, 0, 0]],
            [[2, 2, 0], [2, 2, -3], [2, 0, -3], [2, 0, 0]]);
        expect(mesh.faces.size).toBe(4);
        expect(draw(mesh, [[0, 1, 0], [1, 0, 0]])).toEqual(['draw:routed']);
        expect(groundAreas(mesh)).toEqual([0.5, 7.5, 8]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('takes in no loose lines beyond a corner where a wall stands', () => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...PINCHED.slice(0, -1));
        const before = groundAreas(mesh).reduce((s, a) => s + a, 0);
        draw(mesh, PINCHED[PINCHED.length - 1]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(groundAreas(mesh).reduce((s, a) => s + a, 0)).toBeGreaterThanOrEqual(before - 1e-6);
    });
});
