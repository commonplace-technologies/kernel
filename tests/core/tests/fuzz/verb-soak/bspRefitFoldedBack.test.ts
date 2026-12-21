/**
 * The BSP engine's curved re-fit is not accepted where it closes a strip
 * of a flat face a chord's sag wide to no width (`FoldedBackLoop.ts`;
 * fuzz hunt bucket d51db0e2ea): the faceted assembly, valid,
 * is returned instead.
 */
import { describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { foldedBackLoop } from '../../../../../packages/kernel/src/core/half-edge/FoldedBackLoop';
import { meshDifference, type BooleanResult } from '../../../../../packages/kernel/src/core/bsp/MeshBoolean';
import { validateMesh, computeSignedVolume } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { runVerbSequence, type VerbStep } from './VerbFuzzer';

describe('the BSP re-fit is not accepted where it closes a strip to no width', () => {
    // The hunt's case without its Boolean: a box whose top lies in the plane
    // of a cylinder's flat side, the cylinder's wall touching the box's side
    // along the top edge. Its chords cut a strip 2.3e-4 wide off the top
    // there, which the re-fit closed.
    const STEPS: VerbStep[] = [
        { op: 'box', root: false, at: [1, 0, 0], size: [4, 2, 5], turn: 0, jitter: 0 },
        { op: 'cylinder', root: false, at: [2, 1, 5], radius: 6, height: 1, axis: 2, wedge: 3, jitter: 1 },
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 1, height: 1, axis: 0, wedge: 1, jitter: 0 },
        { op: 'push', face: 129, steps: 1, reach: 0 },
    ];

    it('returns the faceted assembly, valid, with the volume the exact cut has', async () => {
        const operands = new Map<string, HalfEdgeMesh>();
        await runVerbSequence(STEPS, {
            afterStep: (meshes, i) => { if (i === STEPS.length - 1) for (const [path, m] of meshes) operands.set(path, m.clone()); },
        });
        const box = operands.get('Box-0')!, cylinder = operands.get('Cylinder-1')!;
        const report = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 0 };
        // The BSP engine alone (no `exactFirst`), with its re-fit.
        const r: BooleanResult = meshDifference(box, cylinder, { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(foldedBackLoop(r.mesh, 1e-9)).toBeNull();
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // 7.5 less half the lower half-disc of radius 1.5 right of x = 0.5.
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(6.2485, 3);
    }, 120_000);
});
