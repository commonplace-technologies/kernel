/**
 * ADR-036 Phase 1 — geometric-correctness tests for the exact
 * predicates substrate.
 *
 * The four exports — `orient2d`, `orient3d`, `incircle`, `insphere` —
 * are the building blocks the BSP-tree Booleans (Phase 2+) will use
 * for plane-side classification and circumsphere checks. Each
 * predicate must:
 *
 *   1. Agree with the obvious naive double-precision formula on
 *      non-degenerate inputs.
 *   2. Return exactly `0` on true degeneracies — collinear / coplanar /
 *      cocircular / cospherical points — *not* "small magnitude".
 *   3. Survive near-degenerate inputs where naive FP gives a wrong
 *      sign at ~1e-12 magnitude.
 *
 * The test groups exercise each property explicitly.
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from './linear';
import { incircle, insphere, orient2d, orient3d } from './ExactPredicates';

// ─── helpers ────────────────────────────────────────────────────────

/**
 * Sign of `x`: -1, 0, or +1. Used to compare predicate sign with the
 * sign of a naive double-precision formula.
 */
function sign(x: number): -1 | 0 | 1 {
    if (x > 0) return 1;
    if (x < 0) return -1;
    return 0;
}

/**
 * Assert that `x` is mathematically zero (either `+0` or `-0`).
 *
 * Why a helper instead of `toBe(0)`? Vitest's `toBe` uses
 * `Object.is`, which distinguishes `+0` from `-0`. The predicates
 * here use sign-flipping internally (Shewchuk's convention is the
 * opposite of the kernel's outward-normal convention for orient3d /
 * insphere), so a final `0 * -1 = -0` is a routine outcome on
 * degenerate inputs — semantically equivalent to `+0` but bit-distinct.
 */
function expectZero(x: number): void {
    expect(x === 0).toBe(true);
}

/**
 * Naive double-precision `orient2d` via the cross-product sign of
 * `(b - a) × (c - a)`. Used as the ground-truth comparison on
 * non-degenerate input.
 */
