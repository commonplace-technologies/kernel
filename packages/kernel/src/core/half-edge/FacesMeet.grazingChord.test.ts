/**
 * Rule 45 (`FacesMeet.ts`) at a grazing angle: a round face's fill chord
 * passing under the corner of two flat walls that lie just inside the
 * round surface. The two triangles cross with a long overlap along the
 * line where they meet, though the chord strays farther off its surface
 * than the walls' corner lies inside it: that is the fill's stray, not a
 * crossing (ABC part 00067941 with a box cut from it).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import type { EdgeCurveJSON } from './EdgeCurve';
import { checkFacesMeet, holdsShifted } from './FacesMeet';
import { loadFacesMeet } from './FacesMeetCore';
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

/**
 * A half disc of radius 2 with a notch from its flat side whose two walls
 * rise to a tip `out` past the round wall at 60°, from points `inset`
 * inside it at 30° and 90°: each wall meets the round wall at about 6°
 * (`inset` 0.1) or 0.6° (0.01).
 */
function notchThroughRound(out: number, inset: number): HalfEdgeMesh {
    const at = (deg: number, r: number) => new Vector3(r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180), 0);
    const corners = [new Vector3(2, 0, 0), new Vector3(-2, 0, 0), new Vector3(-0.1, 0, 0), at(90, 2 - inset), at(60, 2 + out), at(30, 2 - inset), new Vector3(0.1, 0, 0)];
    const round: EdgeCurveJSON = { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 2, startAngle: 0, sweepAngle: Math.PI, refAxis: [1, 0, 0] };
    const m = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(m, corners, [round, ...Array.from({ length: 6 }, () => ({ type: 'line' as const }))], 1);
    return m;
}

describe('rule 45: a chord under the corner of two walls at a grazing angle', () => {
    beforeAll(async () => { await loadFacesMeet(); });

    it('still reports flat walls that pass through a round wall at a shallow angle', () => {
        // The tip 0.003 past the round wall (radius 2), a few times the
        // round fill's sag (about 1e-3; main's rule read no crossing at
        // 0.001 either): reported at either angle.
        for (const inset of [0.1, 0.01]) {
            expect(checkFacesMeet(notchThroughRound(0.003, inset)).length).toBeGreaterThan(0);
            // The same notch with its tip inside the round wall is no crossing.
            expect(checkFacesMeet(notchThroughRound(-0.003, inset))).toEqual([]);
        }
    });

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
