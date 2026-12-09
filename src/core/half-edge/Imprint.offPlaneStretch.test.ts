/**
 * A stretch that lies on a flat face to within the imprint's band, but off
 * the face's plane by more than the planar loop test's own band (1e-6 of
 * the face), still cuts the face. The loop test says where the stretch is
 * in the face; how far it is off the surface is the imprint's band.
 *
 * NIST CTC 02 (AP242 e2) box subtract: the cutter's side plane crossed a
 * tilted slot face from a tolerant imported Bézier edge (tube 2.9e-6) to a
 * straight edge; the stretch ran 1.4e-7 off the face's plane against a
 * band of 1.3e-7, read as outside, and the host never got the seam its
 * partner on the cutter needed (`imprint:unpartnered`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { imprint } from './Imprint';

describe('imprint: a stretch off a flat face\'s plane within the band', () => {
    // A 0.1 square tilted 5 degrees about y (diagonal 0.14: planar band 1.4e-7).
    const tilt = (5 * Math.PI) / 180;
    const P = (x: number, y: number, h = 0) =>
        new Vector3(0.18 + x * Math.cos(tilt) + h * Math.sin(tilt), 0.57 + y, -0.047 + x * Math.sin(tilt) - h * Math.cos(tilt));

    for (const off of [0, 5e-7, -5e-7]) {
        it(`cuts the face with the stretch ${off} off its plane`, () => {
            const mesh = new HalfEdgeMesh();
            const face = handFace(mesh, [P(0, 0), P(0.1, 0), P(0.1, 0.1), P(0, 0.1)], () => ({ kind: 'planar' }));
            const r = imprint(mesh, [{ curve: { type: 'line' }, start: P(0, 0.06, off), end: P(0.1, 0.06, off) }], [face], { tol: 1.2e-6 });
            expect(r.faces[0].skipped.map((s) => s.reason)).toEqual([]);
            expect(r.edges).toHaveLength(1);
            expect(mesh.faces.size).toBe(2);
        });
    }
});
