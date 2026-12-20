/**
 * A BSP union whose operands meet along a wall of one that lies in the
 * other's wall plane must not keep both walls as a closed surface of no
 * volume inside the result (DeepCAD 0055-00550035, its profiles joined in
 * shared-edge order).
 *
 * The operands: a notched prism, and the prism that fills its notch (the
 * fixture, the replay's own operand: its walls are the push's ruled
 * quads). The filler's short wall from `(-0.00039, -0.01784)` to
 * `(-0.00118, -0.01782)` lies in the notched prism's slanted wall. The
 * BSP kept both pieces, split and triangulated differently on each side,
 * so no two triangles shared three corners (`cancelFins`). They assembled
 * as a second shell of no volume: the result passed validation, missed
 * the reference area, and the next Subtract failed. `cancelFlatShells`
 * removes a set of triangles that is closed on its own and lies in one
 * plane.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { cancelFlatShells } from './AssembleBrep';
import type { BspPolygon } from './BspTree';
import { meshDifference, meshUnion } from './MeshBoolean';
import FILLER from './MeshBoolean.flatShell.fixture.json';

const H = 0.056;
const X0 = -0.04518447, X1 = 0.04281553, Y0 = -0.06101008, Y1 = 0.00298992;

/** The notched prism: the body before the join, without its step. */
function notched(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const xy: Array<[number, number]> = [
        [X0, -0.01701008], [-0.00038549, -0.01783919], [-0.00118447, Y0], [X1, Y0], [X1, Y1], [X0, Y1],
    ];
    addPolygonPrismShell(m, xy.map(([x, y]) => new Vector3(x, y, 0)), H);
    return m;
}

function filler(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(FILLER);
    return m;
}

function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, [new Vector3(x0, y0, z0), new Vector3(x1, y0, z0), new Vector3(x1, y1, z0), new Vector3(x0, y1, z0)], z1 - z0);
    return m;
}

describe('BSP union of a notched prism and the prism that fills its notch (DeepCAD 0055)', () => {
    it.each([
        ['notched ∪ filler', notched, filler],
        ['filler ∪ notched', filler, notched],
    ] as const)('%s is one box: one shell, six faces, its volume', (_, a, b) => {
        const r = meshUnion(a(), b());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(r.mesh).C).toBe(1);
        expect(r.mesh.faces.size).toBe(6);
        const want = (X1 - X0) * (Y1 - Y0) * H;
        expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-9);
    });

    it('the replay\'s next step, cutting a box through it, runs', () => {
        const r = meshUnion(notched(), filler());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const d = meshDifference(r.mesh, box(-0.03603973, 0.02983891, -0.06404917, 0.01118237, -0.00418726, 0.05984668));
        expect(d.ok).toBe(true);
        if (!d.ok) return;
        expect(validateMesh(d.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(d.mesh).C).toBe(2);
        const want = ((X1 - X0) - (0.02983891 + 0.03603973)) * (Y1 - Y0) * H;
        expect(Math.abs(computeSignedVolume(d.mesh) - want) / want).toBeLessThan(1e-6);
    });
});

describe('cancelFlatShells', () => {
    const plane = (n: [number, number, number], o: [number, number, number]): BspPolygon => ({
        vertices: [new Vector3(...o)], normal: new Vector3(...n),
    });
    // A unit square on z = 0 (vertices 0..3) and the apex of a pyramid on it (4).
    const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 0.5, 1];

    it('removes a square seen from both sides, each side triangulated on its own diagonal', () => {
        const tris = [0, 1, 2, 0, 2, 3, /* back, on the other diagonal */ 1, 0, 3, 1, 3, 2];
        const triPoly = [0, 0, 1, 1];
        cancelFlatShells(positions, tris, triPoly, [plane([0, 0, 1], [0, 0, 0]), plane([0, 0, -1], [0, 0, 0])], 1e-9);
        expect(tris).toEqual([]);
        expect(triPoly).toEqual([]);
    });

    it('leaves a closed surface that is not flat (a pyramid on the square)', () => {
        const tris = [0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4];
        const triPoly = [0, 0, 1, 2, 3, 4];
        const polys = [
            plane([0, 0, -1], [0, 0, 0]), plane([0, -1, 0.5], [0, 0, 0]), plane([1, 0, 0.5], [1, 0, 0]),
            plane([0, 1, 0.5], [0, 1, 0]), plane([-1, 0, 0.5], [0, 0, 0]),
        ];
        cancelFlatShells(positions, tris, triPoly, polys, 1e-9);
        expect(tris).toHaveLength(18);
        expect(triPoly).toEqual([0, 0, 1, 2, 3, 4]);
    });

    it('leaves a flat sheet seen from one side (open)', () => {
        const tris = [0, 1, 2, 0, 2, 3];
        const triPoly = [0, 0];
        cancelFlatShells(positions, tris, triPoly, [plane([0, 0, 1], [0, 0, 0])], 1e-9);
        expect(tris).toEqual([0, 1, 2, 0, 2, 3]);
    });

    it('keeps the rest of the soup, and its fragments, in order', () => {
        // The pyramid's four sides (open) beside the doubled square on 5..8 (z = 2).
        const pos = [...positions, 0, 0, 2, 1, 0, 2, 1, 1, 2, 0, 1, 2];
        const tris = [0, 1, 4, 5, 6, 7, 1, 2, 4, 5, 7, 8, 6, 5, 8, 6, 8, 7, 2, 3, 4];
        const triPoly = [1, 5, 2, 5, 6, 6, 3];
        const polys = [
            plane([0, 0, -1], [0, 0, 0]), plane([0, -1, 0.5], [0, 0, 0]), plane([1, 0, 0.5], [1, 0, 0]),
            plane([0, 1, 0.5], [0, 1, 0]), plane([-1, 0, 0.5], [0, 0, 0]), plane([0, 0, 1], [0, 0, 2]), plane([0, 0, -1], [0, 0, 2]),
        ];
        cancelFlatShells(pos, tris, triPoly, polys, 1e-9);
        expect(tris).toEqual([0, 1, 4, 1, 2, 4, 2, 3, 4]);
        expect(triPoly).toEqual([1, 2, 3]);
    });
});
