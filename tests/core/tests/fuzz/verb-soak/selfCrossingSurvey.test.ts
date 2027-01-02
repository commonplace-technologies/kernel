/**
 * https://github.com/commonplace-technologies/kernel/issues/1835: at a UTM
 * site in millimeters (about 4.4e9 from the origin), a circle swept along
 * two lines and a loft between two rectangles warned that the solid
 * crosses itself; neither does, and neither warns at the origin. The
 * shared edges of their faces (meeting at under half a degree, or a
 * twisted face beside one read as its plane) were traced only to the
 * coordinates' rounding (`TraceSlack.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../../../packages/kernel/src/core/kernel';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';
import { placeDocument, type Placement } from './place';

const CASES: VerbStep[] = [
    { op: 'sweep', size: 2, path: [[3, 2, -3], [3, 0, 2]], circle: true },
    { op: 'sweep', size: 3, path: [[2, 1, 0], [0, 0, 2]], circle: true },
    { op: 'loft', size: [6, 5, 3], top: [1, -2, 4], turn: 3, circle: false },
];
const PLACES: Placement[] = [{ scale: 1000 }, { scale: 1000, origin: [487_312_000, 4_398_655_000, 1_609_000] }];

describe('a sweep or loft at a UTM site in millimeters', () => {
    beforeAll(async () => {
        await loadKernel();
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler(() => {});
    });

    it.each(CASES)('$op: built, with no self-crossing notice, at the origin and far from it', async (step) => {
        for (const place of PLACES) {
            const doc = new FuzzDocument();
            await placeDocument(doc, place);
            const r = (await runStep(doc, step))?.result;
            expect(r?.ok).toBe(true);
            expect((r?.notices ?? []).filter((n) => n.code.startsWith('selfCrossing'))).toEqual([]);
        }
    }, 120_000);
});
