// A face's holes are in the body of its outline, though no edge joins
// them (https://github.com/commonplace-technologies/kernel/issues/1037):
// a slab with a square pushed through it is one closed body, not the slab
// and the hole's walls apart.
import { describe, expect, it } from 'vitest';
import { draw, erase, loadKernel, offset } from '../../kernel/index';
import { kernelQuery } from './KernelQuery';
import { meshVerbContext } from '../kernelApi';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBodies } from './BodyIndex';

describe('bodies with holes', () => {
    it('a slab with a square pushed through it is one closed body', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [8, 0, 0], [8, 5, 0], [0, 5, 0]] }, height: 0.3 });
        expect((await draw.rectangle(ctx, { corners: [[3, 2, 0.3], [4.2, 2, 0.3], [4.2, 3.2, 0.3], [3, 3.2, 0.3]] })).ok).toBe(true);
        const q = kernelQuery(mesh);
        const slab = q.bodies()[0].id;
        const square = q.pickFace([3.6, 2.6, 10], [0, 0, -1])!.faceId;
        const pushed = await offset(ctx, { mode: 'push', faceIds: [square], distance: -0.3 });
        expect(pushed.ok).toBe(true);

        const bodies = q.bodies();
        expect(bodies).toHaveLength(1);
        const [body] = bodies;
        expect(body.closed).toBe(true);
        expect([body.vertexIds.length, body.edgeIds.length, body.faceIds.length]).toEqual([16, 24, 10]);
        expect(body.id).toBe(slab);
        for (const id of body.faceIds) expect(q.bodyOf(id)?.id).toBe(slab);
        // The edit kept the slab whole: no piece split from it.
        expect(pushed.became?.bodies.map((b) => b.kind)).not.toContain('split');
        expect(new Set(buildBodies(mesh).vertexCell.values()).size).toBe(1);
    });

    it('a sheet with a hole is one body', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await draw.rectangle(ctx, { corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]] })).ok).toBe(true);
        expect((await draw.rectangle(ctx, { corners: [[2, 1, 0], [4, 1, 0], [4, 3, 0], [2, 3, 0]] })).ok).toBe(true);
        const q = kernelQuery(mesh);
        const inner = q.pickFace([3, 2, 10], [0, 0, -1])!.faceId;
        expect((await erase(ctx, { entityIds: [inner] })).ok).toBe(true);
        const bodies = q.bodies();
        expect(bodies).toHaveLength(1);
        expect([bodies[0].vertexIds.length, bodies[0].faceIds.length, bodies[0].closed]).toEqual([8, 1, false]);
    });
});
