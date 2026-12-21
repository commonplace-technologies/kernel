// The kinds of id are told apart by the type checker, and a plain string
// is taken anywhere (plan: the model behind a handle, D3).
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query, type EdgeId, type FaceId } from '../../kernel/index';

describe('kinds of id', () => {
    it('a face id reads a face; a plain string is taken; an edge id is not a face id', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base: { shape: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] }, height: 1 });
        const q = query(model);
        const faceId: FaceId = q.faceIds()[0];
        const edgeId: EdgeId = q.edgeIds()[0];
        const stored: string = faceId;
        expect(q.face(stored)?.id).toBe(faceId);
        // @ts-expect-error an edge's id is not a face's
        expect(q.face(edgeId)).toBeNull();
        expect(q.bodies()[0].faceIds).toContain(faceId);
    });
});
