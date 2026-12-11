/**
 * A straight edge across the rulings of a rail pair whose rails are not
 * parallel is split at each column where the column's ruling meets the
 * line, not where the line's `(u, v)` chord crosses the column
 * (`rulingMeetsLine`; guard `hunt-d51db0e2ea-4`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { rulingMeetsLine } from './TrimmedRailAreaSamples';

/** Rails in the plane x = 1: A from (1, 2, 0) to (1, 1, 3), B from (1, 0, 0) to (1, 0, 3); rulings at constant z. */
const frame = {
    at(u: number, v: number): Vector3 {
        const a = new Vector3(1, 2 - u, 3 * u), b = new Vector3(1, 0, 3 * u);
        return a.clone().lerp(b, v);
    },
};

function edge(p: Vector3, q: Vector3, type: 'line' | 'arc' = 'line') {
    const mesh = new HalfEdgeMesh();
    const he = mesh.createHalfEdgePair(mesh.addVertex(p), mesh.addVertex(q)).h1;
    if (type === 'arc') (he as { curve: unknown }).curve = { type: 'arc' };
    return he;
}

describe('rulingMeetsLine', () => {
    it('puts the crossing on the line', () => {
        // The line y = 1.5 from z = 0 to z = 1.5: at u = 0.25 (z = 0.75) the
        // ruling runs from y = 1.75 (v = 0) to y = 0 (v = 1); y = 1.5 is at v = 1/7.
        const he = edge(new Vector3(1, 1.5, 0), new Vector3(1, 1.5, 1.5));
        const v = rulingMeetsLine(frame, [0.25, 0.5], he);
        expect(v).toBeCloseTo(1 / 7, 12);
        expect(frame.at(0.25, v).y).toBeCloseTo(1.5, 12);
    });

    it("keeps the point's own v for a line along the ruling, or a curve", () => {
        expect(rulingMeetsLine(frame, [0.25, 0.3], edge(new Vector3(1, 1.75, 0.75), new Vector3(1, 0, 0.75)))).toBe(0.3);
        expect(rulingMeetsLine(frame, [0.25, 0.3], edge(new Vector3(1, 1.5, 0), new Vector3(1, 1.5, 1.5), 'arc'))).toBe(0.3);
    });
});
