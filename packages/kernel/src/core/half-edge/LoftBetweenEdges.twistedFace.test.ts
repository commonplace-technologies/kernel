/**
 * A skin between two opposite sides of a twisted face (two triangles
 * merged out of one plane) would lie on that face: its rulings are the
 * face's other two sides. It is refused, as a skin across a flat face's
 * outline already is (fuzz hunt, ninth cause of the Skin postcondition
 * bucket (#130)).
 */
import { describe, expect, it } from 'vitest';
import { Model, draw, merge, saveModel, skin, validate } from '../../kernel/core';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('a skin across a twisted face', () => {
    it('between two opposite sides of the face: refused, the face left as it was', async () => {
        const [za, zb] = [-0.375, -0.25];
        const model = new Model();
        const one = await draw.line(model, { points: [[0, 0, 0], [1, 0, 0], [0, 1, za]], closed: true });
        const two = await draw.line(model, { points: [[1, 0, 0], [1, 1, zb], [0, 1, za]], closed: true });
        if (!one.ok || !two.ok) throw new Error('not drawn');
        const mesh = () => {
            const m = new HalfEdgeMesh();
            m.fromJSON(saveModel(model).mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
            return m;
        };
        const merged = await merge(model, { entityIds: [...mesh().faces.keys()] });
        expect(merged.ok).toBe(true);
        const m = mesh();
        const at = (x: number, y: number) => [...m.halfEdges.values()].find((h) => !h.face && h.twin!.vertex.position.x === x && h.twin!.vertex.position.y === y
            && h.vertex.position.x === x && Math.abs(h.vertex.position.y - y) === 1)!;
        const faces = m.faces.size;
        const r = await skin(model, { firstRailEdgeId: at(0, 1).id, secondRailEdgeId: at(1, 0).id });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('cannot-build');
        expect(mesh().faces.size).toBe(faces);
        expect((await validate(model)).problems).toEqual([]);
    });
});
