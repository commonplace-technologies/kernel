/**
 * The package's `meshUnion` / `meshDifference` / `meshIntersection` run as
 * the `unite` / `subtract` / `intersect` verbs do: the exact engine first,
 * the BSP engine where it refuses, and `exactOnly` refuses instead. An
 * option the caller sets wins (`exactFirst: false` is the BSP engine
 * alone). The exact engine is made to refuse here by a stand-in, as in
 * `combineVerb.exactOnly.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { meshVerbContext } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { computeMassProperties, draw, subtract } from './kernelApi';
import { meshDifference, meshIntersection, meshUnion } from './kernelBooleans';
import { loadKernel } from './kernelLoad';

const refuse = { on: false };
vi.mock('./bsp/ExactBoolean', async (importOriginal) => {
    const real = await importOriginal<typeof import('./bsp/ExactBoolean')>();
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
    expect((await draw.cuboid(meshVerbContext(mesh), { base: { shape: 'rectangle', corners }, height: size })).ok).toBe(true);
    return mesh;
}

const volume = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;

afterEach(() => { refuse.on = false; });

describe('meshUnion / meshDifference / meshIntersection run exact-first', () => {
    // Two 2-boxes overlapping by one unit along x: union 12, difference 4, intersection 4.
    const cases = [['meshUnion', meshUnion, 12], ['meshDifference', meshDifference, 4], ['meshIntersection', meshIntersection, 4]] as const;

    it.each(cases)('%s: the exact engine answers by default', async (_name, fn, expected) => {
        await loadKernel();
        const r = fn(await box(0, 2), await box(1, 2));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('exact');
        expect(volume(r.mesh)).toBeCloseTo(expected, 9);
    });

    it.each(cases)('%s: exactOnly refuses with exact-refused; without it the BSP engine answers', async (_name, fn, expected) => {
        await loadKernel();
        const a = await box(0, 2), b = await box(1, 2);
        refuse.on = true;

        const strict = fn(a, b, { exactOnly: true });
        expect(strict.ok).toBe(false);
        if (!strict.ok) {
            expect(strict.reason).toBe('exact-refused');
            expect(strict.engine?.exactRefusal).toBe('imprint:stand-in');
        }

        const loose = fn(a, b);
        expect(loose.ok).toBe(true);
        if (!loose.ok) return;
        expect(loose.engine?.used).toBe('bsp');
        expect(volume(loose.mesh)).toBeCloseTo(expected, 9);
    });

    it.each(cases)('%s: exactFirst: false is the BSP engine alone', async (_name, fn, expected) => {
        await loadKernel();
        const r = fn(await box(0, 2), await box(1, 2), { exactFirst: false });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        // Only an exact-first call reports an engine.
        expect(r.engine).toBeUndefined();
        expect(volume(r.mesh)).toBeCloseTo(expected, 9);
    });

    it('gives the subtract verb\'s solid', async () => {
        await loadKernel();
        const mesh = await box(0, 2), other = await box(1, 2);
        const fn = meshDifference(mesh, other);
        const verb = await subtract(meshVerbContext(mesh), { other });
        expect(fn.ok && verb.ok).toBe(true);
        if (!fn.ok) return;
        expect(verb.value?.engine).toBe(fn.engine?.used);
        const corners = (m: HalfEdgeMesh) => [...m.vertices.values()].map((v) => v.position.toArray().join()).sort();
        expect(corners(fn.mesh)).toEqual(corners(mesh));
        expect(fn.mesh.faces.size).toBe(mesh.faces.size);
    });
});
