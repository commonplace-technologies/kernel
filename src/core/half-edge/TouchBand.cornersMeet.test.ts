/**
 * ADR-309: two corners are one point by the same band anywhere in space.
 * The sheet imprint's joins read `tol * max(1, |a|)`, a band that grew
 * with the distance from the origin: 1e5 out it joined corners 0.05 apart
 * that it kept apart near the origin.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { cornersMeet } from './TouchBand';

function pair(at: Vector3, gap: number, tol?: number): boolean {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(at.clone());
    const b = mesh.addVertex(at.clone().add(new Vector3(gap, 0, 0)));
    if (tol !== undefined) a.tol = tol;
    return cornersMeet(a, b, 1e-6);
}

describe('corners meet by one band anywhere', () => {
    for (const at of [new Vector3(), new Vector3(1e5, -3e4, 7e3), new Vector3(-2e6, 0, 5)]) {
        it(`at ${at.x}, ${at.y}, ${at.z}`, () => {
            expect(pair(at, 5e-7)).toBe(true);
            expect(pair(at, 0.05)).toBe(false);
            expect(pair(at, 2e-6)).toBe(false);
            // A corner placed only to 1e-5 meets one that far off.
            expect(pair(at, 8e-6, 1e-5)).toBe(true);
        });
    }
});
