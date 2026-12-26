/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { sketchDrawCurve, sketchDrawSegment } from './ArrangementFaceSync';

/**
 * An arc and the straight edge between its ends bound a flat region, which
 * gets a face whatever that edge already carries: nothing, one face or two.
 */
describe('an arc over a drawn edge gets its face', () => {
    beforeAll(async () => {
        await loadKernel();
        await loadCurveIntersectionSolver();
    });

    type P = [number, number, number];
    const at = (mesh: HalfEdgeMesh, p: P) => resolveDrawVertex(mesh, new Vector3(...p));

    function lines(mesh: HalfEdgeMesh, ...points: P[]): void {
        for (let i = 1; i < points.length; i++) {
            const a = at(mesh, points[i - 1]);
            const b = at(mesh, points[i]);
            if (!mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
            expect(validateMesh(mesh).map(String)).toEqual([]);
        }
    }

    function arc(mesh: HalfEdgeMesh, start: P, through: P, end: P): void {
        const a = at(mesh, start);
        const b = at(mesh, end);
        sketchDrawCurve(mesh, a, b, arcFromThreePoints(a.position, new Vector3(...through), b.position), true);
        expect(validateMesh(mesh).map(String)).toEqual([]);
    }

    /** The faces with an arc on their outline. */
    const arcFaces = (mesh: HalfEdgeMesh): Face[] =>
        [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).some((h) => h.curve.type === 'arc'));

    it('an edge two walls share', () => {
        const mesh = new HalfEdgeMesh();
        lines(mesh, [0, 0, 0], [4, 0, 0], [4, 0, 2], [0, 0, 2], [0, 0, 0]);
        lines(mesh, [4, 0, 0], [4, 0, -2], [0, 0, -2], [0, 0, 0]);
        arc(mesh, [0, 0, 0], [2, 1, 0], [4, 0, 0]);
        expect(mesh.faces.size).toBe(3);
        expect(arcFaces(mesh)).toHaveLength(1);
        expect(mesh.getFaceHalfEdges(arcFaces(mesh)[0])).toHaveLength(2);
    });

    it('a loose line from a sheet\'s corner, both ends on the ground and the arc off it', () => {
        const mesh = new HalfEdgeMesh();
        lines(mesh, [3, 1, 0], [3, 3, 0], [3, 3, -4], [3, 1, -4], [3, 1, 0]);
        lines(mesh, [3, 1, 0], [5, -1, 0]);
        lines(mesh, [3, 1, 0], [4, 1, 0]);
        arc(mesh, [4, 1, 0], [3.5, 1.5, 0.5], [3, 1, 0]);
        expect(mesh.faces.size).toBe(2);
        expect(arcFaces(mesh)).toHaveLength(1);
    });

    it('a straight run of two edges, one with two faces and one with one', () => {
        const mesh = new HalfEdgeMesh();
        lines(mesh, [2, 0, 0], [4, 0, 0], [3, 3, 0], [2, 0, 0]);
        lines(mesh, [2, 0, 0], [5, 0, 0], [5, -3, -3], [2, -3, -3], [2, 0, 0]);
        arc(mesh, [2, 0, 0], [3.5, -0.75, 0], [5, 0, 0]);
        expect(mesh.faces.size).toBe(3);
        expect(mesh.getFaceHalfEdges(arcFaces(mesh)[0])).toHaveLength(3);
    });

    it('the arc first, then a line under it from a sheet\'s corner', () => {
        const mesh = new HalfEdgeMesh();
        arc(mesh, [3, 4, 2], [3, 5, 1.5], [3, 6, 2]);
        lines(mesh, [1, 4, 2], [7, 4, 2], [7, 1, 2], [1, 1, 2], [1, 4, 2]);
        lines(mesh, [3, 4, 2], [3, 8, 2]);
        expect(mesh.faces.size).toBe(2);
        expect(arcFaces(mesh)).toHaveLength(1);
    });
});
