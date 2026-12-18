/**
 * A flat face whose corners stand off one plane by more than the
 * containment band (an imported facet, flat only to its file's precision:
 * IFC bsplinepathextrusion-facet) is cut by the exact engine: split into
 * triangles first (`WarpedFaceSplit.ts`), and its cuts read on its own
 * plane (`FaceContainment.preparedContainmentOnSurface`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';
import { splitWarpedFlatFaces } from './WarpedFaceSplit';

beforeAll(async () => {
    await loadKernel();
    await loadExactBooleanEngine();
});

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** A 3 cm block of flat faces whose far top corner stands `lift` above the rest: its top bent. */
function bentBlock(lift: number): HalfEdgeMesh {
    const m = box([0, 0, 0], [0.03, 0.03, 0.03]);
    for (const v of m.vertices.values()) if (v.position.x > 0.02 && v.position.y > 0.02 && v.position.z > 0.02) v.position.z += lift;
    for (const f of m.faces.values()) f.surface = { kind: 'planar' }; // as an imported facet is: flat, not a quad between rails
    return m;
}

describe('a flat face bent past the containment band', () => {
    const cutter = () => box([0.01, 0.01, 0.02], [0.02, 0.05, 0.05]);

    it('is refused by the exact engine as it stands', () => {
        const a = bentBlock(2e-6), b = cutter();
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind).toBe('refused');
    });

    it('split into triangles near the cutter, is cut exactly, to the BSP volume', () => {
        const r = meshDifference(bentBlock(2e-6), cutter(), { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const bsp = meshDifference(bentBlock(2e-6), cutter());
        expect(bsp.ok).toBe(true);
        if (!bsp.ok) return;
        const v = computeMassProperties(r.mesh).volume, ref = computeMassProperties(bsp.mesh).volume;
        expect(Math.abs(v - ref)).toBeLessThan(1e-6 * ref);
    });

    it('splits only the bent faces the cutter may meet', () => {
        const a = bentBlock(2e-6);
        const far = new Box3(new Vector3(-1, -1, -1), new Vector3(-0.5, -0.5, -0.5));
        expect(splitWarpedFlatFaces(a, far)).toBeNull();
        const near = new Box3(new Vector3(0.01, 0.01, 0.02), new Vector3(0.02, 0.05, 0.05));
        const split = splitWarpedFlatFaces(a, near)!;
        expect(split.faces.size).toBe(a.faces.size + 1); // the top, in two triangles (the sides stay flat: the corner moves within them)
        expect(validateMesh(split, '+1', { expectClosed: true })).toEqual([]);
        expect(splitWarpedFlatFaces(bentBlock(0), near)).toBeNull();
    });
});
