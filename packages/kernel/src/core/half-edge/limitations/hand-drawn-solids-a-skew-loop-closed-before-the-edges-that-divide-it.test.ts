// Regression for docs/limitations/retired/hand-drawn-solids-a-skew-loop-closed-before-the-edges-that-divide-it.md
import { describe, it, expect } from 'vitest';
import { Matrix4 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { drawSolidCensus, ROTATED_OFF_ORIGIN } from './shared.testutil';

// A loop of more than four corners that are not in one plane closes as one
// face as soon as its last edge is drawn, before the edges that divide it
// exist (a box drawn edge by edge: the zig-zag 2-6-5-4-0-3 round corner 7,
// whose three edges come later). The edges drawn across it afterwards do
// not divide it: a face closes on its far side instead, overlapping it, and
// the box ends with three faces. Validator-clean. Seen in about one random
// edge order in twenty (box and house); never in a tetrahedron, and never
// when the solid is drawn a face at a time. Not a winding defect: no sheet
// is involved when the loop closes. Structural close: do not mint a skew
// loop of more than four edges while a wire hangs into it, or divide such a
// face along the wires drawn across it later.
describe('regression: a skew loop closed before the edges that divide it stays one face (found 2026-10-15) — CLOSED 2026-10-24', () => {
    const BOX: [number, number, number][] = [
        [0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0],
        [0, 0, 1.5], [3, 0, 1.5], [3, 2, 1.5], [0, 2, 1.5],
    ];
    const ORDER: [number, number][] = [
        [7, 6], [4, 0], [0, 3], [2, 6], [5, 4], [5, 6], [3, 2], [3, 7], [0, 1], [5, 1], [7, 4], [2, 1],
    ];

    // Retired 2026-10-24: face detection leaves a loop off one
    // plane open, so the box closes as six faces.
    it('closes all six faces, validator-clean, in two frames', () => {
        for (const frame of [new Matrix4(), ROTATED_OFF_ORIGIN]) {
            const { mesh, census } = drawSolidCensus(BOX, ORDER, frame);
            expect(census).toEqual(['0123', '0145', '0347', '1256', '2367', '4567']);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});
