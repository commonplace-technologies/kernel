/**
 * A cut on a long face that ends a little short of that face's corner
 * edge, farther from it than the tolerance (verb soak, 2026-12-18: two
 * boxes turned 45° and 30° meeting near a corner, the cut 2.2e-4 short of
 * the corner on a 2.5 long face). The line × line crossing's slack is a
 * parameter, 1e-4 of the segment, so the imprint read the cut as meeting
 * the corner edge and ran it on to the corner. The piece outside the
 * other box stayed joined to the piece inside, and the exact engine
 * refused (`classify:seams-do-not-divide`). A crossing now lies on both
 * segments within the tolerance as a length (`crossingWithinEnds`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { segmentCrossing, crossingWithinEnds } from '../math/CurveIntersection';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine, meshIntersection } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
    await loadExactBooleanEngine();
});

/** A box `w × d × h` with a corner at `at`, turned `degrees` about z. */
function turnedBox(at: [number, number, number], w: number, d: number, h: number, degrees: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(w, d, h) });
    const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    for (const v of m.vertices.values()) {
        const { x, y, z } = v.position;
        v.position.set(at[0] + c * x - s * y, at[1] + s * x + c * y, at[2] + z);
    }
    return m;
}

const boxA = () => turnedBox([3, 1.5, 1], 2, 3, 3, 45);
const boxB = () => turnedBox([3.001, 1.5007, 2.5003], 2, 2.5, 2, 30);

describe('a cut ending near a corner edge, farther than the tolerance', () => {
    it('is not read as crossing that edge', () => {
        const cut = { curve: { type: 'line' as const }, start: new Vector3(3.00089, 1.50089, 4), end: new Vector3(1.751, 3.66576, 4) };
        const edge = { curve: { type: 'line' as const }, start: new Vector3(3.001, 1.5007, 2.5003), end: new Vector3(3.001, 1.5007, 4.5003) };
        const c = segmentCrossing(cut, edge, 5e-6);
        expect(c).not.toBeNull(); // the legacy parameter slack reaches it
        expect(crossingWithinEnds(cut, edge, c!, 5e-6)).toBe(false);
    });

    it('the two boxes intersect exactly, to the BSP engine\'s volume', () => {
        const a = boxA(), b = boxB();
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'intersection'));
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const bsp = meshIntersection(boxA(), boxB());
        expect(bsp.ok).toBe(true);
        if (!bsp.ok) return;
        const v = computeMassProperties(r.mesh).volume, ref = computeMassProperties(bsp.mesh).volume;
        expect(Math.abs(v - ref)).toBeLessThan(1e-9 * ref);
    });
});
