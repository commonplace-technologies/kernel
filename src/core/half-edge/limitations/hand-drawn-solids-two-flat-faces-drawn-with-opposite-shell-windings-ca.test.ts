// Regression for docs/limitations/retired/hand-drawn-solids-two-flat-faces-drawn-with-opposite-shell-windings-ca.md
import { describe, it, expect } from 'vitest';
import { Matrix4 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { drawSolidCensus, ROTATED_OFF_ORIGIN } from './shared.testutil';

// Two FLAT faces closed independently, each through fresh (degree-2)
// vertices, take their windings from their draw directions. A floor and a
// top both drawn counter-clockwise are wound the same way round +Z, which on
// a closed box is opposite ways round the solid: every wall then needed a
// half-edge one of them already owned, so no wall could close. Closed by
// turning the free sheet over when the shortest flat loop through a new
// edge needs it (`SheetReorientation.ts`). Every draw order:
// `HandDrawnSolids.test.ts`; through the Line tool with the W13 gate armed:
// a host test.
describe('regression: two flat faces drawn with opposite shell windings block a hand-drawn box — CLOSED 2026-10-15', () => {
    const BOX: [number, number, number][] = [
        [0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0],
        [0, 0, 1.5], [3, 0, 1.5], [3, 2, 1.5], [0, 2, 1.5],
    ];
    // Floor, then top, both counter-clockwise about +Z; then the posts.
    const FLOOR_TOP_POSTS: [number, number][] = [
        [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7],
    ];

    it('closes all six faces, right side out', () => {
        for (const frame of [new Matrix4(), ROTATED_OFF_ORIGIN]) {
            const { mesh, census } = drawSolidCensus(BOX, FLOOR_TOP_POSTS, frame);
            expect(census).toEqual(['0123', '0145', '0347', '1256', '2367', '4567']);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        }
    });

    it('control: the top drawn clockwise (consistent with the floor) closes the box', () => {
        const consistent = FLOOR_TOP_POSTS.map(([a, b], i) => (i >= 4 && i < 8 ? [b, a] as [number, number] : [a, b] as [number, number]));
        const { mesh, census } = drawSolidCensus(BOX, consistent, ROTATED_OFF_ORIGIN);
        expect(census).toEqual(['0123', '0145', '0347', '1256', '2367', '4567']);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
