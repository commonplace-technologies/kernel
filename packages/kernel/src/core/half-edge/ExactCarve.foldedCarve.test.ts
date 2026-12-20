/**
 * A curved wall whose only cutter is its shift's sweep, and whose shift
 * folds back over itself along the push, is refused before the cutter's
 * span is measured (`refusedFoldedCarve`), with the refusal the carve
 * itself would give at any distance (`carveCurvedFaceExactly`). ABC 0007
 * 00076995 spent ten minutes measuring a thread patch's span first.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { LENS } from './FreeformShift.lens.testutil';
import { freeformSweepFolds } from './FreeformShift';
import { carveCurvedFaceExactly, refusedFoldedCarve } from './ExactCarve';
import { offsetFaceNormal } from './OffsetFaceBoundary';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

function lens() {
    const host = new HalfEdgeMesh();
    host.fromJSON(LENS as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    const face = host.faces.get('pc9lugti_gf')!;
    const normal = offsetFaceNormal(host, face).normalize();
    // Across the lens, in its plane: its bulge faces both ways.
    const across = new Vector3(0, 1, 0).cross(normal).normalize();
    return { host, face, normal, across };
}

describe('refusedFoldedCarve', () => {
    it('refuses a freeform wall whose shift folds, as the carve would at any distance', () => {
        const { host, face, across } = lens();
        expect(face.surface.kind).toBe('trimmed-patch');
        for (const dir of [across, across.clone().negate()]) {
            expect(freeformSweepFolds(host, face, dir)).toBe(true);
            const early: string[] = [];
            expect(refusedFoldedCarve(host, face, dir, (code) => early.push(code))).toBe(true);
            expect(early).toEqual(['offset.carve-not-exact']);
            for (const sweep of [-0.01, -1, 0.5]) {
                const late: string[] = [];
                expect(carveCurvedFaceExactly(host, face, dir, sweep, true, () => null, (code) => late.push(code))).toBe(false);
                expect(late).toEqual(early);
            }
        }
    });

    it('leaves a wall whose shift does not fold to the carve', () => {
        const { host, face, normal } = lens();
        for (const dir of [normal, normal.clone().negate()]) {
            expect(freeformSweepFolds(host, face, dir)).toBe(false);
            expect(refusedFoldedCarve(host, face, dir, () => { throw new Error('refused'); })).toBe(false);
        }
    });
});
