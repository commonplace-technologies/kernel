/**
 * A 1 mm pin through the top of a slab 10 km across (2026-12-09): the
 * exact union refused (`classify:on-sense-unresolved`) and the BSP engine
 * made the result. The pieces were classified against each operand with
 * an `on` band of 1e-7 × that operand's own diagonal: 1.4 mm for the
 * slab, so the pin's wall 0.5 mm under the slab's top read as lying on
 * it, and which way it faced could not be read. The band now comes from
 * the smaller operand (ADR-083 D2: a weld or band set by a large operand
 * is a ceiling, never imposed on a smaller one).
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { cuboid } from './cuboidVerb';
import { unite } from './combineVerb';

describe('unite a 1 mm pin with a very large slab', () => {
    it.each([1, 1e4, 1e5])('slab %s across: exact', async (size) => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await cuboid(ctx, { base: { shape: 'rectangle', corners: [[0, 0, 0], [size, 0, 0], [size, size, 0], [0, size, 0]] }, height: 1 })).ok).toBe(true);
        const c = size / 2;
        const pin = new HalfEdgeMesh();
        expect((await cuboid(meshVerbContext(pin), {
            base: { shape: 'sector', center: [c, c, 0.999], rim: [c + 0.0005, c, 0.999], normal: [0, 0, 1], sweep: 2 * Math.PI },
            height: 0.002,
        })).ok).toBe(true);
        const joined = await unite(ctx, { other: pin });
        expect(joined.ok && joined.value).toEqual({ engine: 'exact', faceted: 0 });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);
});
