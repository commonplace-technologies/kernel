// Regression for docs/limitations/retired/hand-drawn-octahedron-orders-that-still-fail.md
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { describe, it, expect } from 'vitest';
import { validateMesh } from '../MeshValidator';
import { drawSolid, faceLoopOrder, fullCensus, OCTAHEDRON, FRAMES as HAND_FRAMES } from '../HandDrawnSolids.testutil';

// An octahedron has four faces at every corner. Drawn a face at a time,
// each face touching an earlier one along an edge, it closes in every
// frame (`HandDrawnSolids.test.ts`). The three other orders found on
// 2026-10-15 close: (3), the equator first, since 2026-11-29 through the
// Line tool's draw (`ArrangementFaceSync.drawnAlone.test.ts`: the lower
// triangles close on the square's edges and the enclosed square goes);
// the kernel's own line draw used here leaves the square and the upper
// half, as pinned below. (1), the eight spokes first, closes
// since 2026-11-25 (the open-fan chain in `OpenFanChain.ts`); (2), two
// triangles meeting only at an apex first, since 2026-11-28: the second
// is turned over against the first across the apex they share
// (`reverseFreeSheet`, reversing its run of that corner's ring in place).
// Drawn as the line tool draws: the equator closes as a provisional lid on
// the way, and goes when the lower half closes round it.
describe('regression: three draw orders of an octahedron failed (found 2026-10-15)', () => {
    const spokesFirst: [number, number][] = [
        [4, 0], [4, 1], [4, 2], [4, 3], [5, 0], [5, 1], [5, 2], [5, 3], [0, 1], [1, 2], [2, 3], [3, 0],
    ];
    const bowtieFirst = faceLoopOrder(OCTAHEDRON.faces, [0, 2, 1, 3, 4, 5, 6, 7], [true, true, true, true, true, true, true, true]);
    const equatorFirst: [number, number][] = [
        [0, 1], [1, 2], [2, 3], [3, 0], [4, 0], [4, 1], [4, 2], [4, 3], [5, 0], [5, 1], [5, 2], [5, 3],
    ];

    it('closes all eight faces, spokes first, in every frame (fixed 2026-11-25)', () => {
        for (const frame of HAND_FRAMES) {
            const { mesh, census } = drawSolid(OCTAHEDRON, spokesFirst, frame);
            expect(census, frame.name).toEqual(fullCensus(OCTAHEDRON));
            expect(validateMesh(mesh), frame.name).toEqual([]);
        }
    });

    it('closes all eight faces, two triangles meeting at an apex first, in every frame (fixed 2026-11-28)', () => {
        for (const frame of HAND_FRAMES) {
            const { mesh, census } = drawSolid(OCTAHEDRON, bowtieFirst, frame, sketchDrawSegment);
            expect(census, frame.name).toEqual(fullCensus(OCTAHEDRON));
            expect(validateMesh(mesh), frame.name).toEqual([]);
        }
    });

    it('the equator first, by the kernel line draw (no sheet closing): the square and the upper half, validator-clean', () => {
        for (const frame of HAND_FRAMES.slice(0, 2)) {
            const { mesh, census } = drawSolid(OCTAHEDRON, equatorFirst, frame);
            expect(census).toContain('0,1,2,3');
            expect(census).toHaveLength(5);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});
