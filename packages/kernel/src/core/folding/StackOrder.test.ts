/**
 * `layers` on a fold to a whole state: which of two flaps folded onto one
 * base ends on top. Asked for, either way up is reached, rigid or
 * flexible; `'random'` gives the same layers for the same seed; a face
 * that is not folded, or layers without a whole state, is refused.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { validateMesh } from '../half-edge/MeshValidator';
import { kernelQuery } from '../half-edge/KernelQuery';
import { fold } from '../verbs/foldVerb';
import { activeMesh } from '../verbs/VerbCore';
import { readFoldSheet } from './FoldSheet';
import { drawPattern } from './FoldSheet.testutil';

/**
 * A base 2 long with a flap 1.5 long at each end (the right one
 * narrower), both creases folded shut (180°) as a whole state with `how`;
 * then which flap is on top, read by opening each in turn from the stack
 * (the one on top opens; the one under it meets it).
 */
async function twoFlaps(how: { layers?: 'random' | { over: 'left' | 'right'; under: 'left' | 'right' }[]; seed?: number; allowedStrain?: number; whole?: boolean }) {
    const { mesh } = drawPattern(
        [[-0.5, 0], [1, 0], [3, 0], [3, 0.1], [4.5, 0.1], [4.5, 0.9], [3, 0.9], [3, 1], [1, 1], [-0.5, 1]],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
        [[1, 8], [3, 6]],
    );
    const ctx = meshVerbContext(mesh);
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) throw new Error(read.reason);
    const { sheet } = read;
    const flapId = (side: 'left' | 'right') =>
        sheet.panelIds[sheet.panelVertices.findIndex((loop) => loop.every((v) => (side === 'left' ? sheet.positions[v * 3] <= 1 : sheet.positions[v * 3] >= 3)))];
    const creaseOf = (side: 'left' | 'right') => sheet.creases.find((c) => sheet.panelIds[c.out] === flapId(side) || sheet.panelIds[c.in] === flapId(side))!.edgeId;
    const layers = how.layers === 'random' || how.layers === undefined ? how.layers : how.layers.map(({ over, under }) => ({ over: flapId(over), under: flapId(under) }));
    const strain = how.allowedStrain ? { allowedStrain: how.allowedStrain } : {};
    const r = await fold(ctx, {
        faceIds: q.faceIds(),
        angles: sheet.creases.map((c) => ({ edgeId: c.edgeId, degrees: 180 })),
        whole: how.whole ?? true,
        ...(layers ? { layers } : {}),
        ...(how.seed !== undefined ? { seed: how.seed } : {}),
        ...strain,
    });
    const valid = validateMesh(activeMesh(ctx));
    const opens = async (side: 'left' | 'right') => {
        const before = ctx.commandManager.canUndo();
        const o = await fold(ctx, { faceIds: kernelQuery(activeMesh(ctx))!.faceIds(), angles: [{ edgeId: creaseOf(side), degrees: 90 }], ...strain });
        const reached = o.ok && o.value?.outcome === 'reached';
        if (o.ok && before) ctx.commandManager.undo();
        return reached;
    };
    const left = r.ok ? await opens('left') : false, right = r.ok ? await opens('right') : false;
    return { r, top: left && !right ? 'left' : right && !left ? 'right' : `unclear (left opens ${left}, right ${right})`, valid };
}

describe('fold layers', () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    for (const allowedStrain of [0, 0.03]) {
        for (const over of ['left', 'right'] as const) {
            const under = over === 'left' ? 'right' : 'left';
            it(`puts the ${over} flap over the ${under} (${allowedStrain ? 'flexible' : 'rigid'})`, async () => {
                const { r, top, valid } = await twoFlaps({ layers: [{ over, under }], allowedStrain });
                expect(r.error?.message ?? r.value?.outcome).toBe('reached');
                expect(top).toBe(over);
                expect(valid).toEqual([]);
            }, 60_000);
        }
    }

    it("'random': the same seed, the same layers; and some seed gives each way up", async () => {
        const tops = new Set<string>();
        for (let seed = 0; seed < 6; seed++) {
            const a = await twoFlaps({ layers: 'random', seed });
            const b = await twoFlaps({ layers: 'random', seed });
            expect(a.r.error?.message ?? a.r.value?.outcome).toBe('reached');
            expect(b.top).toBe(a.top);
            tops.add(a.top);
        }
        expect(tops.size).toBe(2);
    }, 120_000);

    it('refuses a face that is not folded, and layers without a whole state', async () => {
        const { mesh } = drawPattern([[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]], [0, 1, 2, 3, 4, 5], [[1, 4]]);
        const ctx = meshVerbContext(mesh);
        const q = kernelQuery(mesh)!;
        const read = readFoldSheet(q, q.faceIds());
        if (!read.ok) throw new Error(read.reason);
        const angles = read.sheet.creases.map((c) => ({ edgeId: c.edgeId, degrees: 90 }));
        const [a] = read.sheet.panelIds;
        const unknown = await fold(ctx, { faceIds: [a], angles, whole: true, layers: [{ over: a, under: read.sheet.panelIds[1] }] });
        expect(unknown.ok).toBe(false);
        const partial = await fold(ctx, { faceIds: q.faceIds(), angles, layers: 'random' });
        expect(partial.error?.code).toBe('nothing-to-fold');
    });
});
