/**
 * Lines and sheets drawn one after another that share corners: each
 * drawing once left the model invalid (the number is its issue; found
 * by drawing thousands of random sheets and shrinking what failed). One
 * case for each cause.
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

/** Draws each open polyline, one segment at a time, checking the model after each. */
function draw(...lines: P[][]): HalfEdgeMesh {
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
    return mesh;
}

/** The areas of the faces, smallest first. */
function areas(mesh: HalfEdgeMesh): number[] {
    const area = (f: Face): number => {
        const ps = mesh.getFaceVertices(f).map((v) => v.position);
        return ps.reduce((s, p, i) => s.add(p.clone().cross(ps[(i + 1) % ps.length])), new Vector3()).length() / 2;
    };
    return [...mesh.faces.values()].map((f) => +area(f).toFixed(3)).sort((a, b) => a - b);
}

describe('lines and sheets that share a corner', () => {
    it('a line that cuts a loose line at the corner of a sheet passing through its plane (1234)', () => {
        const mesh = draw(
            [[1, 3, 0], [1.1, 2.3, -3], [3.1, -1.7, -7]],
            [[1.1, 2.3, -3], [1.1, 6.3, -3], [1.1, 6.3, 1], [1.1, 2.3, 1], [1.1, 2.3, -3]],
            [[1, 3, 0], [2, 3.5, 0], [0.4, 2.2, -2]]);
        expect(areas(mesh)).toEqual([0.687, 16]);
    });

    it('a sheet cut from an edge to a corner of a triangle, whose piece is a triangle again (1235)', () => {
        const mesh = draw(
            [[3, 4, 0], [6, 4, 0], [6, 7, 0], [3, 7, 0], [3, 4, 0]],
            [[2, 3, 0], [5, 3, 0], [4, 0, 0], [2, 3, 0]],
            [[4, 3, 0], [4, 7, 0], [4, 3, -4], [4, 3, 0]]);
        expect(areas(mesh)).toEqual([3, 4.5, 6, 8]);
    });

    it('a region closed at a corner where two sheets off its plane already meet (1236)', () => {
        const mesh = draw(
            [[4, 3, 0], [4, 5, 0], [0, 5, 0], [0, 3, 0]],
            [[0, 3, 0], [4, 3, 0], [4, 4, 1], [0, 4, 1], [0, 3, 0]],
            [[4, 3, 0], [7, 5, 0], [9, 2, 0], [6, 0, 0], [4, 3, 0]],
            [[4, 4, 0], [4, 4, 2]]);
        // (The upright triangle the last line closes stays open.)
        expect(areas(mesh)).toEqual(expect.arrayContaining([5.657, 8, 13]));
    });

    it('loose lines that close a part of a face, before the line that divides it (1237)', () => {
        const mesh = draw(
            [[1, 1, 0], [5, 1, 0], [5, 1, -3], [1, 1, -3], [1, 1, 0]],
            [[4, 3, 0], [7, 3, 0], [7, -1, 0], [4, -1, 0], [4, 3, 0]],
            [[4, 0, 0], [7, 0, 0], [5, -2, -2], [4, 0, 0]],
            [[5, -1, 0], [5, 1, 0]],
            [[4, 1, 0], [4, -1, 0]]);
        expect(areas(mesh)).toEqual([1, 1, 2, 4.243, 8, 12]);
    });

    it('a line across a face through the corner of an upright sheet that stands on it (1238)', () => {
        const mesh = draw(
            [[4, 2, 0], [4, 1, 4], [4, 0.8, 0.7], [4, 2, 0]],
            [[2, 3, 0], [5, 3, 0], [5, 1, 0], [2, 1, 0], [2, 3, 0]],
            [[4, 4, 0], [4, 0, 0]]);
        expect(areas(mesh)).toEqual([2, 2.05, 4]);
    });

    it('a standing sheet turned round at a corner with loose lines on the ground (1239)', () => {
        // (`draw` checks the model after every line.)
        draw(
            [[3, 2, 0], [3, 3.7551651237807455, 0.958851077208406], [3, 5.112173224275321, 0.5606940539222363], [3, 2, 0]],
            [[3, 2, 0], [7, 1, 0]],
            [[3, 2, 0], [6.591598762879524, 1.6831114920318635, 0]],
            [[1, 3, 0], [1, 6, 0]],
            [[-1, 3, 0], [3, 3, 0], [3, -1, 0]],
            [[-1, -1, 0], [-1, 3, 0]],
            [[3, 2, 0], [5.632747685671118, 3.438276615812609, 0], [7.071024301483727, 0.8055289301414907, 0]],
            [[4.438276615812609, -0.6327476856711183, 0], [3, 2, 0]],
            [[3, 2, 0], [7, 2, 0], [5, -2, 0]],
            [[3, 3, 0], [7, 0, 0]]);
    });
});
