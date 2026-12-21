/**
 * The model's faces a folding sheet can reach. A face's corners bound it
 * only when it is flat with straight sides: a disc bounded by one circle
 * has one corner, which may lie out of reach while the disc spans the
 * sheet (found with the face reads on curved sides, 2026-12-04).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { draw, meshVerbContext } from '../kernelApi';
import { readFoldSheet } from './FoldSheet';
import { readModelObstacles } from './ModelObstacles';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

describe('readModelObstacles', () => {
    it('keeps a disc over the sheet whose one corner is out of reach', async () => {
        const mesh = new HalfEdgeMesh();
        const vs = [[-1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [-1, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        vs.forEach((v, k) => mesh.makeFaceEdge(v, vs[(k + 1) % vs.length]));
        mesh.makeFaceEdge(vs[1], vs[4]);
        const sheetFaces = [...mesh.faces.keys()];
        expect((await draw.circle(meshVerbContext(mesh), { center: [0, 0.5, 0.5], radius: 20, normal: [0, 0, 1] })).ok).toBe(true);
        const q = kernelQuery(mesh);
        const discId = q.faceIds().find((id) => !sheetFaces.includes(id))!;
        // Its one corner is 20 away; the sheet reaches about 2.
        const corner = q.position(q.face(discId)!.outline[0])!;
        expect(Math.hypot(corner[0], corner[1] - 0.5)).toBeCloseTo(20, 9);
        const read = readFoldSheet(q, sheetFaces);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        const { triangles } = readModelObstacles(q, read.sheet, 0, sheetFaces);
        expect(triangles.length).toBe(1);
        expect(triangles[0].length).toBeGreaterThan(0);
    });
});
