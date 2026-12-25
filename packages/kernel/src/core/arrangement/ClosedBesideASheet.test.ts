/**
 * Flat regions closed beside, or across, a sheet drawn before, which once
 * stayed without a face (issue 1291; found by drawing thousands of random
 * sheets and shrinking what lost one). One case for each cause.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';

type P = readonly [number, number, number];

beforeAll(async () => { await loadKernel(); }, 60_000);

/** The areas of the faces, smallest first, after drawing each open polyline; the model is checked after each segment. */
function areasOf(...lines: P[][]): number[] {
    const mesh = new HalfEdgeMesh();
    for (const line of lines) {
        for (let i = 0; i + 1 < line.length; i++) {
            const a = resolveDrawVertex(mesh, new Vector3(...line[i]));
            const b = resolveDrawVertex(mesh, new Vector3(...line[i + 1]));
            if (a === b || mesh.findHalfEdge(a, b)) continue;
            sketchDrawSegment(mesh, a, b);
            expect(validateMesh(mesh), `after ${line[i].join()} to ${line[i + 1].join()}`).toEqual([]);
        }
    }
    const area = (f: Face): number => {
        const ps = mesh.getFaceVertices(f).map((v) => v.position);
        return ps.reduce((s, p, i) => s.add(p.clone().cross(ps[(i + 1) % ps.length])), new Vector3()).length() / 2;
    };
    return [...mesh.faces.values()].map((f) => +area(f).toFixed(3)).sort((a, b) => a - b);
}

describe('a region closed beside a sheet', () => {
    it('a line that runs on along the foot of a wall sharing its next edge with the floor', () => {
        // The triangle over the line is cut from the floor along the foot.
        expect(areasOf(
            [[-1.7551651237807455, 1.041148922791594, 0], [2.6327476856711183, 3.438276615812609, 0], [3.1121732242753213, 2.5606940539222363, 0], [-1.7551651237807455, 1.041148922791594, 0]],
            [[2, 2, 0], [1, 4, 0], [0, 2, 0]],
            [[1, 3, 0], [4, 3, 0], [1, 1, -2], [1, 3, 0]],
            [[0, 3, 0], [3, 3, 0]],
        )).toEqual([0.023, 0.228, 0.5, 0.642, 0.846, 1.426, 4.243]);
    });

    it('lines that divide a floor along a wall whose foot runs on over two floors that meet only there', () => {
        expect(areasOf(
            [[6, 6, 0], [3, 6, 0], [3, 4, 0]],
            [[0, 1, 0], [3, 4, 0], [0, 4, 0], [0, 1, 0]],
            [[1, 3, 0], [4, 6, 0], [1, 3, -2], [1, 3, 0]],
            [[2.6327476856711183, 5.438276615812609, 0], [4.071024301483727, 2.8055289301414907, 0], [0, 4, 0]],
            [[3, 4, 0], [6, 4, 0]],
        )).toEqual([0.01, 0.16, 0.454, 0.49, 0.5, 0.567, 1.021, 3.479, 4.243]);
    });

    it('a notch in the outline of a face, closed by a line from corner to corner', () => {
        expect(areasOf(
            [[0, 0, 0], [6, 0, 0]],
            [[0, 0, -1], [3, 3, 0], [0, 0, 0], [0, 0, -1]],
            [[3, 2, 0], [3, 7, 0], [3, 2, 2], [3, 2, 0]],
            [[3, 0, 0], [3.7963140465723395, 2.7140162009891515, 0], [2.041148922791594, 1.7551651237807455, 0]],
            [[1.7551651237807455, 3.958851077208406, 0], [4.55044984008793, 0.927946368251118, 0]],
        )).toEqual([0.033, 0.037, 0.183, 2.121, 5, 5.188]);
    });

    it('a triangle that a flat sheet passes through from one of its sides to another', () => {
        expect(areasOf(
            [[3, 3, 0], [3.8775825618903728, 3.479425538604203, 0], [4.357008100494576, 2.6018429767138302, 0], [3, 3, 0]],
            [[3, 3, 0], [3, 5, -1], [3, 3, -1], [3, 3, 0]],
            [[1.2448348762192545, 3, -0.958851077208406], [3.8775825618903728, 3, 0.479425538604203], [5.315859177702982, 3, -2.1533221470669153], [1.2448348762192545, 3, -0.958851077208406]],
        )).toEqual([0.5, 1, 4.5]);
    });

    it('a region between a face and loose lines, with a sheet passing through two of its corners', () => {
        expect(areasOf(
            [[6, 4, 0], [6, 6.2345906623849485, 0.08126851531803325], [6, 4.479425538604203, -0.8775825618903728], [6, 4, 0]],
            [[6, 4, 0], [10, 4, 0], [7, 8, 0], [6, 4, 0]],
            [[6.877582561890373, 4.479425538604203, 0], [4.959880407473561, 7.989755786165694, 0], [6, 4, 0]],
        )).toEqual([1, 1.458, 8]);
    });
});
