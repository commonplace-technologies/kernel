import { describe, expect, it } from 'vitest';

import { projectionPlaneFrame, type FrameVec3 } from './ProjectionPlaneFrame';

const flat = (a: FrameVec3) => a.map((x) => x + 0);

describe('projectionPlaneFrame', () => {
    it('a plan camera looking down gives the ground frame', () => {
        const frame = projectionPlaneFrame({ position: [0, 0, 10], lookAt: [0, 0, 0], up: [0, 1, 0] });
        expect(flat(frame.O)).toEqual([0, 0, 0]);
        expect(flat(frame.u)).toEqual([1, 0, 0]);
        expect(flat(frame.v)).toEqual([0, 1, 0]);
        expect(flat(frame.n)).toEqual([0, 0, 1]);
    });

    it('a south elevation looks north with +x to the right and +z up', () => {
        const frame = projectionPlaneFrame({ position: [0, -10, 1], lookAt: [0, 0, 1], up: [0, 0, 1] });
        expect(flat(frame.O)).toEqual([0, 0, 1]);
        expect(flat(frame.u)).toEqual([1, 0, 0]);
        expect(flat(frame.v)).toEqual([0, 0, 1]);
        expect(flat(frame.n)).toEqual([0, -1, 0]);
    });

    it('is a right-handed unit frame (u × v = n) for an oblique camera', () => {
        const { u, v, n } = projectionPlaneFrame({ position: [3, -4, 5], lookAt: [0.5, 0.25, -1], up: [0, 0, 1] });
        const uxv: FrameVec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        for (let i = 0; i < 3; i++) expect(uxv[i]).toBeCloseTo(n[i], 12);
        expect(Math.hypot(...u)).toBeCloseTo(1, 12);
        expect(Math.hypot(...v)).toBeCloseTo(1, 12);
    });

    it('rejects a degenerate camera rather than guessing', () => {
        expect(() => projectionPlaneFrame({ position: [1, 1, 1], lookAt: [1, 1, 1], up: [0, 0, 1] })).toThrow(/degenerate/);
        expect(() => projectionPlaneFrame({ position: [0, 0, 5], lookAt: [0, 0, 0], up: [0, 0, 1] })).toThrow(/degenerate/);
    });
});
