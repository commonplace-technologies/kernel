/**
 * How-words go in a verb's options, the third argument (rows h1-h5 of the
 * 12-15 word review). Until 0.2.0 the operands may still hold them; given
 * in both places, the verb refuses before it runs.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { meshVerbContext } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { FRAMES, box } from './half-edge/PlaneResolve.testutil';
import { vertexAt } from './half-edge/BendResolve.testutil';
import { fold, foldUpNet, intersect, planTransform, subtract, sweep, transformEntities, unite } from './kernelApi';
import { translation } from './verbs/transformEntitiesVerb.testutil';
import { TRANSFORM_OPTION_KEYS, type TransformOptions, type TransformPlan } from './verbs/transformEntitiesVerb';

const F = FRAMES[0];
const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const isPlan = (p: ReturnType<typeof planTransform>): p is TransformPlan => !('ok' in p && p.ok === false);

describe('how-words in the options', () => {
    it('lists every transform option word', () => {
        expectTypeOf<(typeof TRANSFORM_OPTION_KEYS)[number]>().toEqualTypeOf<keyof TransformOptions>();
    });

    it('transformEntities reads bend and imprint from its options, as from its operands', async () => {
        const before = box(F);
        const operands = { entityIds: [vertexAt(before, F, 1, 1, 1).id], matrix: translation(0, 0, 0.4) };
        const viaOptions = planTransform(before, operands, { bend: 'fold' });
        const viaOperands = planTransform(before, { ...operands, options: { bend: 'fold' } });
        if (!isPlan(viaOptions) || !isPlan(viaOperands)) throw new Error('refused');
        expect(viaOptions.bend).toBe('fold');
        expect(viaOptions).toMatchObject({ bend: viaOperands.bend, removed: viaOperands.removed, createdCounts: viaOperands.createdCounts });

        const a = box(F), b = box(F);
        const idsOf = (m: HalfEdgeMesh) => ({ entityIds: [vertexAt(m, F, 1, 1, 1).id], matrix: translation(0, 0, 0.4) });
        const r1 = await transformEntities(meshVerbContext(a), idsOf(a), { bend: 'fold', imprint: false });
        const r2 = await transformEntities(meshVerbContext(b), { ...idsOf(b), options: { bend: 'fold' }, imprint: false });
        expect(r1.ok && r2.ok).toBe(true);
        expect(r1.created.faces).toHaveLength(r2.created.faces.length);
        expect(a.faces.size).toBe(b.faces.size);
    });

    it('a word given in both places is refused, the mesh untouched', async () => {
        const m = box(F);
        const before = json(m);
        const ctx = meshVerbContext(m);
        const v = vertexAt(m, F, 1, 1, 1).id;
        const other = box(F);
        const results = [
            await transformEntities(ctx, { entityIds: [v], matrix: translation(0, 0, 0.4), options: { bend: 'flat' } }, { bend: 'fold' }),
            await transformEntities(ctx, { entityIds: [v], matrix: translation(0, 0, 0.4), imprint: true }, { imprint: false }),
            await unite(ctx, { other, exactOnly: true }, { exactOnly: true }),
            await subtract(ctx, { other, exactOnly: false }, { exactOnly: true }),
            await intersect(ctx, { other, exactOnly: true }, { exactOnly: false }),
            await sweep(ctx, { profileFaceId: 'f', pathEdgeIds: ['e'], orientation: 'keep' }, { orientation: 'follow' }),
            await fold(ctx, { faceIds: ['f'], progress: 1, contact: 'pass' }, { contact: 'stop' }),
            await fold(ctx, { faceIds: ['f'], progress: 1, allowedStrain: 0.01 }, { allowedStrain: 0.02 }),
            await foldUpNet(ctx, { faceIds: ['f'], contact: 'pass' }, { contact: 'pass' }),
        ];
        for (const r of results) {
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('invalid-operands');
            expect(r.error?.message).toMatch(/is given twice, in the operands and in the options/);
        }
        const p = planTransform(m, { entityIds: [v], matrix: translation(0, 0, 0.4), options: { bend: 'flat' } }, { bend: 'fold' });
        expect(isPlan(p) ? 'planned' : p.code).toBe('invalid-operands');
        expect(json(m)).toBe(before);
    });

    it('options alone pass the boundary to the verb', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const r = await fold(ctx, { faceIds: ['nope'], progress: 1 }, { contact: 'pass', bend: true });
        expect(r.ok).toBe(false);
        expect(r.error?.message).not.toMatch(/given twice/);
    });
});
