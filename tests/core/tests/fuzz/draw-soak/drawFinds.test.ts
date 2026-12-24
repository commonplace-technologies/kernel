/**
 * Drawings the draw fuzzer (`DrawFuzzer.ts`) found, shrunk: each broke the
 * model, or was refused, before its cause was fixed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCurveIntersectionSolver } from '../../../../../packages/kernel/src/core/math/CurveIntersection';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import type { Drawing } from './arbDrawing';
import { runDrawing } from './DrawFuzzer';

const FINDS: ({ name: string } & Drawing)[] = [
    {
        name: "two arcs in different planes between the same two points stay lines",
        steps: [
            { op: 'arc', start: [0, 0, 0], through: [0, 0, -1], end: [2, 0, 0] },
            { op: 'arc', start: [2, 0, 0], through: [0, -1, 0], end: [0, 0, 0] },
        ],
    },
    {
        name: "an arc that leaves a face's plane does not divide the face",
        steps: [
            { op: 'lines', points: [[4, 4, 1], [5, 3, 0], [4, 6, 0], [4, 4, 1]] },
            { op: 'lines', points: [[4, 4, 1], [0, 0, 0]] },
            { op: 'lines', points: [[4, 4, 1], [6, 4.9588, 1.9588]] },
            { op: 'arc', start: [1, 4.9588, 1.9588], through: [5, 4.9182, 1.9182], end: [4, 4, 1] },
        ],
    },
    {
        name: "two arcs on one straight edge, at a face's corner",
        steps: [
            { op: 'lines', points: [[-1, 2, 0], [0, 2, 0], [0, -2, -4], [0, -2, -4], [-1, 2, 0]] },
            { op: 'arc', start: [-1, 2, 0], through: [0, 3, 0], end: [0, 2, 0] },
            { op: 'arc', start: [0, 2, 0], through: [0, 0, 0], end: [-1, 2, 0] },
        ],
    },
    {
        name: "an arc that only touches the plane of a face is not in the face",
        steps: [
            { op: 'lines', points: [[-1, 2, 1], [1, 2, 1], [2, 4, 1], [0, 5, 1], [-1, 0, 1]] },
            { op: 'lines', points: [[0, 1, 0], [1, 3, 1], [0, 3, 1], [0, 4, 1], [1, 0, 1]] },
            { op: 'arc', start: [2, 4, 1], through: [0, 0, 0], end: [0, 2, 1] },
        ],
    },
    {
        name: "a hole in a wall whose edge runs onto a sheet standing there",
        steps: [
            { op: 'lines', points: [[4, 1, 1], [5, 2, 0], [5, 2, 4], [4, 1, 2], [4, 1, 1]] },
            { op: 'lines', points: [[2, 1, 1], [6, 1, 1], [6, 5, 5], [0, 5, 5], [2, 1, 1]] },
            { op: 'lines', points: [[4.5, 2, 2], [5, 2, 2], [5, 4, 4], [1, 4, 4], [4.5, 2, 2]] },
        ],
    },
    {
        name: "an arc on the open side of a face's edge, close to the edge",
        steps: [
            { op: 'lines', points: [[4, 0, 0], [5, 0, 0], [0, 0, 1], [4, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [0, 0, 0], [0, 1, 1], [4, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [8, 0, 0], [8, -2, 0], [0, -3, 0], [4, 0, 0]] },
            { op: 'arc', start: [4, 0, 0], through: [0, 2, 0], end: [8, 0, 0] },
            { op: 'arc', start: [8, 0, 0], through: [6, -2, 0], end: [4, 0, 0] },
            { op: 'lines', points: [[4, 0, 0], [6, 0, 0], [6, -2, 0], [4, 0, 0]] },
        ],
    },
    {
        name: "a rectangle across a face an arc bends away from",
        steps: [
            { op: 'lines', points: [[3, 0, 0], [3, 4, 0]] },
            { op: 'arc', start: [3, 4, 0], through: [0, 0, -1], end: [3, 0, 0] },
            { op: 'lines', points: [[1, 1, 0], [5, 3, 0], [2, 5, 0], [0, 1, 0], [2.1, 1, 0]] },
            { op: 'lines', points: [[2.5409, 2.31895, 0], [3.8573, 3.03805, 0], [3.3779, 3.91565, 0], [2.0615, 3.19655, 0], [2.5409, 2.31895, 0]] },
        ],
    },
    {
        name: "a line across two sheets that meet at a corner",
        steps: [
            { op: 'lines', points: [[1, 1, 0], [1, 4, 0], [0, 0, 1], [1, 1, 0]] },
            { op: 'lines', points: [[1, 1, 0], [4, 2, 0], [2, 6, 0], [0, 4, 0], [1, 1, 0]] },
            { op: 'lines', points: [[1.3982, 2.357, 0], [3.1534, 3.3158, 0], [2.1946, 5.071, 0], [0.4394, 4.1122, 0], [1.3982, 2.357, 0]] },
            { op: 'lines', points: [[2, 1, 0], [6, 3, 0]] },
        ],
    },
    {
        name: "a sheet between two faces of the plane, with loose lines there",
        steps: [
            { op: 'lines', points: [[-1, 0.5, 0], [4, 3, 0], [4.3, 3.4, 1], [-0.7, 0.9, 1], [-1, 0.5, 0]] },
            { op: 'lines', points: [[-1.8776, 0.0206, 0], [2.5104, 2.4176, 0], [3.4692, 0.6624, 0], [-0.9188, -1.7346, 0], [-1.8776, 0.0206, 0]] },
            { op: 'lines', points: [[-1, 0.5, 0], [1.0722, 5.0504, 0]] },
            { op: 'lines', points: [[-2, 0.5, 0], [2, 0.5, 0], [2, -3.5, 0], [-2, -3.5, 0], [-2, 0.5, 0]] },
            { op: 'lines', points: [[4, 4, 0], [4, 7, 0], [4, 7, 1], [4, 4, 0]] },
        ],
    },
    {
        name: "a loop whose corner two sheets share",
        steps: [
            { op: 'lines', points: [[0, 0, 0], [0, 1, 0], [4, 1, 1], [0, 1, 1], [0, 1, 0]] },
            { op: 'lines', points: [[0, 0, 1], [4, 0, 1], [5, 3, 1], [0, 2, 1], [0, 0, 1]] },
            { op: 'lines', points: [[3, 0.8, 1], [4, 1, 1], [1, 2, 1], [2, 2, 1], [3, 0.8, 1]] },
        ],
    },
    {
        name: "arcs across lines drawn on one another",
        steps: [
            { op: 'lines', points: [[0, 0, 0], [5, 3, 0], [0, 0, 0], [4, 3, 0]] },
            { op: 'lines', points: [[0, 3, 0], [7, 3, 0], [0, 6, 0], [0, 1, 0], [0, 1, 0]] },
            { op: 'lines', points: [[4, 0, 0], [4, 4, 0]] },
            { op: 'arc', start: [4, 4, 0], through: [0, 0, 1], end: [4, 3, 0] },
            { op: 'arc', start: [1, 0, 0], through: [0, 0, 0], end: [1, 3, 0] },
        ],
    },
    {
        name: "a loop beside a sheet that passes through its plane",
        steps: [
            { op: 'lines', points: [[0, 0, 1], [0, 2, 1]] },
            { op: 'lines', points: [[0, 1, 1], [1, 1, 1], [0, -2, -2], [0, -2, -2], [-1, 1, 1]] },
            { op: 'lines', points: [[0, 1, 1], [0, 2, 0], [0, 1, 0], [0, 1, 1]] },
            { op: 'lines', points: [[-1, 1, 1], [1, 1, 1], [0, 0, 1], [0, 0, 1], [-1, 1, 1]] },
        ],
    },
    {
        name: "an arc beside an edge four faces share",
        steps: [
            { op: 'arc', start: [2, 4, 1], through: [0, 5, 2], end: [4, 4, 1] },
            { op: 'arc', start: [4, 4, 1], through: [0, 3, 0], end: [2, 4, 1] },
            { op: 'lines', points: [[0, 4, 1], [4, 4, 1], [0, 5, 1], [0, 0, 1], [0, 0, 0]] },
            { op: 'arc', start: [2, 4, 1], through: [1, 0, 1], end: [3, 4, 1] },
        ],
    },
    {
        name: "a line across a sheet, one edge of which two other sheets share",
        steps: [
            { op: 'arc', start: [-1, 0, 0], through: [0, 0, 0], end: [0, 2, 0] },
            { op: 'lines', points: [[2, 0, 0], [2, 2, 0], [2, 5, 2], [2, 0, 0], [0, 0, 0]] },
            { op: 'lines', points: [[0, 1, 1], [2, 3, 1], [0, 0, 1], [0, 3, 1]] },
            { op: 'lines', points: [[0, 2, 0], [0, 2, 0], [3, 0, 0], [0, 0, 0], [0, 0, 0]] },
            { op: 'lines', points: [[2, 0, 0], [2, 3, 0], [2, 3, 1], [2, 0, 0], [0, 0, 0]] },
        ],
    },
    {
        name: "two arcs from one point that cross again close to it",
        steps: [
            { op: 'arc', start: [0, 2, 1], through: [0, 3, 2], end: [0, 4, 1] },
            { op: 'arc', start: [0, 2, 1], through: [2.6, 3.8, 3], end: [4, 4, 1] },
        ],
    },
    {
        name: "a line under an arch that starts at a sheet's corner",
        steps: [
            { op: 'lines', points: [[3, 0, 2], [3, 2, 2], [7, 0, 4], [7, 0, 4], [3, 1, 2]] },
            { op: 'arc', start: [3, 1, 2], through: [3.5, 1.5, 2], end: [4, 1, 2] },
            { op: 'lines', points: [[0, 1, 2], [4, 1, 2], [0, 0, 0], [0, 0, 0], [0, 0, 0]] },
        ],
    },
    {
        name: "a line out of a lens, from a corner another sheet has",
        steps: [
            { op: 'lines', points: [[-1, 4, 2], [1, 4, 2], [0, 0, 2], [0, 0, 2], [-1, 4, 2]] },
            { op: 'lines', points: [[-1, 4, 2], [0, 1, 2]] },
            { op: 'arc', start: [-1, 4, 2], through: [0, 4, 0], end: [1, 4, 2] },
            { op: 'lines', points: [[-1, 4, 2], [0, 4, -1]] },
        ],
    },
];

describe('drawings the draw fuzzer found', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it.each(FINDS)('$name', ({ steps }) => {
        const { failure } = runDrawing({ steps });
        expect(failure).toBeNull();
    });
});
