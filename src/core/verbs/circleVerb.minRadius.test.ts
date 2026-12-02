/**
 * Plan 041 P3 (class 7 D1; decision 2026-10-21, "Follow tolerance"):
 * the least circle radius / ellipse semi-axis follows the model's weld.
 * It was an absolute 0.001, so a centimeter part drawn in meters could not
 * take a hole under a millimeter in radius, while a site plan accepted one.
 * It is now `CIRCLE_MIN_RADIUS_LINEAR` (1000) × `toleranceContext.linear`,
 * 0.001 while no model size has set the weld; the host's tolerance auto-scale
 * scales it with the model (set here by hand). The Circle tool reads the
 * same `circleMinRadius()`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { toleranceContext } from '../ToleranceContext';
import { circleMinRadius, drawCircle, drawEllipse } from './circleVerb';

function ctx(): MeshHostContext {
    return meshVerbContext(new HalfEdgeMesh());
}

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => {
    _resetMeshPostconditionGate();
    toleranceContext.resetLinear();
});

describe('Circle — the least radius follows the model\'s weld', () => {
    it('is 0.001 with no weld set and no radius to read it from', () => {
        expect(toleranceContext.linearSet).toBe(false);
        expect(circleMinRadius()).toBeCloseTo(0.001, 15);
    });

    it.each([1e-3, 1, 1e3])('the same draw-or-refuse decision at %s× the size', async (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        const under = await drawCircle(ctx(), { center: [k, k, 0], radius: 0.5e-3 * k });
        expect(under.error?.code).toBe('radius-too-small');
        const over = await drawCircle(ctx(), { center: [k, k, 0], radius: 2e-3 * k });
        expect(over.ok).toBe(true);
    });

    it.each([1e-3, 1, 1e3])('an ellipse semi-axis likewise at %s× the size', async (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        const under = await drawEllipse(ctx(), { center: [k, k, 0], axis: [3e-3 * k, 0, 0], secondRadius: 0.5e-3 * k });
        expect(under.error?.code).toBe('radius-too-small');
        const over = await drawEllipse(ctx(), { center: [k, k, 0], axis: [3e-3 * k, 0, 0], secondRadius: 2e-3 * k });
        expect(over.ok).toBe(true);
    });

    it('a 0.5 mm hole radius on a 5 cm part drawn in meters', async () => {
        // the host's tolerance auto-scale: linear = 1e-6 × the context diagonal.
        toleranceContext.update({ linearTolerance: 1e-6 * 0.05 });
        const r = await drawCircle(ctx(), { center: [0.02, 0.02, 0], radius: 0.0005 });
        expect(r.ok).toBe(true);
    });
});
