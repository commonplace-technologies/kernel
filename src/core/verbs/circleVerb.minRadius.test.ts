/**
 * Plan 041 P3 (class 7 D1; decision 2026-10-21, "Follow tolerance"), then
 * decision 2026-12-09 (ADR-083 D2): the least circle radius / ellipse
 * semi-axis follows the circle's own size; the model's weld is a ceiling.
 * It was an absolute 0.001, so a centimeter part drawn in meters could not
 * take a hole under a millimeter in radius, while a site plan accepted one.
 * It is `CIRCLE_MIN_RADIUS_LINEAR` (1000) × the circle's own weld, so in
 * effect only a zero radius is refused; the host's tolerance auto-scale
 * (set here by hand) only caps it. The Circle tool reads the same
 * `circleMinRadius()`.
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

describe('Circle — the least radius follows the circle\'s own size', () => {
    it('is 0.001 with no weld set and no radius to read it from', () => {
        expect(toleranceContext.linearSet).toBe(false);
        expect(circleMinRadius()).toBeCloseTo(0.001, 15);
    });

    it.each([1e-3, 1, 1e3])('a small circle draws and a zero radius is refused at %s× the size', async (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        const zero = await drawCircle(ctx(), { center: [k, k, 0], radius: 0 });
        expect(zero.error?.code).toBe('radius-too-small');
        const small = await drawCircle(ctx(), { center: [k, k, 0], radius: 0.5e-3 * k });
        expect(small.ok).toBe(true);
    });

    it.each([1e-3, 1, 1e3])('an ellipse semi-axis likewise at %s× the size', async (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        const zero = await drawEllipse(ctx(), { center: [k, k, 0], axis: [3e-3 * k, 0, 0], secondRadius: 0 });
        expect(zero.error?.code).toBe('radius-too-small');
        const small = await drawEllipse(ctx(), { center: [k, k, 0], axis: [3e-3 * k, 0, 0], secondRadius: 0.5e-3 * k });
        expect(small.ok).toBe(true);
    });

    it('a 0.5 mm hole radius on a 5 cm part drawn in meters', async () => {
        // the host's tolerance auto-scale: linear = 1e-6 × the context diagonal.
        toleranceContext.update({ linearTolerance: 1e-6 * 0.05 });
        const r = await drawCircle(ctx(), { center: [0.02, 0.02, 0], radius: 0.0005 });
        expect(r.ok).toBe(true);
    });

    it('a 2 mm circle on a 300 m site (the model weld alone would ask for 42 cm)', async () => {
        toleranceContext.update({ linearTolerance: 1e-6 * Math.hypot(300, 300, 30) });
        const r = await drawCircle(ctx(), { center: [150, 150, 0], radius: 0.002 });
        expect(r.ok).toBe(true);
    });
});
