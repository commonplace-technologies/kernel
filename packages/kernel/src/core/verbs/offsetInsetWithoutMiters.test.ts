// `offset` `inset` with `miters: false`: the frame is one ring round the
// inner face, so a wall raised on it raises the whole border.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, offset, query, validate } from '../../kernel/experimental';

type P = [number, number, number];
const corners: P[] = [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]];

async function plan(solid: boolean) {
    await loadKernel();
    const model = new Model();
    const q = query(model);
    if (solid) await draw.cuboid(model, { base: { kind: 'rectangle', corners }, height: 2 });
    else await draw.rectangle(model, { corners });
    const z = solid ? 2 : 0;
    const face = q.faceIds().find((f) => q.face(f)!.outline.every((v) => q.position(v)[2] === z))!;
    return { model, q, face };
}

describe("inset, miters: false", () => {
    it('gives two faces on a plan: the ring and the middle', async () => {
        const { model, q, face } = await plan(false);
        const r = await offset(model, { mode: 'inset', faceIds: [face], distance: 0.3 }, { miters: false });
        expect(r.ok).toBe(true);
        expect(q.faceIds()).toHaveLength(2);
        const ring = q.faceIds().map((f) => q.face(f)!).find((f) => f.holes.length === 1)!;
        expect(ring.area).toBeCloseTo(24 - 5.4 * 3.4, 9);
        expect(ring.outline).toHaveLength(4);
        expect(r.value).toBeDefined();
        expect((await validate(model)).problems).toEqual([]);
        // A wall raised on the ring raises the whole border.
        const wall = await offset(model, { mode: 'wall', faceIds: [ring.id], distance: 3 });
        expect(wall.ok).toBe(true);
        const shell = q.massProperties()!.shells!.find((s) => s.closed)!;
        expect(shell.volume!).toBeCloseTo(3 * (24 - 5.4 * 3.4), 9);
        expect((await validate(model)).problems).toEqual([]);
    });

    it('on the top of a box, the ring and the middle replace the top', async () => {
        const { model, q, face } = await plan(true);
        const r = await offset(model, { mode: 'inset', faceIds: [face], distance: 0.3 }, { miters: false });
        expect(r.ok).toBe(true);
        expect(q.faceIds()).toHaveLength(7);
        const shell = q.massProperties()!.shells![0];
        expect(shell.closed).toBe(true);
        expect(shell.volume!).toBeCloseTo(48, 9);
        expect((await validate(model)).problems).toEqual([]);
    });

    it('left out, or true, the frame is mitered as before', async () => {
        for (const miters of [undefined, true]) {
            const { model, q, face } = await plan(false);
            const r = await offset(model, { mode: 'inset', faceIds: [face], distance: 0.3 }, miters === undefined ? undefined : { miters });
            expect(r.ok).toBe(true);
            expect(q.faceIds()).toHaveLength(5);
        }
    });

    it('is refused for any other mode', async () => {
        const { model, face } = await plan(true);
        const r = await offset(model, { mode: 'push', faceIds: [face], distance: 1 }, { miters: false });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('invalid-operands');
    });
});
