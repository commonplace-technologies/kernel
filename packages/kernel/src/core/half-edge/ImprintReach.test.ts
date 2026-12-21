/**
 * The pieces a curve can reach (ABC 00065233): a curved face's surface
 * dips below its rim, so a box of its edges alone misses the curves on
 * the dip, which were then never cut.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { PieceReach } from './ImprintReach';

/** A face whose one loop is the unit square at z = 0 (lines only: all `loopBox` reads). */
function squareFace(kind: string): Face {
    const corners = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0), new Vector3(0, 1, 0)];
    const hs = corners.map((p) => ({ vertex: { position: p }, curve: { type: 'line' } }) as unknown as HalfEdge);
    hs.forEach((h, i) => {
        Object.assign(h, { next: hs[(i + 1) % 4], twin: { vertex: { position: corners[(i + 3) % 4] } } });
    });
    return { surface: { kind }, outerLoop: hs[0], innerLoops: [] } as unknown as Face;
}

/** A small box about (0.5, 0.5, z). */
const at = (z: number) => new Float64Array([0.49, 0.49, z - 0.01, 0.51, 0.51, z + 0.01]);
const cup = { lo: [0, 0, -1], hi: [1, 1, 0] } as never;

describe('PieceReach', () => {
    it('a curved face reaches a curve where its surface dips below its rim', () => {
        const f = squareFace('trimmed-patch');
        expect(new PieceReach(f, cup, 1e-9).mayReach(f, at(-0.9))).toBe(true);
    });

    it('a flat face is held by its loops', () => {
        const f = squareFace('planar');
        expect(new PieceReach(f, cup, 1e-9).mayReach(f, at(-0.9))).toBe(false);
    });

    it('a curved face still passes over a curve beyond its surface', () => {
        const f = squareFace('trimmed-patch');
        const r = new PieceReach(f, cup, 1e-9);
        expect(r.mayReach(f, at(-2))).toBe(false);
        expect(r.mayReach(f, new Float64Array([2, 2, -0.5, 3, 3, -0.4]))).toBe(false);
    });
});
