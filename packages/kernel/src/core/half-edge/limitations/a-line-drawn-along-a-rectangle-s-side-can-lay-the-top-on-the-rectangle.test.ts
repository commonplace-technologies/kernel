// Regression for docs/limitations/retired/a-line-drawn-along-a-rectangle-s-side-can-lay-the-top-on-the-rectangle.md
import { describe, it, expect } from 'vitest';
import { validateMesh } from '../MeshValidator';
import { replayFuzz3D, type Fuzz3DStep } from './shared.testutil';

// The box [1, 4] × [0, 5] × [0, 1]; the rectangle [2, 3] × [1, 4] on its
// top; a wire from the top's edge at (1, 3) to the rectangle's corner
// (2, 4); then a line along the rectangle's side from (2, 2) to that
// corner. The top is left with the rectangle's loop as its outline, two
// faces on one loop (validator rule 36), its own outline on no loop
// (rule 22). ADR-080 R3 3D corpus, seed 63971402.
const STEPS: Fuzz3DStep[] = [
    { op: 'rect', r: [2, 1, 3, 4] },
    { op: 'draw', a: [1, 3, 1], b: [2, 4, 1] },
    { op: 'draw', a: [2, 2, 1], b: [2, 4, 1] },
];

describe("a line drawn along a rectangle's side can lay the top on the rectangle", () => {
    it('the drawing before the line is valid', () => {
        const m = replayFuzz3D([1, 0], [3, 5, 1], STEPS.slice(0, -1));
        expect(validateMesh(m, undefined, { checkLoopMembership: true })).toEqual([]);
    });

    it('the line leaves the top and the rectangle apart', () => {
        const m = replayFuzz3D([1, 0], [3, 5, 1], STEPS);
        expect(validateMesh(m, undefined, { checkLoopMembership: true })).toEqual([]);
    });
});
