/**
 * ADR-110 D7 — a Boolean on a solid with a LOOSE sheet beside it in the
 * same mesh (a face that shares no edge with the solid, as a STEP part's
 * surface model lands: NIST STC 07 AP242-e3's two 'Fill.1' bodies). The
 * engines take closed shells only and refused the whole operand
 * (`numerical-failure`); the Boolean now runs on the closed shells and
 * carries the sheet, cut where the cutter takes its material.
 */
import { Vector3 } from '../math/linear';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import { meshDifference } from './MeshBoolean';

beforeAll(async () => {
    await Promise.all([loadRadialRing(), loadCommitImprint()]);
});

const box = (min: [number, number, number], max: [number, number, number]) => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
};

/** A 10 × 8 × 10 box and, at x ∈ [20, 21], the top face (z = 1) of a unit box: a lone sheet. */
function boxWithLooseSheet(): HalfEdgeMesh {
    const m = box([0, 0, 0], [10, 8, 10]);
    const solid = new Set(m.faces.keys());
    addCuboidShell(m, { min: new Vector3(20, 0, 0), max: new Vector3(21, 1, 1) });
    const extra = [...m.faces.values()].filter((f) => !solid.has(f.id));
    const sheet = extra.find((f) => m.getFaceVertices(f, 'outer').every((v) => v.position.z === 1))!;
    m.deleteEntities(new Set(extra.filter((f) => f !== sheet).map((f) => f.id)));
    return m;
}

describe('a Boolean on a solid with a loose sheet beside it', () => {
    it('subtracts from the solid and keeps the sheet', () => {
        const r = meshDifference(boxWithLooseSheet(), box([4, 3, 4], [6, 5, 12]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const split = findSolidShells(r.mesh);
        expect(split.solids.length).toBe(1);
        expect(computeSignedVolume(solidPartOf(r.mesh, split.solids))).toBeCloseTo(800 - 2 * 2 * 6, 9);
        const open = [...r.mesh.faces.values()].filter((f) => !split.solids[0].has(f.id));
        expect(open.length).toBe(1);
        expect(r.mesh.getFaceVertices(open[0], 'outer').every((v) => v.position.x >= 20 && v.position.z === 1)).toBe(true);
    });

    it('cuts away the part of the sheet inside the cutter', () => {
        // The cutter reaches x = 20.5: the sheet's half x ∈ [20, 20.5] goes with the material it takes.
        const r = meshDifference(boxWithLooseSheet(), box([5, -1, -1], [20.5, 2, 2]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const split = findSolidShells(r.mesh);
        const open = [...r.mesh.faces.values()].filter((f) => !split.solids.some((s) => s.has(f.id)));
        const xs = open.flatMap((f) => r.mesh.getFaceVertices(f, 'outer').map((v) => v.position.x));
        expect(Math.min(...xs)).toBeCloseTo(20.5, 9);
        expect(Math.max(...xs)).toBeCloseTo(21, 9);
    });
});
