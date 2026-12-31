/**
 * Rule 45 (`FacesMeet.ts`) at a grazing angle: a round face's fill chord
 * passing under the corner of two flat walls that lie just inside the
 * round surface. The two triangles cross with a long overlap along the
 * line where they meet, though the chord strays farther off its surface
 * than the walls' corner lies inside it: that is the fill's stray, not a
 * crossing (ABC part 00067941 with a box cut from it).
 */
import { describe, expect, it } from 'vitest';
import { holdsShifted } from './FacesMeet';
import { trianglesCross } from './SurfaceSelfCrossing';

// The triangles rule 45 read crossing in that part: one of the round
// face's fill (r 0.003175 about the y axis, chord from 144° to 117° of
// arc) and one of the cut's wall at x = -0.00206789, whose corner edge
// with the wall at z = 0.00237203 lies 2.8e-5 inside the round surface.
const CHORD = [
    -0.002569813676792776, 0.07907655000000004, 0.0018645864599338988,
    -0.001460701486495425, 0.12400279999998333, 0.002819038163514311,
    -0.0016203411154090768, 0.12400279999998619, 0.0027304065026502117,
];
const WALL = [
    -0.00206789, 0.11116077, -0.00206789,
    -0.00206789, 0.11116077, 0.00237203,
    -0.00206789, 0.04885965, 0.00237203,
];
// The model's linear tolerance there, and that plus the chord's sag (the wall is flat).
const DEPTH = 1.5584629517185006e-7;
const PAD = 8.560118199214653e-5;

describe('rule 45: a chord under the corner of two walls at a grazing angle', () => {
    it('is the fill straying, not a crossing', () => {
        const P = Float64Array.from([...CHORD, ...WALL]);
        // The overlap along the crossing line is longer than the stray allowed...
        expect(trianglesCross(P, 0, 1, PAD)).toBe(true);
        // ...but the chord moved by its stray no longer meets the wall.
        expect(holdsShifted(P, PAD, DEPTH)).toBe(false);
    });

    it('still reads two triangles that pass through each other deeply', () => {
        const P = Float64Array.from([
            0, 0, 0, 1, 0, 0, 0, 1, 0,
            0.2, 0.2, -0.5, 0.2, 0.2, 0.5, 0.8, -0.4, 0,
        ]);
        expect(trianglesCross(P, 0, 1, 0.01)).toBe(true);
        expect(holdsShifted(P, 0.01, 1e-7)).toBe(true);
    });
});
