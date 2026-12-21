// Regression for docs/limitations/retired/a-line-joining-two-holes-at-a-corner-leaves-a-pinched-face.md
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { validateMesh } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { disableEdgeConstructionValidation, enableEdgeConstructionValidation } from '../DevEdgeConstructionValidation';
import { replayFuzz3D, type Fuzz3DStep } from './shared.testutil';

// The box [1, 6] × [1, 4] × [0, 2]. Its top keeps two openings: the pane
// [2, 3] × [2, 3] deleted (a line from its corner (3, 2) leaves part of
// it), and the rectangle [4, 5] × [2, 3] whose pane stays. A wire from
// the top's corner (6, 4) to (4, 3) and on to (3, 2.5) joins the
// outline, the rectangle and the opening. The line (3, 3) → (5, 3) then
// closes the triangle (3, 3), (3, 2.5), (4, 3) and runs on along the
// rectangle's side: the cluster draw re-derives the top with the
// rectangle and the opening as one loop through (4, 3) twice, a pinched
// face (ADR-110 ruling 5), and the top's outline is in no face. ADR-080
// R3 3D corpus, seed 63971713, shrunk.
const STEPS: Fuzz3DStep[] = [
    { op: 'draw', a: [6, 4, 2], b: [2, 2, 2] },
    { op: 'draw', a: [3, 1, 2], b: [4, 3, 2] },
    { op: 'draw', a: [6, 1, 2], b: [1, 1, 0] },
    { op: 'rect', r: [4, 2, 5, 3] },
    { op: 'punch', rect: 3 },
    { op: 'erase', draw: 1 },
    { op: 'rect', r: [2, 2, 3, 3] },
    { op: 'draw', a: [2, 2, 2], b: [3, 2, 2] },
    { op: 'delpane', rect: 6 },
    { op: 'draw', a: [3, 3, 2], b: [5, 3, 2] },
];

describe('a line joining two holes at a corner leaves a pinched face', () => {
    beforeAll(async () => {
        await loadKernel();
    }, 30_000);
    afterEach(() => disableEdgeConstructionValidation());

    it('the drawing before the line is valid', () => {
        const m = replayFuzz3D([1, 1], [5, 3, 2], STEPS.slice(0, -1), () => enableEdgeConstructionValidation());
        disableEdgeConstructionValidation();
        expect(validateMesh(m)).toEqual([]);
    });

    it('drawing the line leaves a valid top', () => {
        const m = replayFuzz3D([1, 1], [5, 3, 2], STEPS, () => enableEdgeConstructionValidation());
        disableEdgeConstructionValidation();
        expect(validateMesh(m)).toEqual([]);
    });
});
