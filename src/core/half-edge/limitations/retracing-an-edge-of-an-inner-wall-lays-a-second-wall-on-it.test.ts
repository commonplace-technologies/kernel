// Regression for docs/limitations/retired/retracing-an-edge-of-an-inner-wall-lays-a-second-wall-on-it.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../../controller/DrawCommit';
import { addOrientedCuboidShell } from '../CuboidBuilder';
import { loadCommitImprint } from '../CommitImprintCore';
import { loadRadialRing } from '../RadialRingCore';

// A wall drawn across the box [0, 2]³ on its faces (the plane x = 1,
// plan 110 §4.3) is a face joined on four edges, each of which divides a
// box face. Drawing one of those lines again closes the same loop of
// shared edges, and `SheetOnSharedEdge.acceptLoop` takes it again: its
// checks for a face the loop already bounds read only the first use of
// each edge (the box's two faces), not the wall's. A second face was
// made lying exactly on the wall, and each retrace added one more.
// Retired 2026-10-25: `acceptLoop` refuses a loop a face already bounds
// on any use of its edges (`boundsAFace`).
describe('retracing an edge of an inner wall lays a second wall on it', () => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const line = (m: HalfEdgeMesh, a: Vector3, b: Vector3) => {
        const v1 = resolveDrawVertex(m, a);
        const v2 = resolveDrawVertex(m, b);
        if (v1 !== v2) sketchDrawSegment(m, v1, v2);
    };
    const walls = (m: HalfEdgeMesh) => [...m.faces.values()]
        .filter((f) => m.getFaceVertices(f).every((v) => Math.abs(v.position.x - 1) < 1e-9));
    const retraced = () => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(m, [P(0, 0, 0), P(2, 0, 0), P(2, 2, 0), P(0, 2, 0)], 2);
        const ps = [P(1, 0, 0), P(1, 2, 0), P(1, 2, 2), P(1, 0, 2)];
        for (let i = 0; i < ps.length; i++) line(m, ps[i], ps[(i + 1) % ps.length]);
        expect(m.faces.size).toBe(11);
        line(m, P(1, 0, 2), P(1, 0, 0));
        return m;
    };

    beforeAll(async () => {
        await loadKernel();
        await loadCommitImprint();
        await loadRadialRing();
    }, 120_000);

    it('CLOSED 2026-10-25: retracing a wall\'s edge changes nothing (F 11, one wall)', () => {
        const m = retraced();
        expect(m.faces.size).toBe(11);
        expect(walls(m)).toHaveLength(1);
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true })).toEqual([]);
    });
});
