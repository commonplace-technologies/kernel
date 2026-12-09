/**
 * `cellCutsThroughSolid`: a flat loop is a solid's cross-section when edges
 * off its plane reach over it from both sides.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import type { Cell } from './Arrangement2D';
import { cellCutsThroughSolid } from './CrossSection';
import { SKETCH_FRAME } from './CurveFrame';
import { projectToPlane } from './PlanarClusters';

/** A mesh of bare edges (no faces) between `points`. */
function wires(points: readonly [number, number, number][], edges: readonly [number, number][]): { mesh: HalfEdgeMesh; vs: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const vs = points.map((p) => mesh.addVertex(new Vector3(...p)));
    for (const [a, b] of edges) mesh.makeFaceEdge(vs[a], vs[b], true);
    return { mesh, vs };
}

/** The z = 0 cell with these corners (counter-clockwise). */
function cellOf(corners: readonly Vertex[]): Cell {
    return { id: 'c', outer: corners.map((v) => projectToPlane(SKETCH_FRAME, v.position)), holes: [], area: 1 };
}

const SQUARE: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
const RIM: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0]];
const TOL = 1e-9;

describe('cellCutsThroughSolid', () => {
    it("an octahedron's equator: edges reach over it from above and below", () => {
        const { mesh, vs } = wires([...SQUARE, [0, 0, 1], [0, 0, -1]],
            [...RIM, [0, 4], [1, 4], [2, 4], [3, 4], [0, 5], [1, 5], [2, 5], [3, 5]]);
        expect(cellCutsThroughSolid(mesh, SKETCH_FRAME, cellOf(vs.slice(0, 4)), vs.slice(0, 4), TOL)).toBe(true);
    });

    it("a pyramid's base: edges reach over it from above only", () => {
        const { mesh, vs } = wires([...SQUARE, [0, 0, 1]], [...RIM, [0, 4], [1, 4], [2, 4], [3, 4]]);
        expect(cellCutsThroughSolid(mesh, SKETCH_FRAME, cellOf(vs.slice(0, 4)), vs.slice(0, 4), TOL)).toBe(false);
    });

    it('a square on a post standing straight down, under a pyramid: the post reaches over no cell', () => {
        const { mesh, vs } = wires([...SQUARE, [0, 0, 1], [1, 0, -1]], [...RIM, [0, 4], [1, 4], [2, 4], [3, 4], [0, 5]]);
        expect(cellCutsThroughSolid(mesh, SKETCH_FRAME, cellOf(vs.slice(0, 4)), vs.slice(0, 4), TOL)).toBe(false);
    });

    it('a square with one edge leaning out below it: outside the cell, so no cross-section', () => {
        const { mesh, vs } = wires([...SQUARE, [0, 0, 1], [2, 0, -1]], [...RIM, [0, 4], [1, 4], [2, 4], [3, 4], [0, 5]]);
        expect(cellCutsThroughSolid(mesh, SKETCH_FRAME, cellOf(vs.slice(0, 4)), vs.slice(0, 4), TOL)).toBe(false);
    });

    it('a face crossing the loop at one corner (a wall it is drawn through): reached over from both sides there only', () => {
        // Corner 0 carries a wall's two edges, one leaning up over the
        // square, one down.
        const { mesh, vs } = wires([...SQUARE, [0, 0, 1], [0, 0, -1]], [...RIM, [0, 4], [0, 5]]);
        expect(cellCutsThroughSolid(mesh, SKETCH_FRAME, cellOf(vs.slice(0, 4)), vs.slice(0, 4), TOL)).toBe(false);
    });

    it('an edge whose projection runs along the square\'s own side reaches over no cell', () => {
        // Above corner 0 straight over its side to corner 1, and below
        // corner 1 straight under the same side.
        const { mesh, vs } = wires([...SQUARE, [0.5, 0.5, 1], [0.5, 0.5, -1]], [...RIM, [0, 4], [1, 5]]);
        expect(cellCutsThroughSolid(mesh, SKETCH_FRAME, cellOf(vs.slice(0, 4)), vs.slice(0, 4), TOL)).toBe(false);
    });
});
