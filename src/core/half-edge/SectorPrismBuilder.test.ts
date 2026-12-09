import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { addSectorPrismShell, type BaseSector } from './SectorPrismBuilder';
// (Loads the arrangement: a loop the builder closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

const Z = new Vector3(0, 0, 1);

function sector(sweep: number, normal = Z, center = new Vector3(0, 0, 0), rim = new Vector3(2, 0, 0)): BaseSector {
    return { center, rim, normal, sweep };
}

describe('addSectorPrismShell', () => {
    it.each([
        ['a quarter turn', Math.PI / 2, 5],
        ['a half turn (its arc in two)', Math.PI, 6],
        ['three quarters (a concave base, its arc in two)', 1.5 * Math.PI, 6],
        ['a full turn', 2 * Math.PI, 3],
    ])('%s, raised up, is a valid outward-wound shell of the right volume', (_label, sweep, faces) => {
        const mesh = new HalfEdgeMesh();
        addSectorPrismShell(mesh, sector(sweep), 3);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        const expected = 0.5 * 4 * sweep * 3;
        // Measured on the composer's triangles, so a chord short of exact.
        expect(computeSignedVolume(mesh) / expected).toBeCloseTo(1, 2);
        // Raised on the side asked for — past a half turn too, where one
        // arc edge would have wound its corners the other way.
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.min(...zs)).toBeCloseTo(0, 9);
        expect(Math.max(...zs)).toBeCloseTo(3, 9);
    });

    it.each([
        ['a quarter turn', Math.PI / 2],
        ['three quarters', 1.5 * Math.PI],
        ['a full turn', 2 * Math.PI],
    ])('%s, raised down, is still wound outward', (_label, sweep) => {
        const mesh = new HalfEdgeMesh();
        addSectorPrismShell(mesh, sector(sweep), -3);
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeSignedVolume(mesh) / (0.5 * 4 * sweep * 3)).toBeCloseTo(1, 2);
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.min(...zs)).toBeCloseTo(-3, 9);
        expect(Math.max(...zs)).toBeCloseTo(0, 9);
    });

    it('keeps the rim point as a vertex of a full turn', () => {
        const mesh = new HalfEdgeMesh();
        addSectorPrismShell(mesh, sector(2 * Math.PI, Z, new Vector3(1, 1, 0), new Vector3(1, 4, 0)), 2);
        const atRim = [...mesh.vertices.values()].some((v) => v.position.distanceTo(new Vector3(1, 4, 0)) < 1e-9);
        expect(atRim).toBe(true);
    });

    it('builds on a tilted plane', () => {
        const mesh = new HalfEdgeMesh();
        const n = new Vector3(1, 0, 1).normalize();
        const rim = new Vector3(0, 2, 0);
        addSectorPrismShell(mesh, sector(Math.PI / 3, n, new Vector3(0, 0, 0), rim), 1.5);
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeSignedVolume(mesh) / (0.5 * 4 * (Math.PI / 3) * 1.5)).toBeCloseTo(1, 2);
    });

    it('refuses a degenerate sector', () => {
        expect(() => addSectorPrismShell(new HalfEdgeMesh(), sector(0), 1)).toThrow();
        expect(() => addSectorPrismShell(new HalfEdgeMesh(), sector(1, Z, new Vector3(), new Vector3()), 1)).toThrow();
        expect(() => addSectorPrismShell(new HalfEdgeMesh(), sector(1), 0)).toThrow();
    });
});
