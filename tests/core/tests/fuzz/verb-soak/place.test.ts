/**
 * The verb fuzzer drawn elsewhere (`place.ts`): at millimeter scale and a
 * thousandth of the size, at survey coordinates, and starting from a part
 * read from a STEP file. The defects the first runs there found are
 * pinned as expected failures until they are fixed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../../../packages/kernel/src/core/kernel';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { FuzzDocument, runVerbSequence, type VerbStep } from './VerbFuzzer';
import { placeDocument, type Placement } from './place';

const STEPS: VerbStep[] = [
    { op: 'box', root: false, at: [0, 0, 0], size: [3, 2, 2], turn: 1, jitter: 0 },
    { op: 'cylinder', root: false, at: [2, 1, 0], radius: 2, height: 3, axis: 0, wedge: 0, jitter: 0 },
    { op: 'combine', kind: 'unite', a: 0, b: 1 },
    { op: 'push', face: 3, steps: 1, reach: 1 },
    { op: 'fold', size: [4, 2, 0], crease: 1, degrees: 90 },
    { op: 'sweep', size: 1, path: [[1, 0, 0]], circle: true },
];

async function failureOf(steps: readonly VerbStep[], place: Placement): Promise<string | null> {
    const { failure } = await runVerbSequence(steps, { undoRedo: true, place });
    return failure ? `${failure.signature} (${failure.messages[0]})` : null;
}

describe('the verb fuzzer drawn elsewhere', () => {
    beforeAll(async () => {
        await loadKernel();
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler(() => {});
    });

    it('runs the same steps at millimeter scale and at a thousandth of the size', async () => {
        expect(await failureOf(STEPS, { scale: 1000 })).toBeNull();
        expect(await failureOf(STEPS, { scale: 0.001 })).toBeNull();
    }, 120_000);

    it('runs them at a UTM site in meters', async () => {
        expect(await failureOf(STEPS.slice(0, 5), { scale: 1, origin: [487_312, 4_398_655, 1_609] })).toBeNull();
    }, 120_000);

    it('starts from a part read from a STEP file, on a grid sized to it', async () => {
        const doc = new FuzzDocument();
        expect(await placeDocument(doc, { part: 'occt/box-round-hole.step' })).toBe(true);
        expect(doc.placedMeshes.map((p) => p.mesh.faces.size)).toEqual([7]);
        // The part is 30 × 20 × 10 mm, in meters: the grid's three units span its diagonal.
        expect(doc.scale).toBeCloseTo(Math.hypot(0.03, 0.02, 0.01) / 3, 12);
        expect(doc.origin.map((c) => Math.abs(c) < 1e-12)).toEqual([true, true, true]);
        expect(await failureOf([{ op: 'push', face: 0, steps: 1, reach: 1 }, ...STEPS.slice(0, 3)], { part: 'occt/box-round-hole.step' })).toBeNull();
    }, 120_000);

    // https://github.com/commonplace-technologies/kernel/issues/1764 (fixed): at a northing near ten million,
    // a circle swept along a level path committed a solid with no volume.
    it('sweeps a circle along a level path near a northing of ten million', async () => {
        expect(await failureOf([{ op: 'sweep', size: 1, path: [[1, 0, 0]], circle: true }], { scale: 1, origin: [612_011, 9_874_559, 4_300] })).toBeNull();
    }, 60_000);

    // https://github.com/commonplace-technologies/kernel/issues/1763 (fixed): at a UTM site in millimeters, a line
    // drawn across a sheet threw in the arrangement's local read (self-checks on, as the tests run).
    it('folds a sheet at a UTM site in millimeters', async () => {
        expect(await failureOf([{ op: 'fold', size: [2, 1, 0], crease: 2, degrees: 180 }], { scale: 1000, origin: [487_647_000, 4_398_512_000, 1_609_000] })).toBeNull();
    }, 60_000);
});
