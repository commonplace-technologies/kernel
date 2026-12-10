/**
 * A small feature beside a small hole on a large model (2026-12-09, found
 * by the local-tolerance work): a slab 100 m across with a 1 mm hole
 * pushed 1 mm into its top, and a 1 mm cylinder standing through the top
 * 5 mm away, united. The exact engine refused (`imprint:unpartnered`, the
 * cylinder's circle on the slab's top had no partner) and the BSP engine
 * made the result. The containment test chorded the top face's hole at
 * the face's own budget (1e-5 of 141 m, 1.4 mm): the 0.5 mm circle came
 * out as one point, so the hole read as degenerate and every point beside
 * it as indeterminate, and the circle was never imprinted. Each hole is
 * now chorded on its own size too. Not the weld: a weld 100× finer
 * refused the same way.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { cuboid } from './cuboidVerb';
import { drawCircle } from './circleVerb';
import { offsetVerb } from './offsetVerb';
import { unite } from './combineVerb';

describe('unite a small cylinder beside a small hole on a large slab', () => {
    it.each([100, 1000])('slab %s across, 1 mm hole and cylinder 5 mm apart: exact', async (size) => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const slab = await cuboid(ctx, { base: { shape: 'rectangle', corners: [[0, 0, 0], [size, 0, 0], [size, size, 0], [0, size, 0]] }, height: 1 });
        expect(slab.ok).toBe(true);
        const c = size / 2;
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
        const circle = await drawCircle(ctx, { center: [c - 0.002, c, 1], radius: 0.0005, hostFaceId: top.id });
        expect(circle.ok).toBe(true);
        const hole = await offsetVerb(ctx, { mode: 'push', faceIds: [circle.created.faces[0]], edgeIds: [], vertexIds: [], distance: -0.001 });
        expect(hole.ok).toBe(true);

        const pin = new HalfEdgeMesh();
        const made = await cuboid(meshVerbContext(pin), {
            base: { shape: 'sector', center: [c + 0.003, c, 0.999], rim: [c + 0.0035, c, 0.999], normal: [0, 0, 1], sweep: 2 * Math.PI },
            height: 0.002,
        });
        expect(made.ok).toBe(true);
        const joined = await unite(ctx, { other: pin });
        expect(joined.ok).toBe(true);
        expect(joined.ok && joined.value).toEqual({ engine: 'exact', faceted: 0 });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);
});
