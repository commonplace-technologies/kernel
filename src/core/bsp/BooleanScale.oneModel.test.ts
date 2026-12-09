/**
 * Mixed scale in one model: a 0.1 mm
 * detail 10 m beside a 1 km site in ONE operand, cut in one Boolean. Every
 * band the exact engine read off the operands' joint box (the weld, the
 * imprint's contact band, the classifier's on-band) was coarser than the
 * whole detail: its pieces read as lying on the cutter, and the Boolean
 * was refused (`classify:on-sense-unresolved`). The shells are now cut
 * cluster by cluster, each at its own scale (`BooleanGroups.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { findSolidShells } from '../half-edge/DisjointShells';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';

beforeAll(async () => {
    await loadExactBooleanEngine();
}, 120_000);

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** A 1 km site block, and a 0.1 mm detail standing 10 m beside it. */
function model(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: V(0, 0, 0), max: V(1000, 1000, 50) });
    addCuboidShell(m, { min: V(1010, 0, 0), max: V(1010.0001, 0.0001, 0.0001) });
    return m;
}

/** A 10 m pocket in the site and a 0.03 mm notch in the detail: one cutter. */
function cutter(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: V(400, 400, 40), max: V(410, 410, 60) });
    addCuboidShell(m, { min: V(1010.00003, -0.0001, 0.00004), max: V(1010.00006, 0.0002, 0.0002) });
    return m;
}

describe('one operand holding a 1 km site and a 0.1 mm detail', () => {
    for (const exactFirst of [false, true]) {
        it(`a cut through both keeps both, ${exactFirst ? 'exact engine' : 'BSP engine'}`, () => {
            const r = meshDifference(model(), cutter(), { exactFirst, exactOnly: exactFirst });
            expect(r.ok ? [] : [r.detail]).toEqual([]);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            const shells = findSolidShells(r.mesh).solids;
            expect(shells.length).toBe(2);
            // The detail's notch: its corners are vertices of the result.
            const near = [...r.mesh.vertices.values()].filter((v) => v.position.x > 1000.5);
            expect(near.length).toBe(16);
            // The site's pocket: its floor's and its rim's corners.
            expect(r.mesh.vertices.size - near.length).toBe(16);
        }, 120_000);
    }
});
