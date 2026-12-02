// Regression for docs/limitations/retired/a-window-pushed-through-a-flat-wall-left-a-zero-thickness-floor-at-exa.md
import { describe, it, expect, beforeAll } from 'vitest';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { subRegionOffset } from '../SubRegionExtrude';
import { FRAMES } from '../ConcavePrismFixtures.testutil';
import { TUNNELLED_BOX, buildWindowedBox, counts, tunnelledVolume } from '../InscribedThroughCut.testutil';
import { loadRailSweep } from '../../scene/railSweepLoader';

// ---------------------------------------------------------------------------
// A window pushed through a flat wall: a floor left on the far wall, the pane
// left behind as a second shell — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
// The limitations list: "A window pushed through a flat wall left a
// zero-thickness floor at exactly the wall depth, and its pane as a
// zero-volume second shell in any frame that is not axis-aligned".
describe('regression: a window pushed through a flat wall left a floor on the far wall, or its pane as a second shell — CLOSED 2026-10-01', () => {
    beforeAll(async () => {
        await loadKernel(); await loadRailSweep();
    }, 30000);

    for (const frame of FRAMES) {
        it(`${frame.name}: pushed exactly the wall depth, the window is one clean tunnel`, () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            const result = subRegionOffset(mesh, cap, inner, -frame.scale);
            expect(result.path).toBe('through-cut');
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // Before: F 11, H 1, G 0 (axis-aligned: a pocket whose floor
            // lies on the bottom face); V 20, F 12, C 2 (off-axis: the
            // pane left behind). Both validator-clean.
            expect(counts(mesh)).toBe(TUNNELLED_BOX);
            const exact = tunnelledVolume(frame);
            expect(Math.abs(computeSignedVolume(mesh) - exact) / exact).toBeLessThan(1e-6);
        });
    }
});