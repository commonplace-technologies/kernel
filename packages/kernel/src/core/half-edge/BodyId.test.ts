// A body's id (plan: the model behind a handle, D3): the smallest id among
// its faces, which lasts as the body does.
import { describe, expect, it } from 'vitest';
import { draw, loadKernel, offset, unite } from '../../kernel/index';
import { kernelQuery } from './KernelQuery';
import { loadMesh, saveMesh } from './MeshDocument';
import { meshVerbContext } from '../kernelApi';
import { HalfEdgeMesh } from './HalfEdgeMesh';

const rect = (x0: number, x1: number) => ({ shape: 'rectangle', corners: [[x0, 0, 0], [x1, 0, 0], [x1, 3, 0], [x0, 3, 0]] } as const);

describe('body ids', () => {
    it('name each body, answer bodyOf, and last through an edit, save and load', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, { base: rect(0, 4), height: 2 });
        await draw.cuboid(ctx, { base: rect(10, 12), height: 1 });
        const q = kernelQuery(mesh);
        const bodies = q.bodies();
        expect(bodies).toHaveLength(2);
        const [a, b] = bodies;
        expect(a.id).not.toBe(b.id);
        for (const body of bodies) {
            expect(body.faceIds).toContain(body.id);
            expect(q.bodyOf(body.id)?.id).toBe(body.id);
        }

        // Push the first box's top: its faces change, its id does not.
        const top = q.pickFace([1, 1, 10], [0, 0, -1])!.faceId;
        expect((await offset(ctx, { mode: 'push', faceIds: [top], distance: 0.5 })).ok).toBe(true);
        expect(q.bodyOf(top)?.id).toBe(a.id);

        const loaded = loadMesh(JSON.parse(JSON.stringify(saveMesh(mesh))));
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(kernelQuery(loaded.mesh).bodies().map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    });

    it('two bodies joined take the older one\'s id', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, { base: rect(0, 4), height: 2 });
        const older = kernelQuery(mesh).bodies()[0].id;
        const other = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(other), { base: rect(3, 6), height: 2 });
        const joined = await unite(ctx, { other });
        expect(joined.ok).toBe(true);
        const after = kernelQuery(mesh).bodies();
        expect(after).toHaveLength(1);
        expect(after[0].id).toBe(older);
    });
});
