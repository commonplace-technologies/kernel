// `sweep` along a closed path: one ring, welded and mitered at every
// corner, with no end caps. The loop is run from the edge the profile
// stands on.
import { describe, expect, it } from 'vitest';
import { Model, draw, erase, loadKernel, query, sweep, undo, validate } from '../../kernel/experimental';

type P = [number, number, number];

/** A 12 by 8 roof outline at height 3 as four free edges, and a 1 by 1 square profile across its edge y = 0 at x. */
async function cornice(x: number, inside = false) {
    await loadKernel();
    const model = new Model();
    const outline = await draw.line(model, { points: [[0, 0, 3], [12, 0, 3], [12, 8, 3], [0, 8, 3]], closed: true });
    // Drawn closed, the outline fills: erase the fill and keep its edges.
    expect((await erase(model, { entityIds: [outline.created.faces[0]] })).ok).toBe(true);
    const [near, far] = inside ? [0.2, 1.2] : [-0.2, -1.2];
    const square: P[] = [[x, near, 3], [x, far, 3], [x, far, 4], [x, near, 4]];
    const profile = await draw.line(model, { points: square, closed: true });
    return { model, pathEdgeIds: outline.value!.halfEdgeIds, profileFaceId: profile.created.faces[0] };
}

const shells = (model: Model) => query(model).massProperties()!.shells!;

describe('sweep along a closed path', () => {
    it('centered on the path: one closed ring, volume = profile area × path length (Pappus)', async () => {
        const { model, ...operands } = await cornice(0);
        const r = await sweep(model, operands);
        expect(r.ok).toBe(true);
        expect(shells(model)).toHaveLength(1);
        expect(shells(model)[0].closed).toBe(true);
        expect(shells(model)[0].volume).toBeCloseTo(40, 9);
        expect((await validate(model)).problems).toEqual([]);
    });

    it("kept where drawn, standing 0.2 outside the outline: the cornice's centerline runs 0.7 out (volume 45.6)", async () => {
        for (const x of [0, 5]) {
            const { model, ...operands } = await cornice(x);
            const r = await sweep(model, operands, { position: 'keep' });
            expect(r.ok, `profile at x ${x}`).toBe(true);
            expect(shells(model)).toHaveLength(1);
            expect(shells(model)[0].volume).toBeCloseTo(45.6, 9);
            expect((await validate(model)).problems).toEqual([]);
        }
    });

    it('kept where drawn inside the outline: the centerline runs 0.7 in (volume 34.4), and undo restores the loop', async () => {
        const { model, ...operands } = await cornice(5, true);
        const before = query(model).counts();
        expect((await sweep(model, operands, { position: 'keep' })).ok).toBe(true);
        expect(shells(model)[0].volume).toBeCloseTo(34.4, 9);
        expect(undo(model)).toBe(true);
        expect(query(model).counts()).toEqual(before);
    });

    it('still refuses a loop with a branch', async () => {
        const { model, pathEdgeIds, profileFaceId } = await cornice(0);
        const spur = await draw.line(model, { points: [[12, 8, 3], [12, 8, 6]] });
        const r = await sweep(model, { profileFaceId, pathEdgeIds: [...pathEdgeIds, ...spur.value!.halfEdgeIds] });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('path-not-open-chain');
    });
});
