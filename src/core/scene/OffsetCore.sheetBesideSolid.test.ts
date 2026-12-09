/**
 * An inward push carved by the composer on a solid that has open geometry
 * beside it in the same mesh (NIST STC 07 AP242-e3: two 'Fill.1' sheet
 * bodies the file places in the part). Manifold refused the whole host as
 * non-manifold; the closed shells are carved and the sheet rides along.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { loadRailSweep } from './railSweepLoader';
import { carvePocketIntoSolid, type OffsetNotice } from './OffsetCore';

beforeAll(async () => {
    await loadRailSweep(); // the kernel's Boolean composes a committed push
});

/** A 2-unit cube and, beside it, one face of another cube: a lone sheet. */
function cubeWithSheet(): { mesh: HalfEdgeMesh; top: Face; sheet: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
    const solid = new Set(mesh.faces.keys());
    addCuboidShell(mesh, { min: new Vector3(5, 0, 0), max: new Vector3(6, 1, 1) });
    const extra = [...mesh.faces.values()].filter((f) => !solid.has(f.id));
    const sheet = extra.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 1))!;
    mesh.deleteEntities(new Set(extra.filter((f) => f !== sheet).map((f) => f.id)));
    const top = [...mesh.faces.values()].find((f) => solid.has(f.id) && mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 2))!;
    return { mesh, top, sheet };
}

describe('carvePocketIntoSolid beside a sheet', () => {
    it('carves the solid and keeps the sheet', () => {
        const { mesh, top, sheet } = cubeWithSheet();
        expect(mesh.getFaceHalfEdges(sheet).every((h) => !h.twin?.face)).toBe(true);
        const notices: OffsetNotice[] = [];
        const ok = carvePocketIntoSolid(mesh, top, -0.5, new Vector3(), { notify: (n) => notices.push(n), formatDistance: String });
        expect(notices).toEqual([]);
        expect(ok).toBe(true);
        // The cube is 0.5 shorter (2 × 2 × 1.5), and still one closed shell.
        const shells = findSolidShells(mesh);
        expect(shells.solids).toHaveLength(1);
        expect(computeSignedVolume(solidPartOf(mesh, shells.solids))).toBeCloseTo(6, 6);
        const kept = mesh.faces.get(sheet.id);
        expect(kept).toBeDefined();
        expect(mesh.getFaceVertices(kept!, 'outer').map((v) => v.position.toArray()).sort()).toEqual(
            [[5, 0, 1], [5, 1, 1], [6, 0, 1], [6, 1, 1]].sort(),
        );
    });
});
