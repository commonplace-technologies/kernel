/**
 * Kernel issue 1795: a rectangle drawn on a solid's side, partly over an
 * opening through it. Two of its sides cross the opening and meet there,
 * and the part on the side makes the opening shared by two faces, so both
 * parts of the opening fill (ruled 2026-12-24, `DividedOpening.ts`), as
 * they do for any other such rectangle. Once the first of the two sides
 * came out of the face it left the second a slit, and the fill stopped
 * halfway: the slit stayed in the opening's loop until a load or an undo
 * took it out.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, offset, query, saveModel, undo, validate } from '../../kernel/core';

beforeAll(async () => { await loadKernel(); }, 60000);

/** Faces, the corners of every opening, and the wires. */
function look(model: Model) {
    const q = query(model);
    return {
        faces: q.counts().faceCount,
        openings: q.faceIds().flatMap((id) => q.face(id).holes.map((ring) => ring.length)).sort(),
        wires: q.edgeIds().filter((id) => q.edge(id).wire).length,
    };
}

/** An 8 × 1 × 4 box with a 4 × 2 opening through its front (y = 0), and a rectangle drawn over it. */
async function boxWithRectangle(rect: readonly [number, number, number, number]): Promise<Model> {
    const model = new Model();
    const onFront = (x0: number, z0: number, x1: number, z1: number) =>
        draw.rectangle(model, { corners: [[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]] });
    await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [8, 0, 0], [8, 1, 0], [0, 1, 0]] }, height: 4 });
    const opening = await onFront(2, 1, 6, 3);
    await offset(model, { mode: 'push', faceIds: [opening.created.faces.at(-1)!], distance: -1 });
    const drawn = await onFront(...rect);
    expect(drawn.ok).toBe(true);
    return model;
}

describe('a rectangle drawn partly over an opening (kernel issue 1795)', () => {
    it.each([
        ['two sides meeting in the opening', [4, 2, 7, 3]],
        ['three sides in the opening', [5, 1.5, 7, 2.5]],
        ['two sides meeting in the opening, below', [5, 0.5, 7, 2]],
    ] as const)('%s: both parts fill, and an undo and a reload agree', async (_name, rect) => {
        const model = await boxWithRectangle(rect);
        const drawn = look(model);
        expect(drawn).toEqual({ faces: 13, openings: [4, 8], wires: 0 });
        expect(validate(model).ok).toBe(true);

        const loaded = loadModel(JSON.parse(JSON.stringify(saveModel(model))));
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(look(loaded.model)).toEqual(drawn);

        await draw.line(model, { points: [[20, 0, 0], [21, 0, 0]] });
        undo(model);
        expect(look(model)).toEqual(drawn);
    }, 60000);
});
