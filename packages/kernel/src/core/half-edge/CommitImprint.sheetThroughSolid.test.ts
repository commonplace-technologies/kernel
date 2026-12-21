/**
 * ADR-110 D3 guard (decision 2026-10-24, `opensAClosedShell`) on the
 * commit imprint: a sheet moved through a box divides each box face it
 * crosses, and the box divides it; joining a crossing as one edge would
 * pair each sheet piece with a box face (round the crossing they
 * alternate) and part the box's own use, leaving it open under `twin`
 * walks. The join is refused from either side, so the box stays a solid
 * and each keeps its copy of the crossing. Until 2026-10-26 the guard
 * read only the edge's existing ring, and a crossing joined from the
 * sheet's side (the box face the `use`) opened the box. Three frames.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';
import { loadRadialRing } from './RadialRingCore';
import { findSolidShells } from './DisjointShells';

const FRAMES: Array<{ name: string; k: number; o: Vector3 }> = [
    { name: 'unit, at the origin', k: 1, o: new Vector3() },
    { name: 'building scale, off the origin', k: 40, o: new Vector3(300, -120, 75) },
    { name: 'small', k: 0.01, o: new Vector3(0.5, 0.25, 0) },
];

describe.each(FRAMES)('a sheet moved through a box leaves the box a solid — $name', ({ k, o }) => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z).multiplyScalar(k).add(o);
    const line = (m: HalfEdgeMesh, a: Vector3, b: Vector3) => {
        const v1 = resolveDrawVertex(m, a);
        const v2 = resolveDrawVertex(m, b);
        if (v1 !== v2) sketchDrawSegment(m, v1, v2);
    };

    beforeAll(async () => {
        await loadKernel();
        await loadCommitImprint();
        await loadRadialRing();
    }, 120_000);

    it('cut both ways, nothing joined, the box still a closed shell', () => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(m, [P(0, 0, 0), P(2, 0, 0), P(2, 2, 0), P(0, 2, 0)], 2 * k);
        // A slanted plate drawn 10 along x, then moved into the box: it
        // crosses the faces y = 0, y = 2, x = 2 and the top.
        const ps = [P(10.5, -1, 0.5), P(10.5, 3, 0.5), P(13, 3, 1.5), P(13, -1, 1.5)];
        for (let i = 0; i < ps.length; i++) line(m, ps[i], ps[(i + 1) % ps.length]);
        const before = m.toJSON();
        const dx = 10 * k;
        for (const v of m.vertices.values()) if (v.position.x > o.x + 5 * k) v.position.x -= dx;
        m.fromJSON(m.toJSON());
        const impl = commitImprintImplOrNull()!;
        const report = impl.imprintCommitted(m, impl.subjectSince(m, before));
        expect(report.cutFaces).toBe(4);
        expect(findSolidShells(m).solids).toHaveLength(1);
        expect([...m.halfEdges.values()].some((h) => h.radialNext)).toBe(false);
        expect(validateMesh(m, '+1', { checkRadialRing: true })).toEqual([]);
    });
});
