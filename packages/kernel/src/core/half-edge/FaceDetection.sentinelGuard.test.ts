/**
 * `detectFace`'s outer-boundary rejection must not dot an
 * un-normalized `computePathNormal` sentinel.
 *
 * Found by a degeneracy-sentinel review, where it ranked first.
 *
 * `computePathNormal` returns the RAW Newell vector when a loop's area is
 * below its degeneracy floor, and a unit normal otherwise — an in-band
 * sentinel, indistinguishable by type. The outer-boundary rejection's only
 * pre-check was `neighborVertices.length >= 3`, a VERTEX COUNT, which does
 * not imply area. An earlier change made the floor scale-relative, which moved the
 * trigger but left the check unguarded.
 *
 * These tests pin the sentinel contract at BOTH tails, which is what makes
 * the guard's symmetric form load-bearing rather than stylistic.
 */
import { describe, it, expect } from 'vitest';
import { isUnitLengthNormal } from './FaceDetection';
import { HalfEdgeMesh } from './HalfEdgeMesh';

// NOTE: `isUnitLengthNormal` is imported from production ON PURPOSE. An
// in-test reimplementation of the predicate passes even when the real guard is
// wrong — verified: with the guard flipped to the asymmetric `< 1` form, a
// local copy still went green. Coverage in appearance only.
const isUsableAsCosine = isUnitLengthNormal;

function pathNormalLengthSq(
    pts: readonly (readonly [number, number, number])[],
): number {
    const mesh = new HalfEdgeMesh();
    const verts = pts.map(([x, y, z]) =>
        mesh.addVertex({ x, y, z } as never),
    );
    return mesh.computePathNormal(verts as never).lengthSq();
}

describe('computePathNormal sentinel must not be dotted as a cosine', () => {
    it('a genuine face yields a unit normal — the only case that is a cosine', () => {
        const lenSq = pathNormalLengthSq([
            [0, 0, 0],
            [1, 0, 0],
            [0, 1, 0],
        ]);
        expect(lenSq).toBeCloseTo(1, 12);
        expect(isUsableAsCosine(lenSq)).toBe(true);
    });

    it('LOW tail: a collinear loop yields the zero vector, which would COLLAPSE the dot', () => {
        // Three collinear points pass `length >= 3` but have no area at all.
        const lenSq = pathNormalLengthSq([
            [0, 0, 0],
            [1, 0, 0],
            [2, 0, 0],
        ]);
        expect(lenSq).toBe(0);
        expect(isUsableAsCosine(lenSq)).toBe(false);

        // Why it matters: dotting this drives the product to 0, so the
        // `< -0.1` anti-parallel test silently misses and the outer-boundary
        // rejection does not fire — a spurious face is minted on the back of
        // the loop.
        expect(0 * -1).toBeGreaterThan(-0.1);
    });

    it('HIGH tail: a sub-floor loop at SITE scale yields |N|² > 1, which would AMPLIFY the dot', () => {
        // This tail exists only because an earlier change made the floor scale-relative:
        // at L ≈ 2000 the floor is (CAL·L²)² = 16, so a thin-but-real loop of
        // area 1 (|N| = 2, |N|² = 4) is BELOW it and comes back un-normalized.
        const thin = [
            [0, 0, 0],
            [2000, 0, 0],
            [1000, 0.001, 0],
        ] as const;
        const lenSq = pathNormalLengthSq(thin);
        expect(lenSq).toBeGreaterThan(1);
        expect(isUsableAsCosine(lenSq)).toBe(false);

        // Why a `< 1` guard would NOT be enough: at |N| = 2 the dot is
        // doubled, so `< -0.1` trips at a true cosine of just -0.06 — a face
        // barely 3.4° off coplanar reads as anti-parallel. That is a false
        // REJECTION of a legitimate face, the opposite failure from the low
        // tail. Both tails are sentinels; only a unit vector is a cosine.
        const trueCosine = -0.06;
        expect(trueCosine).toBeGreaterThan(-0.1); // would NOT reject, correctly
        expect(Math.sqrt(lenSq) * trueCosine).toBeLessThan(-0.1); // but scaled, it DOES
    });
});
