/**
 * Drawings the draw fuzzer (`DrawFuzzer.ts`) found, shrunk: each broke the
 * model, or was refused, before its cause was fixed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCurveIntersectionSolver } from '../../../../../packages/kernel/src/core/math/CurveIntersection';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { collectVertexFans } from '../../../../../packages/kernel/src/core/half-edge/RadialRingCore';
import type { HalfEdge, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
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
    {
        name: "a triangle at a corner of a standing sheet whose foot runs into it, beside a loose line",
        faces: 2,
        steps: [
            { op: 'lines', points: [[0, 0, 0], [1, 0.5, 0], [1, 0.5, 2], [0, 0, 0]] },
            { op: 'lines', points: [[-1, 0, 0], [4, 0, 0], [0, 4, 0], [0, 0, 0]] },
        ],
    },
    {
        name: "a line into a face, from a corner that another sheet only touches it with",
        faces: 9,
        steps: [
            { op: 'lines', points: [[0, 0, 0], [6, 0, 0], [6, 0, 0], [5, 0, 0], [5, 1, 0], [4, 1, 0], [4, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [8, 2, 0], [4, -1, 1], [4, 0, 0]] },
            { op: 'lines', points: [[4.61877, 0.25961, -0.1991], [5.64019, 0.89017, 0.2803], [5.85631, 0.77883, -0.5973], [4.83489, 0.14827, -1.0767], [4.61877, 0.25961, -0.1991]] },
            { op: 'lines', points: [[3, 0, 0], [6, 0, 0], [6, 4, 0], [3, 4, 0], [3, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [7, 4, 0]] },
        ],
    },
    {
        name: "a sheet's corner, on an edge of another sheet, with an arc between them",
        faces: 5,
        steps: [
            { op: 'lines', points: [[0, 2, 1], [2, 2, 1], [0, 0, 1], [0, 0, 0], [0, 0, 0]] },
            { op: 'lines', points: [[1, 2, 1], [4, 3.4382, 2.4382], [0.4394, 5.1122, 4.1122], [1, 2, 1]] },
            { op: 'lines', points: [[3.1224, -0.4794, 1], [6.6328, 1.4382, 1], [5.1946, 4.071, 1], [1.6842, 2.1534, 1], [3.1224, -0.4794, 1]] },
            { op: 'arc', start: [1, 2, 1], through: [3.0355, 1.4027, 0.4027], end: [3.6328, 3.4382, 2.4382] },
            { op: 'lines', points: [[1, 2, 1], [2, 2, 1], [2, 3, 2], [1, 3, 2], [1, 2, 1]] },
        ],
    },
    {
        name: "an arc that ends just off a corner of another sheet",
        faces: 2,
        steps: [
            { op: 'lines', points: [[0, 3, 0], [0.8776, 3.8776, 0], [-0.5606, 2.4394, 3], [-1.4382, 1.5618, 0], [0, 3, 0]] },
            { op: 'lines', points: [[-0.14015, 2.85985, 0.778], [0.29865, 3.29865, 1], [-0.42045, 2.57955, 1], [-0.85925, 2.14075, 1], [-0.14015, 2.85985, 0.778]] },
            { op: 'lines', points: [[-1, 2.85985, 0.778], [0, 2.85985, 0.778]] },
            { op: 'arc', start: [0, 2, 0.8], through: [0, 0, 0], end: [-0.14, 2.85985, 0.778] },
        ],
    },
    {
        name: "a square between two corners where sheets meet, open on the side of the line",
        faces: 12,
        steps: [
            { op: 'lines', points: [[3, 0, 0], [3.796314, 2.714016, 0]] },
            { op: 'lines', points: [[3, 0, 0], [7, 4, 0]] },
            { op: 'lines', points: [[1, 4, 0], [5, 4, 0], [5, 3, 0], [1, 3, 0], [1, 4, 0]] },
            { op: 'lines', points: [[1, 3, 0], [4.51033, 4.917702, 0], [2.357008, 2.601843, 0], [1, 3, 0]] },
            { op: 'lines', points: [[1, 1, 0], [2, 1.5, 0], [0.8, -0.1, -4], [-0.2, -0.6, -4], [1, 1, 0]] },
            { op: 'lines', points: [[1, 1, 0], [2.7, 1.6, -1]] },
            { op: 'lines', points: [[1, 3, 0], [1, 6.591599, -0.316889]] },
            { op: 'lines', points: [[1, 1, 0], [2, 1, 0], [2, 4, 0], [1, 4, 0], [1, 1, 0]] },
        ],
    },
    {
        name: "a line between two edges of sheets, where neither sheet holds it",
        faces: 17,
        steps: [
            { op: 'lines', points: [[3, 3, 0], [4.755165, 3.958851, 0.958851], [5.714016, 2.203686, -0.796314], [3.958851, 1.244835, -1.755165], [3, 3, 0]] },
            { op: 'lines', points: [[3, 4, 0], [5, 4, 0], [5, 7, 0], [3, 4, 0]] },
            { op: 'lines', points: [[2, 3, 0], [7, 3, 0], [7, 0, 0], [2, 0, 0], [2, 3, 0]] },
            { op: 'lines', points: [[3, 3, 0], [5, 3, 0], [5, 1, 0], [3, 1, 0], [3, 3, 0]] },
            { op: 'lines', points: [[5, 3, 0], [6.755165, 3.958851, 0], [8.672867, 0.448521, 0], [6.917702, -0.51033, 0], [5, 3, 0]] },
            { op: 'lines', points: [[3, 4, 0], [4, 4, 0], [6, 6, 0], [3, 4, 0]] },
            { op: 'lines', points: [[3, 4, 0], [4.755165, 4.958851, 0], [5.714016, 3.203686, 0], [3.958851, 2.244835, 0], [3, 4, 0]] },
            { op: 'lines', points: [[3.958851, 2.244835, 0], [3.958851, 4.244835, -4]] },
        ],
    },
    {
        name: "a square through a point where a standing sheet and loose lines have corners of their own",
        faces: 10,
        steps: [
            { op: 'lines', points: [[4, 0, 0], [4, 4, -3]] },
            { op: 'lines', points: [[4, 0, 0], [5, 0.5, 0], [7.9, 2.7, 3], [4, 0, 0]] },
            { op: 'lines', points: [[4, 1, 0], [7, -3, 0]] },
            { op: 'lines', points: [[3, 1, 0], [6, 1, 0], [3, -1, 0], [3, 1, 0]] },
            { op: 'lines', points: [[7, -3, 0], [7, -1, 0], [7, -1, 1], [7, -3, 1], [7, -3, 0]] },
            { op: 'lines', points: [[0, 1, 0], [1, 1, 0], [2, 2, 0], [0, 1, 0]] },
            { op: 'lines', points: [[4, 0, 0], [6, -4, 0]] },
            { op: 'lines', points: [[1, 3, 0], [5, 3, 0], [5, -1, 0], [1, -1, 0], [1, 3, 0]] },
        ],
    },
    {
        name: "a square with a loose line ending inside it, beside a sheet that touches a corner",
        faces: 8,
        steps: [
            { op: 'lines', points: [[2, 4, 0], [4, 4, 0], [2, 6, 0], [2, 4, 0]] },
            { op: 'lines', points: [[2, 6, 0], [4, 6, 0], [4, 10, 0], [2, 10, 0], [2, 6, 0]] },
            { op: 'lines', points: [[4, 6, 0], [6, 7, 0], [5.7, 6.6, -1], [4, 6, 0]] },
            { op: 'lines', points: [[2, 6, 0], [2.7, 6.1, -1]] },
            { op: 'lines', points: [[3, 4, 0], [3, 7, -3]] },
            { op: 'lines', points: [[2, 6, 0], [5, 3, 0]] },
            { op: 'lines', points: [[6, 7, 0], [8, 7, 0], [8, 6, 0], [6, 6, 0], [6, 7, 0]] },
            { op: 'lines', points: [[3, 6, 0], [7, 6, 0], [7, 2, 0], [3, 2, 0], [3, 6, 0]] },
        ],
    },
    {
        name: "a sheet that closes a loop through a point where another sheet stands",
        faces: 7,
        steps: [
            { op: 'lines', points: [[2, 0, 0], [2, 2, 0], [2, 2, 2], [2, 0, 0]] },
            { op: 'lines', points: [[2, 0, 0], [2.877583, 0.479426, 0], [0.95988, 3.989756, 0], [0.082298, 3.51033, 0], [2, 0, 0]] },
            { op: 'lines', points: [[4, 2, 0], [7, 2, 0], [7, 6, 0], [4, 2, 0]] },
            { op: 'lines', points: [[2, 4, 0], [4.632748, 5.438277, 0], [5.112173, 4.560694, 0], [2.479426, 3.122417, 0], [2, 4, 0]] },
            { op: 'lines', points: [[0, 0, 0], [6, 0, 0], [6, -3, 0], [0, -3, 0], [0, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [1, 1, -3]] },
            { op: 'lines', points: [[0, 0, 0], [1, -4, 0]] },
            { op: 'lines', points: [[0, 0, 0], [2, 0, 0], [2, -2, -2], [0, -2, -2], [0, 0, 0]] },
        ],
    },
    {
        name: "a sheet along the edges of two sheets that touch at a corner",
        // (The last triangle, (3,4,0)-(6,4,0)-(6,7,3), stays lines: the
        // first sheet passes through its inside, and a sheet there with
        // corners of its own would cross it with no edge between them.)
        faces: 10,
        steps: [
            { op: 'lines', points: [[2, 3, 0], [5, 4.5, 0], [5.9, 5.7, 3], [2.9, 4.2, 3], [2, 3, 0]] },
            { op: 'lines', points: [[2, 3, 0], [3, 4, 0], [5, 6, 3], [2, 3, 0]] },
            { op: 'lines', points: [[2, 3, 0], [6, 4, 0]] },
            { op: 'lines', points: [[6, 4, 0], [10, 4, 0], [10, 7, 0], [6, 7, 0], [6, 4, 0]] },
            { op: 'lines', points: [[0.244835, 2.041149, 0], [5.51033, 4.917702, 0], [6.469181, 3.162537, 0], [1.203686, 0.285984, 0], [0.244835, 2.041149, 0]] },
            { op: 'lines', points: [[6, 4, 0], [9, 3, 0]] },
            { op: 'lines', points: [[3, 4, 0], [6, 4, 0], [6, 7, 3], [3, 4, 0]] },
            { op: 'lines', points: [[2, 1, 1], [5, 1, 1], [5, 5, 5], [2, 5, 5], [2, 1, 1]] },
        ],
    },
    {
        name: "a loop of wires and an arc that leaves their plane",
        steps: [
            { op: 'arc', start: [1, 2, 0], through: [0, 0, 0], end: [1, 6, 0] },
            { op: 'lines', points: [[1, 2, 0], [1, 6, 0], [0, 0, 1], [1, 2, 0]] },
        ],
    },
    {
        name: "loose lines of another plane at a corner of a face wound the other way",
        steps: [
            { op: 'lines', points: [[1, 1, 0], [1, 2, 0], [0, 4, 0], [0, 3, 0], [1, 2, 0]] },
            { op: 'lines', points: [[1, 2, 0], [0, 2, 1]] },
            { op: 'lines', points: [[0, 2, 0], [3, 2, 0], [0, 0, 0], [0, 0, 0], [0, 2, 0]] },
            { op: 'lines', points: [[0, 2, 0], [2, 2, 0], [0, 3, 0], [0, 0, 0], [0, 0, 0]] },
        ],
    },
    {
        name: "an arc between two corners of a flat quad, off its plane",
        faces: 2,
        steps: [
            { op: 'lines', points: [[0, 0, 0], [0, 0, 0], [1, 0, 1.5], [1, -1, 0], [0, -1, 1]] },
            { op: 'lines', points: [[0, -1, 1], [2, 1, 1]] },
            { op: 'arc', start: [2, 1, 1], through: [1, 0, 1.5], end: [0, -1, 1] },
        ],
    },
    {
        name: "a loop that runs out along an edge and back",
        faces: 9,
        steps: [
            { op: 'lines', points: [[0, -1, 2], [5, 4, 2], [5, 4, 0], [0, -1, 0], [0, -1, 2]] },
            { op: 'lines', points: [[0, -0.5, 2], [2, 0, 2], [0, 1, 2], [0, 0, 2], [1, 0, 2]] },
            { op: 'arc', start: [2, 1, 0], through: [2.5973, 1.5973, 2.0355], end: [4.6328, 3.6328, 1.4382] },
            { op: 'lines', points: [[1, 0, 2], [5, 0, 2], [3, 4, 2], [1, 0, 2]] },
        ],
    },
    {
        name: "an arc into a face filled from its other side, loose lines at its corners",
        faces: 8,
        steps: [
            { op: 'lines', points: [[0, 4, 0], [1, 1, 0]] },
            { op: 'lines', points: [[-1.7552, 0, -0.9588], [2.6328, 1, 1.4382], [0, 0, 0], [0, 0, 1], [0, 0, 0]] },
            { op: 'lines', points: [[2, 1, 0], [0, 3, 0], [0, 0, -1], [1.7, 0.6, -1], [2, 1, 0]] },
            { op: 'lines', points: [[0, 4, 0], [2, 5, 0]] },
            { op: 'lines', points: [[0, 2, 0], [4, 2, 0], [4, 0, 0], [0, 0, 0], [0, 2, 0]] },
            { op: 'lines', points: [[1, 1.5, 0], [3, 1.5, 0], [3, 0.5, 0], [1, 0.5, 0], [1, 1.5, 0]] },
            { op: 'arc', start: [3, 1, 0], through: [4.5, 2.5, 0], end: [6, 1, 0] },
            { op: 'arc', start: [6, 1, 0], through: [4.5, -0.5, 0], end: [3, 1, 0] },
        ],
    },
    {
        name: "an arc that meets a line in another sheet's plane",
        faces: 2,
        steps: [
            { op: 'lines', points: [[0, 1, 0], [1, 2.9176, 1.9176], [3, 0.2848, -0.7152], [0, -1.6328, -2.6328], [0, 1, 0]] },
            { op: 'lines', points: [[0, 1, 0], [2, 1, 0]] },
            { op: 'arc', start: [1, 0, 0], through: [1, 2, 0], end: [0, 1, 0] },
        ],
    },
    {
        name: "an arc along one side of a flat quad",
        faces: 4,
        steps: [
            { op: 'lines', points: [[0, 2, 0], [5, 3, 1], [0, 7, 5], [0, 7, 5], [3, 3, 1]] },
            { op: 'lines', points: [[0, 3, 1], [6, 3, 1], [3, 5, 1], [3, 0, 1]] },
            { op: 'lines', points: [[0, 0, 0], [5, 3, 1], [0, 0, 0], [0, 3, 1]] },
            { op: 'arc', start: [3, 3, 1], through: [4, 4, 1], end: [5, 3, 1] },
        ],
    },
    {
        name: "a square beside a triangle whose lines run the other way at a corner",
        faces: 10,
        steps: [
            { op: 'lines', points: [[4, 0, 1], [8, 0, 1], [8, 4, 5], [4, 4, 5], [4, 0, 1]] },
            { op: 'lines', points: [[3, -1, 1], [6, 2, 1], [6, 2, 2], [3, -1, 2], [3, -1, 1]] },
            { op: 'lines', points: [[5, -1, 1], [5, 3, 1], [3, 3, 1], [3, -1, 1]] },
            { op: 'lines', points: [[4, 3, 1], [6, 0, 1], [3, 3, 1]] },
            { op: 'lines', points: [[1, 3, 1], [4, 3, 1], [4, 6, 1], [1, 6, 1], [1, 3, 1]] },
        ],
    },
    {
        name: "a line that closes a loop with one piece and ends open with the next",
        faces: 5,
        steps: [
            { op: 'lines', points: [[3, 4, 0], [3, 5, 2]] },
            { op: 'lines', points: [[3, 4, 0], [4, 4, 0], [4, 4, -1], [3, 4, -1], [3, 4, 0]] },
            { op: 'lines', points: [[3, 2, 0], [3, 5, 0], [3, 5, -2], [3, 2, -2], [3, 2, 0]] },
            { op: 'lines', points: [[1.2448348762192545, 1.041148922791594, 0], [5.632747685671118, 3.438276615812609, 0], [3.7150455312543063, 6.9486068633741, 0], [-0.6728672781975575, 4.551479170353085, 0], [1.2448348762192545, 1.041148922791594, 0]] },
            { op: 'lines', points: [[3, 4, 0], [5, 4, 0], [5, 8, 0], [3, 8, 0], [3, 4, 0]] },
            { op: 'lines', points: [[3, 4, 0], [6, 4, 0]] },
        ],
    },
    {
        name: "a loop two sheets cross at its corners",
        faces: 7,
        steps: [
            { op: 'lines', points: [[7, 0, 0], [3, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [4, -4, 0], [3, -4, 0], [3, 0, 0]] },
            { op: 'lines', points: [[3, -4, 0], [6, -1, 0], [5, -2, 3], [3, -4, 0]] },
            { op: 'lines', points: [[5.2448348762192545, -0.958851077208406, 0], [8.755165123780746, 0.958851077208406, 0], [9.23459066238495, 0.08126851531803325, 0], [5.7242604148234575, -1.8364336390987788, 0], [5.2448348762192545, -0.958851077208406, 0]] },
            { op: 'lines', points: [[4, -4, 0], [7, -1, 0], [4, -4, -3], [4, -4, 0]] },
        ],
    },
    {
        name: "the rest of an open sheet, cut off by a line across it",
        faces: 6,
        steps: [
            { op: 'lines', points: [[1, 4, 0], [1, 5, 0], [1, 7, 3], [1, 4, 0]] },
            { op: 'lines', points: [[2, 2, 0], [5, 5, 0], [5, 5, -3], [2, 2, -3], [2, 2, 0]] },
            { op: 'lines', points: [[1, 3, 0], [5, 3, 0], [5, 4, 0], [1, 4, 0], [1, 3, 0]] },
            { op: 'lines', points: [[3, 4, 0], [7, 4, 0], [7, 1, -3], [3, 1, -3], [3, 4, 0]] },
            { op: 'lines', points: [[3, 4, 0], [7, 3, -1]] },
        ],
    },
    {
        name: "the rest of a square that a standing sheet crosses",
        faces: 7,
        steps: [
            { op: 'lines', points: [[1, 2, 0], [5, 2, 0], [5, 5, 0], [1, 5, 0], [1, 2, 0]] },
            { op: 'lines', points: [[4, 3, 0], [4, 6, 0], [4, 3, 3], [4, 3, 0]] },
            { op: 'lines', points: [[4, 2, 0], [4, 6, 0], [4, 6, -1], [4, 2, -1], [4, 2, 0]] },
            { op: 'lines', points: [[3, 2, 0], [6, 2, 0], [6, 6, 0], [3, 6, 0], [3, 2, 0]] },
        ],
    },
    {
        name: "a line between two corners where three sheets meet and leave a gap",
        faces: 7,
        steps: [
            { op: 'arc', start: [-1, 2, 2], through: [2, 4, 2], end: [1, 3, 2] },
            { op: 'lines', points: [[2, 0, 0], [1, 5, 0], [1, 0, 0]] },
            { op: 'lines', points: [[0, 0, 2], [4, 7, 2]] },
            { op: 'lines', points: [[1, 0, 2], [1, 7, 2], [0, 0, 0], [1, 3, 2]] },
            { op: 'lines', points: [[1, 0, 0], [4, 6, 1.5], [1, 3, 0]] },
            { op: 'lines', points: [[1, 3, 2], [4, 6, 2], [2, 4, 0], [1, 3, 0], [1, 3, 2]] },
        ],
    },
    {
        name: "a line whose arrangement has a triangle outside the drawing",
        faces: 7,
        steps: [
            { op: 'lines', points: [[0, 4, 0], [1, 3, 0], [2, 0, 0], [0, 4, 0]] },
            { op: 'lines', points: [[-2, 0.1, 0], [2, 3, 0], [0, 0, 0], [-1, 1, 0]] },
            { op: 'lines', points: [[0, 0, 1], [0, 0, 0]] },
            { op: 'lines', points: [[0, 1, 0], [1, 4, 0]] },
        ],
    },
    {
        name: "a line across half a disc, two arcs and a loose line at its corner",
        steps: [
            { op: 'arc', start: [7, 0, 0], through: [5.5, 1.5, 0], end: [4, 0, 0] },
            { op: 'lines', points: [[4, 0, 0], [0, 0, 1]] },
            { op: 'lines', points: [[8, 0, 0], [4, 0, 0]] },
            { op: 'arc', start: [3, 0, 0], through: [3.5, 0.5, 0], end: [4, 0, 0] },
            { op: 'arc', start: [4, 0, 0], through: [3.5, -0.5, 0], end: [3, 0, 0] },
            { op: 'lines', points: [[4.5, 0, 0], [0, 4, 0]] },
        ],
    },
    {
        name: "a new face beside a sheet that already shares its edge",
        faces: 7,
        steps: [
            { op: 'lines', points: [[1, 0, 0], [2.04, 1, 0.52], [0.12239999999999995, 1, -0.4388], [1, 0, 0]] },
            { op: 'lines', points: [[3, 1, 0], [0, -1, 0]] },
            { op: 'lines', points: [[1, 0, 0], [1, 3, 0], [0, 0, -1], [1, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [4, 0, 0], [0, 1, 0], [0, 0, 0]] },
            { op: 'lines', points: [[1, 0, 0], [2, 1, 0]] },
        ],
    },
    {
        name: "a region whose first corner is straight but for rounding",
        faces: 13,
        steps: [
            { op: 'lines', points: [[0, 4, 0], [0, 6, 0], [0, 6, -3], [0, 4, -3], [0, 4, 0]] },
            { op: 'lines', points: [[0, 6, 0], [4, 7, 0]] },
            { op: 'lines', points: [[2, 0, 0], [6, 0, 0], [2, 0, 4], [2, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [6, 0, 0], [6, 1, 0], [4, 1, 0], [4, 0, 0]] },
            { op: 'lines', points: [[0, 6, -3], [1, 6, -3], [1, 7, -3], [0, 6, -3]] },
            { op: 'lines', points: [[3, 1, 0], [7, -2, 0]] },
            { op: 'lines', points: [[2, 0, 0], [8, 0, 0], [8, -2, 0], [2, -2, 0], [2, 0, 0]] },
            { op: 'lines', points: [[0.24483487621925448, -0.958851077208406, 0], [4.632747685671118, 1.438276615812609, 0], [6.071024301483727, -1.1944710698585093, 0], [1.6831114920318635, -3.5915987628795243, 0], [0.24483487621925448, -0.958851077208406, 0]] },
        ],
    },
    {
        name: "the floor beside a wall's foot, divided by a line that runs on from the foot",
        faces: 3,
        steps: [
            { op: 'lines', points: [[0, -3, 0], [6, -3, 0], [6, 3, 0], [0, 3, 0], [0, -3, 0]] },
            { op: 'lines', points: [[0, 0, 0], [4, 0, 0], [4, 0, 3], [0, 0, 3], [0, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [6, 0, 0]] },
        ],
    },
    {
        name: "a wall drawn after the line that runs on from its foot",
        faces: 3,
        steps: [
            { op: 'lines', points: [[0, -3, 0], [6, -3, 0], [6, 3, 0], [0, 3, 0], [0, -3, 0]] },
            { op: 'lines', points: [[4, 0, 0], [6, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [4, 0, 0], [4, 0, 3], [0, 0, 3], [0, 0, 0]] },
        ],
    },
    {
        name: "a wall on the edges of two sheets that lie on either side of its foot",
        faces: 3,
        steps: [
            { op: 'lines', points: [[0, 0, 0], [2, 0, 0], [1, 2, 0], [0, 0, 0]] },
            { op: 'lines', points: [[2, 0, 0], [4, 0, 0], [3, -2, 0], [2, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [4, 0, 3], [0, 0, 3], [0, 0, 0]] },
        ],
    },
    {
        name: "two arcs that close at a corner of a sheet with a loose line",
        faces: 2,
        steps: [
            { op: 'lines', points: [[4, 0, 0], [6, 0, 0], [4, 2, 0], [4, 0, 0]] },
            { op: 'lines', points: [[4, 0, 0], [0, 0, 1]] },
            { op: 'arc', start: [3, 0, 0], through: [3.5, 0.5, 0], end: [4, 0, 0] },
            { op: 'arc', start: [4, 0, 0], through: [3.5, -0.5, 0], end: [3, 0, 0] },
        ],
    },
    {
        name: "a sheet on two edges that have a face already, at one corner",
        faces: 6,
        steps: [
            { op: 'lines', points: [[2, 0, 0], [5, 0, 0], [5, 0, -3], [2, 0, -3], [2, 0, 0]] },
            { op: 'lines', points: [[2, 0, 0], [4, 0, 0], [4, 2, 0], [2, 2, 0], [2, 0, 0]] },
            { op: 'lines', points: [[2, 0, 0], [4, 2, 0], [2, 0, 1], [2, 0, 0]] },
            { op: 'lines', points: [[2, 0, -3], [5, 3, 1]] },
            { op: 'lines', points: [[4, 2, 0], [4, 4, 0], [4, 4, -3], [4, 2, -3], [4, 2, 0]] },
        ],
    },
    {
        name: "a square closed across two standing sheets that lean",
        faces: 8,
        steps: [
            { op: 'lines', points: [[1, 1.5, 0], [4, 3, 0], [3.1, 1.8, -3], [0.1, 0.3, -3], [1, 1.5, 0]] },
            { op: 'lines', points: [[1, 2, 0], [3, 3, 0], [-0.2, 0.4, -4], [1, 2, 0]] },
            { op: 'lines', points: [[3, 3, 0], [4, 3, 0], [4, 1, 0], [3, 1, 0], [3, 3, 0]] },
            { op: 'lines', points: [[1, 0, 0], [3, 1, 0], [1.8, -0.6, -4], [-0.2, -1.6, -4], [1, 0, 0]] },
            { op: 'lines', points: [[0, 3, 0], [2, 3, 0], [2, -1, 0], [0, -1, 0], [0, 3, 0]] },
        ],
    },
    {
        name: "a triangle whose edges two leaning sheets already have",
        faces: 6,
        steps: [
            { op: 'lines', points: [[3, 4, 1], [7, 5, 1], [3, 5, 1], [3, 4, 1]] },
            { op: 'lines', points: [[1, 3, 1], [7, 6, 1], [6.7, 5.6, 0], [0.7, 2.6, 0], [1, 3, 1]] },
            { op: 'lines', points: [[1, 3, 1], [3, 3, 1], [3, 7, 1], [1, 3, 1]] },
            { op: 'lines', points: [[3, 7, 1], [6.510330247561, 8.917702154417, 1], [4.592628093145, 12.428032401978, 1], [1.082297845583, 10.510330247561, 1], [3, 7, 1]] },
        ],
    },
    {
        name: "three parts of a square that two leaning sheets cross, closed by one line",
        faces: 6,
        steps: [
            { op: 'lines', points: [[1, 3, 0], [4, 3, 0], [4, -1, -4], [1, -1, -4], [1, 3, 0]] },
            { op: 'lines', points: [[0, 2, 0], [4, 4, 0], [1.2, 3.6, 4], [0, 2, 0]] },
            { op: 'lines', points: [[1, 2, 0], [4, 2, 0], [4, 6, 0], [1, 6, 0], [1, 2, 0]] },
            { op: 'lines', points: [[4, 0, 0], [8, 4, 4]] },
        ],
    },
    {
        name: "a square across the edge of an upright triangle, closed by one line",
        faces: 6,
        steps: [
            { op: 'lines', points: [[3, -1, 0], [5, 1, 0], [5, 1, 3], [3, -1, 3], [3, -1, 0]] },
            { op: 'lines', points: [[3, 3, 0], [7, 7, 0], [6, 6, -2], [3, 3, 0]] },
            { op: 'lines', points: [[0, 4, 0], [4, 8, 0], [4, 8, 1], [0, 4, 1], [0, 4, 0]] },
            { op: 'lines', points: [[2, 4, 0], [5, 4, 0], [5, 0, 0], [2, 0, 0], [2, 4, 0]] },
            { op: 'lines', points: [[3, 3, 0], [5, 3, 0], [5, 4, 0], [3, 3, 0]] },
            { op: 'lines', points: [[5, 0, 0], [9, 0, 0], [9, -2, 0], [5, -2, 0], [5, 0, 0]] },
        ],
    },
    {
        name: "squares and triangles along the foot of two sheets",
        faces: 10,
        steps: [
            { op: 'lines', points: [[1, 4, 0], [5, 4, 0], [5, 7, 3], [1, 7, 3], [1, 4, 0]] },
            { op: 'lines', points: [[2, 4, 0], [5.510330247561, 5.917702154417, 0], [3.275739585177, 5.836433639099, 0], [2, 4, 0]] },
            { op: 'lines', points: [[2, 3, 0], [3, 6, 0]] },
            { op: 'lines', points: [[-1, 4, 0], [5, 4, 0], [5, 4, 4], [-1, 4, 4], [-1, 4, 0]] },
            { op: 'lines', points: [[1, 4, 0], [2, 4, 0], [2, 3, 0], [1, 3, 0], [1, 4, 0]] },
            { op: 'lines', points: [[-1, 4, 4], [3, 4, 4], [-1, 7, 4], [-1, 4, 4]] },
            { op: 'lines', points: [[0, 1, 0], [2, 1, 0], [3, 4, 0], [0, 1, 0]] },
        ],
    },
    {
        name: "a square through a floor, on an edge with a sheet standing on it",
        faces: 6,
        steps: [
            { op: 'lines', points: [[0, 0, 0], [3, 0, 0], [0, -4, 0], [0, 0, 0]] },
            { op: 'lines', points: [[1, 0, 0], [3, 4, 4], [0, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [3.510330247561, 1.917702154417, 0], [2.795284716307, -3.030904708957, 0], [0, 0, 0]] },
            { op: 'lines', points: [[0, 0, 0], [0.87758256189, 0, 0.479425538604], [1.357008100495, 0, -0.398157023286], [0.479425538604, 0, -0.87758256189], [0, 0, 0]] },
        ],
    },
    {
        name: "a wall that ends at a corner two sheets share",
        faces: 4,
        steps: [
            { op: 'lines', points: [[3, 4, 1], [5.3, 5.4, 2], [3.3, 4.4, 2], [3, 4, 1]] },
            { op: 'lines', points: [[3.3, 4.4, 2], [6.3, 4.4, 2], [6.3, 6.4, 2], [3.3, 4.4, 2]] },
            { op: 'lines', points: [[4, 7, 0], [4, 7, 2], [4, 4, 2], [4, 4, 0]] },
        ],
    },
    {
        name: "a sheet across the corner of a wall, with a loose line below it",
        faces: 4,
        steps: [
            { op: 'lines', points: [[4, 3, 0], [5, 4, 0], [4, 3, -2], [4, 3, 0]] },
            { op: 'lines', points: [[3, 4, 0], [4, 4, 0], [6, 4, -1], [3, 4, 0]] },
            { op: 'lines', points: [[4, 1, 0], [4, 4, 0], [4, 4, -4], [4, 1, -4], [4, 1, 0]] },
            { op: 'lines', points: [[4, 3, -2], [4, 5, -5], [4, 3, -2]] },
        ],
    },
    {
        name: "a line divides a face at a corner with a loose line off the plane",
        faces: 5,
        steps: [
            { op: 'lines', points: [[3, 4, 0], [6, 4, 0], [6, 8, 0], [3, 8, 0], [3, 4, 0]] },
            { op: 'lines', points: [[3, 6, 0], [5, 6, 0], [3, 7, 0], [3, 6, 0]] },
            { op: 'lines', points: [[5, 6, 0], [5.796314046572, 6.796314046572, 2.714016200989]] },
            { op: 'lines', points: [[3, 4, 0], [4, 4, 0], [4, 8, 0], [3, 8, 0], [3, 4, 0]] },
        ],
    },
    {
        name: "loose lines on the ground through the foot of two sheets",
        faces: 4,
        steps: [
            { op: 'lines', points: [[1, 0, 0], [1, 2, 0], [1, 0, -2], [1, 0, 0]] },
            { op: 'lines', points: [[0, 1, 0], [4, 1, 0], [0, 1, 3], [0, 1, 0]] },
            { op: 'lines', points: [[3, 2.5, 0], [0, 1, 0]] },
            { op: 'lines', points: [[0, 1, 0], [4, 5, 0]] },
            { op: 'lines', points: [[3, 0, 0], [5, 1, 0], [3, 0, 0]] },
        ],
    },
    {
        name: "squares that overlap round the foot of a standing triangle",
        faces: 7,
        steps: [
            { op: 'lines', points: [[3, 1, 0], [8, 1, 0], [8, 0, 0], [3, 0, 0], [3, 1, 0]] },
            { op: 'lines', points: [[3, 0, 0], [3, 2, 0], [3, 2, -3], [3, 0, 0]] },
            { op: 'lines', points: [[1, 0, 0], [5, 0, 0], [5, 4, 0], [1, 4, 0], [1, 0, 0]] },
            { op: 'lines', points: [[1, 2, 0], [2, 2.5, 0], [2.6, 3.3, 2], [1.6, 2.8, 2], [1, 2, 0]] },
            { op: 'lines', points: [[3, 0, 0], [4, -1, 0]] },
            { op: 'lines', points: [[-1, 2, 0], [3, 2, 0], [3, -2, 0], [-1, -2, 0], [-1, 2, 0]] },
        ],
    },
    {
        name: "a line through the tip of a foot that a face beside it lies over",
        faces: 21,
        steps: [
            { op: 'lines', points: [[1, 0, 0], [1, 4, 0]] },
            { op: 'arc', start: [1, 4, 0], through: [1, 2, -2], end: [1, 0, 0] },
            { op: 'lines', points: [[1, 0, 0], [5, 1, 0]] },
            { op: 'lines', points: [[2, -2, 0], [2, 1, 0], [0, 1, -1], [0, -2, -1], [2, -2, 0]] },
            { op: 'lines', points: [[1.5, -1.25, -0.25], [1.5, 0.25, -0.25], [0.5, 0.25, -0.75], [0.5, -1.25, -0.75], [1.5, -1.25, -0.25]] },
            { op: 'lines', points: [[2, -2, 0], [1.5, -1.25, -0.25]] },
            { op: 'lines', points: [[-1, 0, 0], [4, 0, 0], [4, 2, 0], [-1, 2, 0], [-1, 0, 0]] },
            { op: 'lines', points: [[1, 0, 0], [4, 0, 0], [1, 4, 0], [1, 0, 0]] },
            { op: 'lines', points: [[1, 0, 0], [3, 2, 0], [3, 2, 3], [1, 0, 3], [1, 0, 0]] },
            { op: 'lines', points: [[1, 0, 0], [5, 0, 0], [5, -4, 0], [1, -4, 0], [1, 0, 0]] },
            { op: 'lines', points: [[0, 1, 0], [5, 1, 0], [5, 4, 0], [0, 4, 0], [0, 1, 0]] },
        ],
    },
    {
        name: "a hexagonal bipyramid face by face, a section through both apexes closed early",
        faces: 12,
        steps: [
            { op: 'lines', points: [[-1.5, -2.598076, 0], [0, 0, 4], [1.5, -2.598076, 0], [-1.5, -2.598076, 0]] },
            { op: 'lines', points: [[1.5, 2.598076, 0], [0, 0, 4], [3, 0, 0], [1.5, 2.598076, 0]] },
            { op: 'lines', points: [[-1.5, 2.598076, 0], [-3, 0, 0], [0, 0, 4], [-1.5, 2.598076, 0]] },
            { op: 'lines', points: [[1.5, 2.598076, 0], [0, 0, -4], [-1.5, 2.598076, 0], [1.5, 2.598076, 0]] },
            { op: 'lines', points: [[-1.5, -2.598076, 0], [1.5, -2.598076, 0], [0, 0, -4], [-1.5, -2.598076, 0]] },
            { op: 'lines', points: [[0, 0, -4], [1.5, -2.598076, 0], [3, 0, 0], [0, 0, -4]] },
            { op: 'lines', points: [[-3, 0, 0], [-1.5, 2.598076, 0], [0, 0, -4], [-3, 0, 0]] },
            { op: 'lines', points: [[0, 0, -4], [-3, 0, 0], [-1.5, -2.598076, 0], [0, 0, -4]] },
            { op: 'lines', points: [[0, 0, 4], [1.5, 2.598076, 0], [-1.5, 2.598076, 0], [0, 0, 4]] },
            { op: 'lines', points: [[0, 0, 4], [-3, 0, 0], [-1.5, -2.598076, 0], [0, 0, 4]] },
            { op: 'lines', points: [[0, 0, 4], [1.5, -2.598076, 0], [3, 0, 0], [0, 0, 4]] },
            { op: 'lines', points: [[0, 0, -4], [3, 0, 0], [1.5, 2.598076, 0], [0, 0, -4]] },
        ],
    },
    {
        // Filled-area drawing 1129: the triangle's last side leaves the
        // plane of the half disc it ends on, beside a loose line leaving it too.
        name: "a triangle closed beside a half disc standing on its plane",
        steps: [
            { op: 'lines', points: [[1, 1, 0], [5, 5, 0]] },
            { op: 'arc', start: [5, 5, 0], through: [3, 3, 1], end: [1, 1, 0] },
            { op: 'lines', points: [[1, 1, 0], [3, 1, 0], [1, -1, 0], [1, 1, 0]] },
            { op: 'lines', points: [[1, 1, 0], [5, 3, 0]] },
            { op: 'arc', start: [5, 3, 0], through: [2.7, 1.6, -1], end: [1, 1, 0] },
            { op: 'lines', points: [[-1, 1, 0], [3, 1, 0], [3, 1, 1], [-1, 1, 1], [-1, 1, 0]] },
            { op: 'lines', points: [[1, 1, 0], [2, 1, 0], [1, 5, 0], [1, 1, 0]] },
        ],
    },
    {
        // Filled-area drawing 50: a triangle closed over rectangles and a
        // standing arc. Its last side was drawn as a line only, the region
        // left unfilled (10 faces).
        name: "a triangle closed over rectangles beside a standing arc",
        steps: [
            { op: 'lines', points: [[0, 2, 0], [2, 2, 0], [2, 5, 0], [0, 5, 0], [0, 2, 0]] },
            { op: 'lines', points: [[0, 2, 0], [2.7952, -1.031, 0]] },
            { op: 'lines', points: [[1, 4, 0], [5, 4, 0], [3, 7, 0], [1, 4, 0]] },
            { op: 'arc', start: [1, 1, 0], through: [1, 2.5, 0.75], end: [1, 4, 0] },
            { op: 'lines', points: [[1, 2, 0], [4, 2, 0], [4, 0, 0], [1, 0, 0], [1, 2, 0]] },
            { op: 'lines', points: [[1.75, 1.5, 0], [3.25, 1.5, 0], [3.25, 0.5, 0], [1.75, 0.5, 0], [1.75, 1.5, 0]] },
            { op: 'lines', points: [[1, 2, 0], [1.75, 1.5, 0]] },
            { op: 'lines', points: [[0, 2, 0], [1, 2, 0], [1, 6, 0], [0, 2, 0]] },
        ],
        faces: 11,
    },
];

/** The half-edges that no walk round their corner reaches: a fan the corner lost. */
function lostHalfEdges(mesh: HalfEdgeMesh): HalfEdge[] {
    const reached = new Set([...mesh.vertices.values()].flatMap((v) => (v.halfEdge ? collectVertexFans(v, mesh.loopWalkBound(), 'drawFinds').flat() : [])));
    return [...mesh.halfEdges.values()].filter((h) => !reached.has(h));
}

describe('drawings the draw fuzzer found', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it.each(FINDS)('$name', ({ steps, faces }) => {
        const { failure, mesh } = runDrawing({ steps });
        expect(failure).toBeNull();
        expect(lostHalfEdges(mesh).map((h) => h.id)).toEqual([]);
        if (faces !== undefined) expect(mesh.faces.size).toBe(faces);
    });
});
