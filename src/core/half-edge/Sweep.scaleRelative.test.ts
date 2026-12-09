/**
 * ADR-083 Phase 2, Wave 2 — the sweep's own scale-blind gates.
 *
 * - `rotationMinimizingFrames` treats two stations as coincident when they
 *   are within `1e-6 · L` (`L` the path's extent), not an absolute 1e-6:
 *   before, a 2 mm path with a short step (5e-7 there, 2.5e-4 of the path)
 *   skipped that step's first reflection and rolled its frames differently
 *   from the same path at unit size.
 * - `computeProfileBasis` tests `computePathNormal`'s result for a unit
 *   vector (Note S), not `lengthSq() < 1e-12`: on a 100 m collinear profile
 *   the raw sub-floor Newell vector it returns can be far above 1e-12.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeProfileBasis, rotationMinimizingFrames } from './Sweep';

/** A path along x, a short jog up z, then off diagonally in y-z, scaled by `s`. */
function framesAt(s: number) {
    const o = new Vector3(3, -2, 1).multiplyScalar(s);
    const diag = new Vector3(0, 1, 1).normalize();
    const pts = [
        new Vector3(0, 0, 0),
        new Vector3(1, 0, 0),
        new Vector3(1, 0, 2.5e-4),
        new Vector3(1, 0, 2.5e-4).add(diag),
    ];
    const origins = pts.map((p) => p.clone().multiplyScalar(s).add(o));
    const tangents = [new Vector3(1, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 0, 1), diag];
    return rotationMinimizingFrames(origins, tangents);
}

const unit = framesAt(1);

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('sweep gates at %s scale behave as at unit scale', (_label, s) => {
    it('the rotation-minimizing frames roll as at unit size', () => {
        const frames = framesAt(s);
        frames.forEach((f, i) => expect(f.up.distanceTo(unit[i].up)).toBeLessThan(1e-9));
    });

    it('a collinear profile has no basis', () => {
        const mesh = new HalfEdgeMesh();
        // Nearly collinear: |Newell| is far below the profile's own floor
        // but its square is above 1e-12 at 100 m.
        const vs = [
            new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 1e-9, 0),
        ].map((p) => mesh.addVertex(p.multiplyScalar(s)));
        expect(() => computeProfileBasis(mesh, vs)).toThrow(/degenerate/);
    });
});
