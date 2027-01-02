/**
 * https://github.com/commonplace-technologies/kernel/issues/1836 (the two
 * push cases): near a northing of ten million, pushing in a cylinder
 * wedge's curved wall moved it square to the wrong axis, so the solid
 * came out a different shape (5.007 instead of 5.169) and a later imprint
 * of two of its faces answered differently. The push direction, the
 * Newell normal of the wall's outline (`sweepDirection`), was summed in
 * world coordinates, and its rounding test zeroed a real component there.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../../../packages/kernel/src/core/kernel';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';
import { placeDocument, type Placement } from './place';
import { closedVolume } from './measures';

const STEPS: VerbStep[] = [
    { op: 'cylinder', root: false, at: [0, 1, 4], radius: 5, height: 4, axis: 2, wedge: 3, jitter: 1 },
    { op: 'push', face: 351, steps: -4, reach: 2 },
];

async function volumeAfter(place: Placement): Promise<number> {
    const doc = new FuzzDocument();
    await placeDocument(doc, place);
    for (const s of STEPS) expect((await runStep(doc, s))?.result.ok).toBe(true);
    const meshes = [...new Set(doc.faces().map((f) => f.mesh))];
    return meshes.reduce((t, m) => t + closedVolume(m), 0) / (place.scale ?? 1) ** 3;
}

describe('a curved wall pushed in near a northing of ten million', () => {
    beforeAll(async () => {
        await loadKernel();
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler(() => {});
    });

    it('moves as it does at the origin: the same volume', async () => {
        const here = await volumeAfter({ scale: 1 });
        const far = await volumeAfter({ scale: 1, origin: [612_004, 9_874_221, 4_300] });
        expect(here).toBeCloseTo(5.16856, 4);
        expect(far).toBeCloseTo(here, 6);
    }, 120_000);
});
