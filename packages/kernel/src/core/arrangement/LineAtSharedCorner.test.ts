/**
 * Lines drawn from or past a corner where another sheet already stands.
 * Each drawing once refused its last line or left a region it closes
 * without a face (found by drawing thousands of random sheets and
 * shrinking what failed). One case for each cause.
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

describe('lines at a corner another sheet stands on', () => {
    it('a line from a floor\'s corner that lies on the side of an upright sheet', () => {
        const mesh = draw(
            [[1, 3, 0], [1, 7, 0], [1, 4, -2], [1, 3, 0]],
            [[0, 0, 0], [4, 0, 0], [1, 4, 0], [0, 0, 0]],
            [[1, 4, 0], [5, 4, 0]]);
        expect(areas(mesh)).toEqual([4, 8]);
    });

    it('a line back to a sheet from the tip of a loose line off it', () => {
        const mesh = draw(
            [[1, -0.755165, -0.958851], [1, 3.632748, 1.438277], [1, 1.715046, 4.948607], [1, -2.672867, 2.551479], [1, -0.755165, -0.958851]],
            [[1, -2.672867, 2.551479], [2, -2.672867, 2.551479], [1, -1.672867, 2.551479], [1, -2.672867, 2.551479]],
            [[1, -2.672867, 2.551479], [5, -2.672867, 2.551479], [3, -1.672867, 2.551479], [1, -2.672867, 2.551479]]);
        expect(mesh.faces.size).toBeGreaterThanOrEqual(2);
    });

    it('a sheet closed beside two others, where a third only touches its corner', () => {
        const mesh = draw(
            [[4, 3, 0], [4, 5, 0], [0, 5, 0], [0, 3, 0]],
            [[0, 3, 0], [4, 3, 0], [4, 4, 1], [0, 4, 1], [0, 3, 0]],
            [[4, 3, 0], [7, 5, 0], [9, 2, 0], [6, 0, 0], [4, 3, 0]],
            [[4, 4, 0], [4, 4, 2]]);
        expect(areas(mesh)).toEqual([0.5, 5.657, 8, 13]);
    });

    it('ten floor regions round the corner of an upright triangle, one line of them under it', () => {
        const mesh = draw(
            [[3, 2, 0], [3, 3.755, 0.959], [3, 5.112, 0.561], [3, 2, 0]],
            [[3, 2, 0], [7, 1, 0]],
            [[3, 2, 0], [6.592, 1.683, 0]],
            [[1, 3, 0], [1, 6, 0]],
            [[-1, 3, 0], [3, 3, 0], [3, -1, 0]],
            [[-1, -1, 0], [-1, 3, 0]],
            [[3, 2, 0], [5.633, 3.438, 0], [7.071, 0.806, 0]],
            [[4.438, -0.633, 0], [3, 2, 0]],
            [[3, 2, 0], [7, 2, 0], [5, -2, 0]],
            [[3, 3, 0], [7, 0, 0]]);
        const floor = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9));
        expect(floor.length).toBe(10);
    });

    it('a level sheet that passes the corner of an upright one', () => {
        const mesh = draw(
            [[0, 0, 0], [2, 1, 0], [0.8, -0.6, -4], [0, 0, 0]],
            [[0.8, -0.6, -4], [2.07574, 1.236434, -4]],
            [[1, 1, 2], [4, 1, 2], [3, -3, 2], [1, 1, 2]],
            [[0, 4, 0], [2, 6, 0], [2, 6, 4], [0, 4, 4], [0, 4, 0]],
            [[0, 3, 0], [0, 6, 2]],
            [[0, 6, 2], [4, 6, 2], [4, 4, 2], [0, 4, 2], [0, 6, 2]]);
        expect(mesh.faces.size).toBe(5);
    });

    it('a region that cannot be filled leaves every sheet at its corner as it was', () => {
        const mesh = draw(
            [[3, 0, 0], [6, 0, 0], [6, 0, -1], [3, 0, 0]],
            [[3, 0, 0], [3.877583, 0.479426, 0], [5.315859, -2.153322, 0], [4.438277, -2.632748, 0], [3, 0, 0]],
            [[1.244835, -0.958851, 0], [3.877583, 0.479426, 0], [5.795285, -3.030905, 0], [3.162537, -4.469181, 0], [1.244835, -0.958851, 0]]);
        expect(mesh.faces.size).toBeGreaterThanOrEqual(3);
    });
});
