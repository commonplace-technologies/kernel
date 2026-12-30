/**
 * A push whose new walls run through its own solid (#860): the solid is
 * joined with the slab the face sweeps (`scene/OffsetThroughItself.ts`),
 * so no two faces of a solid pass through each other after it (rule 45).
 * Both cases are fuzz hunt finds that validated without rule 45.
 */
import { describe, expect, it } from 'vitest';
import { runVerbSequence, type VerbStep } from './VerbFuzzer';
import { checkFacesMeet } from '../../../../../packages/kernel/src/core/half-edge/FacesMeet';
import { computeSignedVolume } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';

// Hunt 4293349a53: a column and a box united, a skin between them, then
// the skin's slanted face pushed out over the column's own side.
const OVER_ITS_SIDE = [
    { op: 'box', root: false, at: [0, 2, 0], size: [2, 2, 5], turn: 0, jitter: 0 },
    { op: 'box', root: false, at: [5, 0, 0], size: [2, 2, 2], turn: 0, jitter: 0 },
    { op: 'combine', kind: 'unite', a: 1, b: 0 },
    { op: 'skin', a: 971, b: 124 },
    { op: 'move', solid: 1, turn: 0, by: [-1, 1, 0], scale: false },
    { op: 'push', face: 512, steps: -2, reach: 0 },
    { op: 'push', face: 490, steps: 6, reach: 1 },
] as unknown as VerbStep[];

// Hunt d288001ffe: two revolved rings, a face of one pushed through the
// other's wall. The second face has a hole in it, which the push keeps.
const THROUGH_A_RING = [
    { op: 'revolve', inner: 2, width: 1, height: 3, degrees: 270, circle: true, root: true, at: [0, 5] },
    { op: 'revolve', inner: 3, width: 1, height: 5, degrees: 360, circle: false, root: true, at: [0, 2] },
    { op: 'push', face: 344, steps: 5, reach: 1, near: true },
    { op: 'push', face: 185, steps: 6, reach: 1, near: true },
] as unknown as VerbStep[];

describe('a push whose walls run through its own solid', () => {
    for (const [name, steps] of [['over its own side', OVER_ITS_SIDE], ['through a ring it is joined to', THROUGH_A_RING]] as const) {
        it(`leaves no faces passing through each other (${name})`, async () => {
            const crossings: string[] = [];
            const pushes: number[] = [];
            const run = await runVerbSequence(steps, {
                afterStep: (meshes, i, step) => {
                    if (step.op !== 'push') return;
                    for (const m of meshes.values()) {
                        crossings.push(...checkFacesMeet(m).map((e) => `step ${i}: ${e}`));
                        pushes.push(computeSignedVolume(m));
                    }
                },
            });
            expect(run.failure).toBeNull();
            expect(pushes.length).toBeGreaterThan(0);
            expect(crossings).toEqual([]);
        }, 240_000);
    }
});
