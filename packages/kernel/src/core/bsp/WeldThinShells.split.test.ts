/**
 * `withoutWeldThinShells` measures each shell on a copy split off with the
 * others in one pass (`solidShellsKeepingIds`), where it used to copy the
 * whole mesh once per shell (`solidPartOf`). The two copies must measure
 * the same to the last bit, so the verdict, and the Boolean's result,
 * cannot change: flat and curved shells, side by side and cut apart.
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { findSolidShells, solidPartOf, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { cuboid } from '../verbs/cuboidVerb';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';
import { withoutWeldThinShells } from './WeldThinShells';

type P = [number, number, number];
async function addBox(mesh: HalfEdgeMesh, at: P, size: P): Promise<void> {
    const [x, y, z] = at, [w, d, h] = size;
    const corners: [P, P, P, P] = [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]];
    expect((await cuboid(meshVerbContext(mesh), { base: { shape: 'rectangle', corners }, height: h })).ok).toBe(true);
}
async function addCylinder(mesh: HalfEdgeMesh, center: P, radius: number, height: number): Promise<void> {
    const rim: P = [center[0] + radius, center[1], center[2]];
    const r = await cuboid(meshVerbContext(mesh), { base: { shape: 'sector', center, rim, normal: [0, 0, 1], sweep: 2 * Math.PI }, height });
    expect(r.ok).toBe(true);
}
const measures = (m: HalfEdgeMesh): [number, number] => {
    let area = 0;
    for (const face of m.faces.values()) area += computeFaceSurfaceArea(m, face);
    return [area, computeSignedVolume(m)];
};
function expectSameMeasures(mesh: HalfEdgeMesh): number {
    const { solids } = findSolidShells(mesh);
    const parts = solidShellsKeepingIds(mesh, solids);
    solids.forEach((shell, i) => {
        const [a0, v0] = measures(solidPartOf(mesh, [shell])), [a1, v1] = measures(parts[i]);
        expect(Object.is(a1, a0), `shell ${i} area`).toBe(true);
        expect(Object.is(v1, v0), `shell ${i} volume`).toBe(true);
    });
    return solids.length;
}

describe('withoutWeldThinShells: one split, the same measures as a whole-mesh copy per shell', () => {
    it('flat and curved shells side by side, far from the origin too', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        await addBox(mesh, [0, 0, 0], [1, 2, 3]);
        await addBox(mesh, [5, 0, 0], [0.5, 0.5, 0.5]);
        await addCylinder(mesh, [10, 0, 0], 0.7, 2);
        await addCylinder(mesh, [1e5 + 0.3, 2e5, 0], 1.3, 0.4);
        await addBox(mesh, [1e5, 2e5 + 4, 7], [3, 1e-3, 2]);
        expect(expectSameMeasures(mesh)).toBe(5);
        expect(withoutWeldThinShells(mesh)).toBe(mesh);
    });

    it('a Boolean result of several pieces, cut through flat and curved walls', async () => {
        await loadKernel();
        await loadExactBooleanEngine();
        const a = new HalfEdgeMesh();
        await addBox(a, [0, 0, 0], [6, 2, 1]);
        await addCylinder(a, [8, 1, 0], 1, 1);
        const b = new HalfEdgeMesh();
        await addBox(b, [2, -1, -1], [1, 4, 3]);
        await addBox(b, [7.5, -1, -1], [1, 4, 3]);
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(expectSameMeasures(r.mesh)).toBe(4);
    });
});
