import { describe, expect, it } from 'vitest';
import { beginOverCapRun, failsOnlyOverCap, overCapError } from './ImprintOverCap';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('failsOnlyOverCap', () => {
    it('every error one rule 35 reported over the cap (ABC 00068663)', () => {
        const mesh = new HalfEdgeMesh();
        beginOverCapRun(mesh);
        const errs = [overCapError(mesh, 'Vertex v1', 6.07e-7, 3.17e-7), overCapError(mesh, 'Vertex v2', 6.07e-7, 3.17e-7)];
        expect(failsOnlyOverCap(mesh, errs)).toBe(true);
    });
    it('any other error, or none, is not; nor the same text from another mesh or an earlier run', () => {
        const mesh = new HalfEdgeMesh();
        beginOverCapRun(mesh);
        const cap = overCapError(mesh, 'Vertex v1', 6.07e-7, 3.17e-7);
        expect(failsOnlyOverCap(mesh, [cap, 'Face f: outer edge a crosses outer edge b at (0, 0, 0)'])).toBe(false);
        expect(failsOnlyOverCap(mesh, ['HalfEdge h: [rule35] its twin carries a tolerance and it carries none'])).toBe(false);
        expect(failsOnlyOverCap(mesh, [])).toBe(false);
        // A message that only reads like one is not one.
        expect(failsOnlyOverCap(new HalfEdgeMesh(), [cap])).toBe(false);
        beginOverCapRun(mesh);
        expect(failsOnlyOverCap(mesh, [cap])).toBe(false);
    });
});
