/**
 * `exactOnly` on the Boolean verbs: where the exact engine refuses, the
 * verb refuses with `exact-refused` instead of running the BSP fallback;
 * without it the fallback answers, as before. The exact engine is made to
 * refuse here by a stand-in, so the test does not depend on which inputs
 * it happens to refuse today.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeshHistory, meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { intersect, subtract, unite } from './combineVerb';
import { cuboid } from './cuboidVerb';
import { refusalCodes } from '../kernelCanRun';
import { say, sentences } from '../messages/say';

const refuse = { on: false };
vi.mock('../bsp/ExactBoolean', async (importOriginal) => {
    const real = await importOriginal<typeof import('../bsp/ExactBoolean')>();
    return {
        ...real,
        exactBoolean: (...args: Parameters<typeof real.exactBoolean>) => refuse.on
            ? { kind: 'refused', stage: 'imprint', reason: 'stand-in', message: 'A stand-in refusal.', timings: {} }
            : real.exactBoolean(...args),
    };
});

type P = [number, number, number];
async function box(x: number, size: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const corners: [P, P, P, P] = [[x, 0, 0], [x + size, 0, 0], [x + size, size, 0], [x, size, 0]];
    expect((await cuboid(meshVerbContext(mesh), { base: { shape: 'rectangle', corners }, height: size })).ok).toBe(true);
    return mesh;
}

afterEach(() => { refuse.on = false; });

describe('exactOnly on unite / subtract / intersect', () => {
    it.each([['unite', unite], ['subtract', subtract], ['intersect', intersect]] as const)(
        '%s: refuses with exact-refused, the mesh unchanged; without it the BSP engine answers',
        async (_name, verb) => {
            await loadKernel();
            const mesh = await box(0, 2), other = await box(1, 2);
            const before = JSON.stringify(mesh.toJSON());
            refuse.on = true;

            const strict = await verb(meshVerbContext(mesh, new MeshHistory()), { other, exactOnly: true });
            expect(strict.ok).toBe(false);
            expect(strict.error?.code).toBe('exact-refused');
            expect(strict.error?.message).toBe(sentences(say('boolean.exact-refused')));
            expect(JSON.stringify(mesh.toJSON())).toBe(before);

            const loose = await verb(meshVerbContext(mesh, new MeshHistory()), { other });
            expect(loose.ok).toBe(true);
            expect(loose.value?.engine).toBe('bsp');
        },
    );

    it('changes nothing where the exact engine answers', async () => {
        await loadKernel();
        const a = await box(0, 2), b = await box(0, 2);
        const other = await box(1, 2);
        const strict = await subtract(meshVerbContext(a, new MeshHistory()), { other, exactOnly: true });
        const loose = await subtract(meshVerbContext(b, new MeshHistory()), { other });
        expect(strict.ok && loose.ok).toBe(true);
        expect(strict.value?.engine).toBe('exact');
        // The same solid (ids differ: each box was drawn on its own).
        const shape = (m: HalfEdgeMesh) => ({ faces: m.faces.size, corners: [...m.vertices.values()].map((v) => v.position.toArray().join()).sort() });
        expect(shape(a)).toEqual(shape(b));
    });

    it('lists exact-refused among the Boolean verbs\' codes', () => {
        for (const verb of ['unite', 'subtract', 'intersect'] as const) expect(refusalCodes(verb)).toContain('exact-refused');
    });
});
