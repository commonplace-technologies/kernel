// Regression for docs/limitations/retired/erasing-a-line-that-bounds-a-pane-in-a-tunnel-s-mouth-breaks-the-face-beside-it.md
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { validateMesh } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { disableEdgeConstructionValidation, enableEdgeConstructionValidation } from '../DevEdgeConstructionValidation';
import { replayFuzz3D, type Fuzz3DStep } from './shared.testutil';
import { loadRailSweep } from '../../scene/railSweepLoader';

// The box [0, 3] × [0, 5] × [0, 1] with a tunnel cut down through the
// rectangle [1, 2] × [1, 3] of its top. The diagonal (0, 0) → (3, 5)
// crosses the mouth, and the line (2, 1) → (1, 3) across the mouth
// crosses it there: the triangle they close with the mouth's corner
// (1, 1) is a pane in the mouth, standing on the mouth's rim edges beside
// the top and the tunnel's walls (three faces on an edge, ADR-110). Then
// erasing the diagonal in one gesture kills that pane first (its edge
// across the mouth has no face on the other side), and the top beside it
// was left with half-edges of no face in its loop and a boundary that
// was not simple, until the pane's freed edges were detached before its
// rings were settled. ADR-080 R3 3D corpus, seed 63971718, shrunk.
const STEPS: Fuzz3DStep[] = [
    { op: 'draw', a: [1, 4, 1], b: [1, 3, 1] },
    { op: 'rect', r: [1, 1, 2, 3] },
    { op: 'punch', rect: 1 },
    { op: 'draw', a: [3, 5, 1], b: [2, 4, 1] },
    { op: 'draw', a: [0, 0, 1], b: [3, 5, 1] },
    { op: 'draw', a: [1, 1, 1], b: [1, 2, 1] },
    { op: 'draw', a: [2, 1, 1], b: [1, 3, 1] },
    { op: 'draw', a: [0, 5, 1], b: [1, 1, 1] },
    { op: 'erase', draw: 4 },
];

describe('erasing a line that bounds a pane in a tunnel’s mouth breaks the face beside it', () => {
    beforeAll(async () => {
        await loadKernel(); await loadRailSweep();
    }, 30_000);
    afterEach(() => disableEdgeConstructionValidation());

    it('the drawing is valid', () => {
        const m = replayFuzz3D([0, 0], [3, 5, 1], STEPS.slice(0, -1), () => enableEdgeConstructionValidation());
        disableEdgeConstructionValidation();
        expect(validateMesh(m)).toEqual([]);
    });

    it('erasing the diagonal leaves a valid face', () => {
        const m = replayFuzz3D([0, 0], [3, 5, 1], STEPS, () => enableEdgeConstructionValidation());
        disableEdgeConstructionValidation();
        expect(validateMesh(m)).toEqual([]);
        // The top heals round the mouth: one face with the mouth as its hole.
        const top = [...m.faces.values()].filter((f) => f.innerLoops.length === 1
            && m.getFaceVertices(f, 'outer').every((v) => v.position.z === 1));
        expect(top).toHaveLength(1);
    });
});
