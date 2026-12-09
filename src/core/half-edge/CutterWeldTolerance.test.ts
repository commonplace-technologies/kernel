import { describe, it, expect, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { activeWeldTolerance, DEFAULT_CUTTER_TOLERANCE } from './Cutter';
import { toleranceContext } from '../ToleranceContext';

/**
 * ADR-083 Phase 1, decision B: the cutter/coincidence weld is a user-facing
 * model-unit tolerance, so it derives from `toleranceContext.linear` once a
 * model size has set it, and is the legacy `DEFAULT_CUTTER_TOLERANCE` until
 * then.
 */
describe('ADR-083 Phase 1 (B): cutter weld routes through toleranceContext', () => {
    afterEach(() => {
        toleranceContext.resetLinear();
    });

    describe('activeWeldTolerance()', () => {
        it('no model size yet → legacy 1e-4 (decision 2026-10-17)', () => {
            expect(activeWeldTolerance()).toBe(1e-4);
            expect(toleranceContext.linearSet).toBe(false);
            expect(activeWeldTolerance()).toBe(DEFAULT_CUTTER_TOLERANCE);
        });

        it('set from a model size → toleranceContext.linear', () => {
            toleranceContext.update({ linearTolerance: 1e-6 });
            expect(activeWeldTolerance()).toBe(1e-6);
            toleranceContext.resetLinear();
            expect(activeWeldTolerance()).toBe(DEFAULT_CUTTER_TOLERANCE);
        });

        it('tracks a runtime toleranceContext.update() (per-session tuning)', () => {
            toleranceContext.update({ linearTolerance: 5e-3 });
            expect(activeWeldTolerance()).toBe(5e-3);
        });
    });

    describe('findVertexAt honors the active weld tolerance', () => {
        it('a 5e-5-away vertex welds under legacy 1e-4 but is distinct under the 1e-6 user band', () => {
            const mesh = new HalfEdgeMesh();
            const v = mesh.addVertex(new Vector3(0, 0, 0));
            const near = new Vector3(5e-5, 0, 0); // between linear (1e-6) and legacy (1e-4)

            // No model size yet: 1e-4 → welds.
            expect(mesh.findVertexAt(near)).toBe(v);

            // A 1 m model: toleranceContext.linear = 1e-6, 5e-5 > 1e-6 → distinct point.
            toleranceContext.update({ linearTolerance: 1e-6 });
            expect(mesh.findVertexAt(near)).toBeNull();

            // User loosens the session tolerance → welds again (the point of B).
            toleranceContext.update({ linearTolerance: 1e-3 });
            expect(mesh.findVertexAt(near)).toBe(v);
        });
    });
});
