/**
 * Rule 34 reads a face bounded by one or two straight edges: two lines
 * between the same two corners lie on each other, so the face has no
 * area. No verb draws one; a saved file can hold one, and so can a file read
 * back from STEP whose only face is one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../kernel';
import { loadKernel } from '../kernelLoad';
import { loadModel } from '../modelApi';
import { validate } from '../kernelApi';

beforeAll(async () => { await loadKernel(); });

/** One face whose loop is two edges between (1, 0, 0) and (1, 0, 2); `curve` on each half-edge. */
function twoEdgeFace(curve: (inLoop: boolean, up: boolean) => unknown): unknown {
    return {
        vertices: [
            { id: 'v0', position: [1, 0, 0], halfEdge: 'h0' },
            { id: 'v1', position: [1, 0, 2], halfEdge: 'h1' },
        ],
        halfEdges: [
            // The face's loop: up along one edge, down along the other.
            { id: 'h0', vertex: 'v1', twin: 't0', next: 'h1', prev: 'h1', face: 'f', curve: curve(true, true) },
            { id: 'h1', vertex: 'v0', twin: 't1', next: 'h0', prev: 'h0', face: 'f', curve: curve(true, false) },
            // Their twins: the sheet's open side.
            { id: 't0', vertex: 'v0', twin: 'h0', next: 't1', prev: 't1', face: null, curve: curve(false, false) },
            { id: 't1', vertex: 'v1', twin: 'h1', next: 't0', prev: 't0', face: null, curve: curve(false, true) },
        ],
        faces: [{ id: 'f', outerLoop: 'h0', innerLoops: [], surface: { kind: 'planar' } }],
    };
}

describe('rule 34: a face of two straight edges', () => {
    it('is reported as a zero-area face', () => {
        const loaded = loadModel(twoEdgeFace(() => ({ type: 'line' })));
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        const result = validate(loaded.model);
        expect(result.ok).toBe(false);
        expect(result.problems.map((p) => p.message).join('\n')).toMatch(/zero-area face/);
    });

    it('and a face of one straight edge, a loop from a corner to itself, is too', () => {
        const loaded = loadModel({
            vertices: [{ id: 'v0', position: [1, 0, 0], halfEdge: 'h0' }],
            halfEdges: [
                { id: 'h0', vertex: 'v0', twin: 't0', next: 'h0', prev: 'h0', face: 'f', curve: { type: 'line' } },
                { id: 't0', vertex: 'v0', twin: 'h0', next: 't0', prev: 't0', face: null, curve: { type: 'line' } },
            ],
            faces: [{ id: 'f', outerLoop: 'h0', innerLoops: [], surface: { kind: 'planar' } }],
        });
        // The load checks that the records join up; the geometry is validate's to judge.
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        const result = validate(loaded.model);
        expect(result.ok).toBe(false);
        expect(result.problems.map((p) => p.message).join('\n')).toMatch(/zero-area face/);
    });
});
