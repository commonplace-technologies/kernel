// Regression for docs/limitations/retired/apex-collapse-on-a-face-with-neighbors-left-invalid-face-loops.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { FRAMES, buildPrism } from '../ConcavePrismFixtures.testutil';
import { counts, inFrame } from '../InscribedThroughCut.testutil';

// ─────────────────────────────────────────────────────────────────────────
// Apex collapse on a face with neighbors — CLOSED 2026-10-02
// ─────────────────────────────────────────────────────────────────────────
// `extrudeFace(face, h, undefined, 0)` re-wired the twins of the base
// loop into the original face as a bottom cap. That is right for a free
// sketch face. On the top of a closed box the twins are the walls' own
// loop half-edges, so every wall lost an edge of its loop and the mesh
// came back one face over (V 9, E 16, F 10). A face with a neighbor is
// now replaced by the apex fan. Matrix:
// `ApexCollapseExtrude.closedShell.test.ts`.
describe('regression: apex collapse on the top of a closed box left invalid face loops — CLOSED 2026-10-02', () => {
    const BOX_FOOTPRINT = [[0, 0], [3, 0], [3, 2], [0, 2]] as const;

    for (const frame of FRAMES) {
        it(`${frame.name}: the top collapses to a pyramid roof on one closed shell`, () => {
            const mesh = buildPrism(BOX_FOOTPRINT, frame);
            const at = inFrame(frame, 1.5, 1, 1);
            const top = [...mesh.faces.values()].find((f) => {
                const vs = mesh.getFaceVertices(f, 'outer');
                const c = vs.reduce((a, v) => a.add(v.position), new Vector3()).divideScalar(vs.length);
                return c.distanceTo(at) < 1e-6 * frame.scale;
            });
            if (!top) throw new Error('fixture: no top face');
            mesh.extrudeFace(top, frame.scale, undefined, 0);

            expect(validateMesh(mesh)).toEqual([]);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkRotationClosure: true })).toEqual([]);
            expect(counts(mesh)).toBe('V9 E16 F9 H0 C1 G0');
            // The box (6) plus a pyramid of the same base and height (2).
            expect(Math.abs(computeSignedVolume(mesh) / (8 * frame.scale ** 3) - 1)).toBeLessThan(1e-9);
        });
    }
});