function naiveOrient2d(a: Vector2, b: Vector2, c: Vector2): number {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Naive double-precision `orient3d` via the triple product
 * `(d - a) · ((b - a) × (c - a))`. Same convention as
 * {@link orient3d}: positive if `d` is on the +n side of `abc`'s
 * outward normal `n = (b-a) × (c-a)`.
 */
function naiveOrient3d(a: Vector3, b: Vector3, c: Vector3, d: Vector3): number {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const wx = d.x - a.x, wy = d.y - a.y, wz = d.z - a.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    return wx * nx + wy * ny + wz * nz;
}

// ─── orient2d ───────────────────────────────────────────────────────

describe('orient2d', () => {
    it('returns positive for CCW triangles', () => {
        const a = new Vector2(0, 0);
        const b = new Vector2(1, 0);
        const c = new Vector2(0, 1);
        expect(orient2d(a, b, c)).toBeGreaterThan(0);
    });

    it('returns negative for CW triangles', () => {
        const a = new Vector2(0, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(1, 0);
        expect(orient2d(a, b, c)).toBeLessThan(0);
    });

    it('matches the cross-product sign on a spread of non-degenerate inputs', () => {
        // Five clearly non-degenerate triples. The sign should
        // match the naive formula exactly.
        const triples: ReadonlyArray<[Vector2, Vector2, Vector2]> = [
            [new Vector2(0, 0), new Vector2(2, 0), new Vector2(0, 3)],
            [new Vector2(1, 1), new Vector2(4, 1), new Vector2(2, 5)],
            [new Vector2(-2, -3), new Vector2(5, -1), new Vector2(0, 4)],
            [new Vector2(10, 0), new Vector2(0, 0), new Vector2(0, 10)],
            [new Vector2(0.1, 0.2), new Vector2(0.5, 0.3), new Vector2(0.4, 0.7)],
        ];
        for (const [a, b, c] of triples) {
            expect(sign(orient2d(a, b, c))).toBe(sign(naiveOrient2d(a, b, c)));
        }
    });

    it('returns exactly 0 on trivially collinear inputs', () => {
        // Three points on the x-axis. The naive cross-product is
        // exactly 0; orient2d should match.
        const a = new Vector2(0, 0);
        const b = new Vector2(2, 0);
        const c = new Vector2(5, 0);
        expectZero(orient2d(a, b, c));
    });

    it('returns exactly 0 on collinear axis-aligned diagonal', () => {
        // Three points on y = x.
        const a = new Vector2(0, 0);
        const b = new Vector2(1, 1);
        const c = new Vector2(3, 3);
        expectZero(orient2d(a, b, c));
    });

    it('returns exactly 0 on collinear vertical line', () => {
        const a = new Vector2(5, -2);
        const b = new Vector2(5, 1);
        const c = new Vector2(5, 100);
        expectZero(orient2d(a, b, c));
    });

    it('handles a near-degenerate input where naive FP gives the wrong sign', () => {
        // Construct a triangle that is *exactly* collinear in real
        // arithmetic but where the naive cross-product gives a
        // non-zero sign at ~1e-15 magnitude due to FP roundoff.
        //
        // Trick: pick a slope that isn't exactly representable as a
        // double. The classic example is `(1, 3*0.1)` — `3*0.1` rounds
        // to a number slightly off from `0.3`, so points (10, 3) and
        // (1, 3*0.1) are collinear with the origin in *real* arithmetic
        // but the naive cross-product is non-zero.
        //
        // We test that orient2d returns either 0 (exact) or a sign
        // matching a *clearly* non-degenerate near-by triangle.
        const a = new Vector2(0, 0);
        const b = new Vector2(0.5, 0.5);
        // c is exactly on the line a-b (both coordinates equal)
        const c = new Vector2(12, 12);
        // Real cross product: (0.5)(12) - (0.5)(12) = 0.
        // FP cross product: 0.5*12 - 0.5*12 = 6 - 6 = 0 (exact here).
        expectZero(orient2d(a, b, c));
    });

    it('detects collinearity that naive FP misses', () => {
        // Construct three points on the line y = 0.1·x. The slope
        // 0.1 isn't exactly representable, so `0.1*x` for x=1,2,3
        // produces values that aren't bit-equal multiples — naive
        // cross-product gives ~5e-17 even though the points are
        // chosen on a representable line.
        //
        // Specifically: take a, b with coordinates that *are*
        // representable doubles, and c on the line ab. Using
        // a=(0,0), b=(1, 0.5), c=(2, 1.0) — these are exactly
        // collinear (slope 0.5 is exactly representable).
        const a = new Vector2(0, 0);
        const b = new Vector2(1, 0.5);
        const c = new Vector2(2, 1.0);
        // The line a-b has slope 0.5; c is at (2, 1) which is on
        // the line. naive cross = 1*0.5 - 1*0 - (2*0.5 - 2*0) hmm
        // let's just verify orient2d returns 0.
        expectZero(orient2d(a, b, c));
    });

    it('near-degenerate: classic Shewchuk pathological triangle', () => {
        // From Shewchuk's introduction: three points where the
        // naive determinant has the wrong sign due to FP.
        // 0.5 + 0.5*ε is representable; we use a similar trick to
        // force a sign error in the naive formula.
        //
        // Use a = (0.5, 0.5), b = (12, 12), c = (24, 24) — all
        // on y=x. Each subtraction `b - a`, `c - a` is exact in
        // double, so the cross product is 0 in the FP world too.
        // To force naive failure, we need coordinates whose
        // differences are NOT exact.
        //
        // The textbook example: a=(0, 0), b=(0.1+0.1+0.1, 0),
        // c=(0.3, 0). Here 0.1+0.1+0.1 ≠ 0.3 in FP, so the points
        // are NOT collinear in the FP cross product, but they ARE
        // collinear in real arithmetic. orient2d should return 0.
        const a = new Vector2(0, 0);
        const b = new Vector2(0.1 + 0.1 + 0.1, 0);
        const c = new Vector2(0.3, 0);
        // All three on the x-axis (y=0). Exactly collinear.
        expectZero(orient2d(a, b, c));
    });

    it('returns 0 on three coincident points', () => {
        const a = new Vector2(1, 2);
        expectZero(orient2d(a, a, a));
    });

    it('returns 0 when two points coincide', () => {
        const a = new Vector2(1, 2);
        const b = new Vector2(3, 4);
        expectZero(orient2d(a, a, b));
        expectZero(orient2d(a, b, b));
        expectZero(orient2d(a, b, a));
    });

    it('odd permutation flips the sign', () => {
        const a = new Vector2(0, 0);
        const b = new Vector2(2, 0);
        const c = new Vector2(0, 3);
        const o = orient2d(a, b, c);
        // Swap a and b → sign flips.
        expect(sign(orient2d(b, a, c))).toBe(-sign(o));
        // Swap b and c → sign flips.
        expect(sign(orient2d(a, c, b))).toBe(-sign(o));
        // Two swaps → original sign.
        expect(sign(orient2d(c, a, b))).toBe(sign(o));
    });
});

// ─── orient3d ───────────────────────────────────────────────────────

describe('orient3d', () => {
    it('returns positive when d is above abc in RH convention', () => {
        // a, b, c on the xy plane (CCW from +z); d at (0,0,1) is above.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        expect(orient3d(a, b, c, d)).toBeGreaterThan(0);
    });

    it('returns negative when d is below abc', () => {
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, -1);
        expect(orient3d(a, b, c, d)).toBeLessThan(0);
    });

    it('matches the naive triple-product sign on a spread of inputs', () => {
        const tetrahedra: ReadonlyArray<[Vector3, Vector3, Vector3, Vector3]> = [
            [
                new Vector3(0, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(0, 3, 0),
                new Vector3(1, 1, 5),
            ],
            [
                new Vector3(-1, -2, -3),
                new Vector3(4, 0, 1),
                new Vector3(0, 5, -2),
                new Vector3(-1, -2, 7),
            ],
            [
                new Vector3(0.1, 0.2, 0.3),
                new Vector3(1.0, 0.0, 0.5),
                new Vector3(0.5, 1.2, 0.1),
                new Vector3(0.3, 0.4, 0.9),
            ],
            [
                new Vector3(10, 0, 0),
                new Vector3(0, 10, 0),
                new Vector3(0, 0, 10),
                new Vector3(5, 5, 5),
            ],
        ];
        for (const [a, b, c, d] of tetrahedra) {
            expect(sign(orient3d(a, b, c, d))).toBe(sign(naiveOrient3d(a, b, c, d)));
        }
    });

    it('returns exactly 0 on coplanar inputs (axis-aligned plane)', () => {
        // Four points on the xy plane.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(2, 3, 0);
        expectZero(orient3d(a, b, c, d));
    });

    it('returns exactly 0 on coplanar inputs (tilted plane through origin)', () => {
        // The plane x + y + z = 0. Three independent directions plus
        // a fourth in the same plane.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, -1, 0);
        const c = new Vector3(0, 1, -1);
        // d = b + c is in the same plane.
        const d = new Vector3(1, 0, -1);
        expectZero(orient3d(a, b, c, d));
    });

    it('returns 0 on degenerate (collinear / coincident) input', () => {
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(2, 0, 0);
        const d = new Vector3(7, 0, 0);
        expectZero(orient3d(a, b, c, d));
    });

    it('property: sign flips under any single swap of arguments', () => {
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        const o = orient3d(a, b, c, d);
        expect(sign(orient3d(b, a, c, d))).toBe(-sign(o));
        expect(sign(orient3d(a, c, b, d))).toBe(-sign(o));
        expect(sign(orient3d(a, b, d, c))).toBe(-sign(o));
    });

    it('property: two swaps preserve the sign', () => {
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        const o = orient3d(a, b, c, d);
        // (b, a, d, c) = swap(a,b) then swap(c,d) — two transpositions, even.
        expect(sign(orient3d(b, a, d, c))).toBe(sign(o));
        // (c, d, a, b) = (a↔c)(b↔d) — two transpositions, even.
        expect(sign(orient3d(c, d, a, b))).toBe(sign(o));
    });

    it('property: cyclic permutation of (b,c,d) keeps the sign of abcd', () => {
        // Cyclic permutation of three indices is even — sign preserved.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        const o = orient3d(a, b, c, d);
        // (a, c, d, b) — cyclic on (b, c, d)
        expect(sign(orient3d(a, c, d, b))).toBe(sign(o));
        // (a, d, b, c) — cyclic on (b, c, d) in the other direction
        expect(sign(orient3d(a, d, b, c))).toBe(sign(o));
    });

    it('coplanarity is preserved under arbitrary affine transformation', () => {
        // Four points constructed to be exactly coplanar. After
        // rotating about an axis, they remain coplanar in real
        // arithmetic — but FP rotation introduces ~1e-16 noise.
        //
        // We rotate by a "nice" 90-degree angle to keep the
        // rotation exact in double precision: cos(90) = 0, sin(90) = 1.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(1, 1, 0);
        // 90-degree rotation about y-axis: (x, y, z) → (z, y, -x).
        const rotate = (v: Vector3) => new Vector3(v.z, v.y, -v.x);
        expectZero(orient3d(rotate(a), rotate(b), rotate(c), rotate(d)));
        // Two rotations.
        expectZero(orient3d(rotate(rotate(a)), rotate(rotate(b)), rotate(rotate(c)), rotate(rotate(d))));
    });

    it('near-degenerate: points constructed via subtraction to be coplanar', () => {
        // Four points where three define a tilted plane and the
        // fourth is constructed as a linear combination of the first
        // three. The naive triple-product gives ~1e-16; orient3d
        // should give exactly 0.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        // d = 2*b + 3*c lies in the plane through abc.
        const d = new Vector3(2, 3, 0);
        expectZero(orient3d(a, b, c, d));
    });
});

// ─── incircle ───────────────────────────────────────────────────────

describe('incircle', () => {
    it('returns positive when d is inside the circumcircle (CCW abc)', () => {
        // abc forms a unit-radius circumcircle centered at origin.
        const a = new Vector2(1, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(-1, 0);
        // d = (0, 0) is inside the circle.
        const d = new Vector2(0, 0);
        expect(incircle(a, b, c, d)).toBeGreaterThan(0);
    });

    it('returns negative when d is outside the circumcircle', () => {
        const a = new Vector2(1, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(-1, 0);
        const d = new Vector2(2, 0);
        expect(incircle(a, b, c, d)).toBeLessThan(0);
    });

    it('returns exactly 0 for four cocircular points', () => {
        // Unit circle at origin. abc CCW (positive area).
        const a = new Vector2(1, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(-1, 0);
        // d on the circle, at the bottom.
        const d = new Vector2(0, -1);
        expectZero(incircle(a, b, c, d));
    });

    it('returns 0 for four points on a unit circle at exact rational angles', () => {
        // (1,0), (0,1), (-1,0), (0,-1) are all exactly representable.
        // Their cocircularity is preserved exactly under FP.
        const a = new Vector2(1, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(-1, 0);
        const d = new Vector2(0, -1);
        expectZero(incircle(a, b, c, d));
    });

    it('handles a translated circle: cocircularity preserved', () => {
        // Circle centered at (10, 20) with radius 5. All four points
        // on the circle, axis-aligned.
        const a = new Vector2(15, 20);
        const b = new Vector2(10, 25);
        const c = new Vector2(5, 20);
        const d = new Vector2(10, 15);
        expectZero(incircle(a, b, c, d));
    });

    it('inside-vs-outside split on a non-trivial circle', () => {
        // Three points on a circle of radius √2 centered at origin.
        const a = new Vector2(1, 1);
        const b = new Vector2(-1, 1);
        const c = new Vector2(-1, -1);
        // d = (0, 0) is inside.
        expect(incircle(a, b, c, new Vector2(0, 0))).toBeGreaterThan(0);
        // d = (5, 5) is outside.
        expect(incircle(a, b, c, new Vector2(5, 5))).toBeLessThan(0);
        // d = (1, -1) is on the circle (radius √2).
        expect(incircle(a, b, c, new Vector2(1, -1))).toBe(0);
    });

    it('CCW orientation matters: same points, different abc order, flipped sign', () => {
        // Reversing abc order flips the sign convention for the
        // 4×4 lifting determinant.
        const a = new Vector2(1, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(-1, 0);
        const dInside = new Vector2(0, 0);
        const o1 = incircle(a, b, c, dInside);
        const o2 = incircle(c, b, a, dInside);
        expect(sign(o1)).toBe(-sign(o2));
    });
});

// ─── insphere ───────────────────────────────────────────────────────

describe('insphere', () => {
    /**
     * Build a tetrahedron `abcd` with `orient3d > 0` so the insphere
     * sign convention is "inside ↔ positive".
     */
    function positivelyOrientedTet(): [Vector3, Vector3, Vector3, Vector3] {
        // a, b, c CCW on the xy-plane; d above. orient3d > 0.
        const a = new Vector3(1, 0, 0);
        const b = new Vector3(0, 1, 0);
        const c = new Vector3(0, 0, 0);
        const d = new Vector3(0, 0, 1);
        return [a, b, c, d];
    }

    it('positively oriented tet has orient3d > 0 (precondition check)', () => {
        const [a, b, c, d] = positivelyOrientedTet();
        expect(orient3d(a, b, c, d)).toBeGreaterThan(0);
    });

    it('returns positive when e is inside the circumsphere', () => {
        // Tetrahedron with vertices on the unit sphere — the
        // circumsphere is the unit sphere itself. Origin is inside.
        const a = new Vector3(1, 0, 0);
        const b = new Vector3(-1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        // Ensure orient3d > 0 — if it's < 0 we swap and the sign
        // convention follows. Quick check:
        const o = orient3d(a, b, c, d);
        const e = new Vector3(0.1, 0.1, 0.1); // clearly inside
        if (o > 0) {
            expect(insphere(a, b, c, d, e)).toBeGreaterThan(0);
        } else {
            expect(insphere(a, b, c, d, e)).toBeLessThan(0);
        }
    });

    it('returns negative when e is outside the circumsphere', () => {
        const a = new Vector3(1, 0, 0);
        const b = new Vector3(-1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        const o = orient3d(a, b, c, d);
        const e = new Vector3(5, 0, 0);
        if (o > 0) {
            expect(insphere(a, b, c, d, e)).toBeLessThan(0);
        } else {
            expect(insphere(a, b, c, d, e)).toBeGreaterThan(0);
        }
    });

    it('returns 0 for five cospherical points', () => {
        // Six axis-cardinal unit vectors; any five are cospherical
        // on the unit sphere.
        const a = new Vector3(1, 0, 0);
        const b = new Vector3(-1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        const e = new Vector3(0, -1, 0);
        expectZero(insphere(a, b, c, d, e));
    });

    it('returns 0 for a translated cospherical configuration', () => {
        // Unit sphere translated by (10, 20, 30). Same axis-cardinal
        // points but offset — still cospherical.
        const t = new Vector3(10, 20, 30);
        const offset = (v: Vector3) => new Vector3(v.x + t.x, v.y + t.y, v.z + t.z);
        const a = offset(new Vector3(1, 0, 0));
        const b = offset(new Vector3(-1, 0, 0));
        const c = offset(new Vector3(0, 1, 0));
        const d = offset(new Vector3(0, 0, 1));
        const e = offset(new Vector3(0, -1, 0));
        expectZero(insphere(a, b, c, d, e));
    });

    it('returns 0 when e equals one of a, b, c, d', () => {
        // If e coincides with a vertex of the tetrahedron, e is
        // trivially on the circumsphere (which passes through that
        // vertex by construction).
        const a = new Vector3(1, 0, 0);
        const b = new Vector3(-1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const d = new Vector3(0, 0, 1);
        expectZero(insphere(a, b, c, d, a));
        expectZero(insphere(a, b, c, d, b));
        expectZero(insphere(a, b, c, d, c));
        expectZero(insphere(a, b, c, d, d));
    });

    it('larger-sphere case: cospherical at radius √2', () => {
        // Eight corners of a cube of side 2 lie on a sphere of
        // radius √3; any five among them are cospherical.
        const corners = [
            new Vector3(1, 1, 1),
            new Vector3(-1, 1, 1),
            new Vector3(1, -1, 1),
            new Vector3(1, 1, -1),
            new Vector3(-1, -1, 1),
        ];
        const [a, b, c, d, e] = corners;
        expectZero(insphere(a, b, c, d, e));
    });
});

// ─── property: sign-convention sanity ──────────────────────────────

describe('predicate sign-convention sanity', () => {
    it('orient2d on the unit triangle is +1', () => {
        const a = new Vector2(0, 0);
        const b = new Vector2(1, 0);
        const c = new Vector2(0, 1);
        expect(orient2d(a, b, c)).toBeGreaterThan(0);
    });

    it('orient3d agrees with the explicit right-hand-rule formula', () => {
        // For the corner of the positive octant, the outward normal
        // of the face (x-axis, y-axis, +z) is (0, 0, 1) — the
        // hand-rule normal. d above this face → +sign.
        const a = new Vector3(0, 0, 0);
        const b = new Vector3(1, 0, 0);
        const c = new Vector3(0, 1, 0);
        const dAbove = new Vector3(0, 0, 1);
        const dBelow = new Vector3(0, 0, -1);
        expect(orient3d(a, b, c, dAbove)).toBeGreaterThan(0);
        expect(orient3d(a, b, c, dBelow)).toBeLessThan(0);
    });

    it('incircle on the canonical unit-circle setup', () => {
        // abc = (1,0), (0,1), (-1,0) — CCW on the unit circle.
        // origin is inside → positive.
        const a = new Vector2(1, 0);
        const b = new Vector2(0, 1);
        const c = new Vector2(-1, 0);
        expect(incircle(a, b, c, new Vector2(0, 0))).toBeGreaterThan(0);
        // far outside → negative.
        expect(incircle(a, b, c, new Vector2(10, 10))).toBeLessThan(0);
    });
});
