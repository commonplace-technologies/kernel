/**
 * Two operands that share entity ids (one is a copy of the other read back
 * from its own file, then moved) are two solids all the same. A union of
 * two copies of a row of five boxes, the copy moved clear of the row, kept
 * only the copy: the clusters were cut apart and joined again by id, and
 * the copy's entities overwrote the original's, with no refusal.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadKernel } from '../kernelLoad';
import { meshDifference, meshUnion } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

/** A row of `n` unit boxes, one unit apart along x. */
function row(n: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) addCuboidShell(m, { min: new Vector3(2 * i, 0, 0), max: new Vector3(2 * i + 1, 1, 1) });
    return m;
}

/** `mesh` read back from its own JSON (every id the same), moved by `d`. */
function movedCopy(mesh: HalfEdgeMesh, d: [number, number, number]): HalfEdgeMesh {
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    bakeRigidTransform(copy, new Matrix4().makeTranslation(...d));
    return copy;
}

function solids(mesh: HalfEdgeMesh) {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const mp = computeMassProperties(mesh);
    return { shells: mp.shells.length, volume: mp.volume ?? NaN, faces: mesh.faces.size };
}

describe('operands that share entity ids', () => {
    it('a union with a moved copy clear of the original keeps both', () => {
        const a = row(5);
        const b = movedCopy(a, [0, 3, 0]);
        const r = meshUnion(a, b, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        const s = solids(r.mesh);
        expect(s.shells).toBe(10);
        expect(s.faces).toBe(60);
        expect(s.volume).toBeCloseTo(10, 9);
    });

    it('a union with a moved copy that overlaps the original', () => {
        const a = row(3);
        const b = movedCopy(a, [0.5, 0.5, 0]);
        const r = meshUnion(a, b, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        const s = solids(r.mesh);
        expect(s.shells).toBe(3);
        expect(s.volume).toBeCloseTo(3 * (2 - 0.25), 9);
    });

    it('a difference with a moved copy that overlaps the original', () => {
        const a = row(3);
        const b = movedCopy(a, [0.5, 0.5, 0]);
        const r = meshDifference(a, b, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        const s = solids(r.mesh);
        expect(s.shells).toBe(3);
        expect(s.volume).toBeCloseTo(3 * 0.75, 9);
    });

    it('parts that share ids are joined as separate entities', () => {
        const a = row(1);
        const b = movedCopy(a, [3, 0, 0]);
        const m = meshUnionOfParts(a, [b]);
        const s = solids(m);
        expect(s.shells).toBe(2);
        expect(s.faces).toBe(12);
        expect(s.volume).toBeCloseTo(2, 12);
        // The parts are read, never changed.
        expect(a.faces.size).toBe(6);
        expect(b.faces.size).toBe(6);
    });
});
