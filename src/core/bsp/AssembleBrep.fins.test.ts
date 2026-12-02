/**
 * ADR-036 — `assembleBrep` takes fins out of its triangle list before
 * it builds the soup. End to end:
 * `DecalPlacementSweep.test.ts` and the limitation regressions.
 */
import { describe, expect, it } from 'vitest';
import { cancelFins } from './AssembleBrep';

describe('cancelFins', () => {
    it('removes two triangles on the same vertices with opposite winding, keeping the rest aligned', () => {
        const tris = [0, 1, 2, /* fin */ 3, 4, 5, /* fin, reversed and rotated */ 4, 3, 5, 6, 7, 8];
        const planes = [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3];
        const faceIds = [10, 11, 12, 13];
        cancelFins(tris, planes, faceIds);
        expect(tris).toEqual([0, 1, 2, 6, 7, 8]);
        expect(planes).toEqual([0, 0, 0, 0, 3, 3, 3, 3]);
        expect(faceIds).toEqual([10, 13]);
    });

    it('leaves two triangles on the same vertices with the SAME winding (not a fin)', () => {
        const tris = [0, 1, 2, 1, 2, 0];
        cancelFins(tris, null, null);
        expect(tris).toEqual([0, 1, 2, 1, 2, 0]);
    });

    it('leaves a soup with no fin untouched', () => {
        const tris = [0, 1, 2, 2, 1, 3];
        cancelFins(tris, null, null);
        expect(tris).toEqual([0, 1, 2, 2, 1, 3]);
    });
});
