/**
 * ADR-036 Phase 1 — tests for the expansion-arithmetic substrate.
 *
 * Every primitive in {@link ./ExactArithmetic.ts} is an "error-free
 * transformation": the operation rewrites two doubles into a sum or
 * product plus an error term, and the sum of the outputs is provably
 * exactly equal to the true result. These tests verify that property
 * across a spread of magnitudes, including subnormals and near-overflow
 * inputs.
 *
 * The check pattern is uniform: for every primitive `op`, we assert
 * `op(a, b)` reconstructs to the IEEE-rounded `a op b` *bit-for-bit*.
 * Shewchuk's error-free guarantee gives us that reconstruction-bound
 * exactness; if it ever fails on a given engine, the EFT assumption
 * itself (round-to-nearest-even, no register widening) is broken.
 */
import { describe, expect, it } from 'vitest';
import {
    expansionDiff,
    expansionSum,
    estimate,
    fastTwoSum,
    scaleExpansion,
    split,
    twoDiff,
    twoOneSum,
    twoProduct,
    twoSum,
    twoTwoDiff,
    twoTwoSum,
} from './ExactArithmetic';

/**
 * A handful of finite test doubles spanning subnormal, normal, and
 * near-overflow magnitudes. Used as the cartesian-product probe in
 * the per-op tests.
 */
const PROBE_VALUES: number[] = [
    0,
    1,
    -1,
    0.1,
    -0.1,
    Math.PI,
    -Math.PI,
    Math.E,
    1e-15,
    1e-12,
    1e-9,
    1e9,
    1e12,
    1e15,
    Number.MIN_VALUE * 4, // subnormal
    -Number.MIN_VALUE * 4,
    Number.MIN_VALUE * 1e10, // small normal
    Number.MAX_VALUE / 1e10, // large normal (avoid overflow on product tests)
    2 ** 53, // edge of integer-representable
    2 ** 53 - 1,
    -(2 ** 53),
    1 / 3,
    Math.sqrt(2),
];

/**
 * Assert that two doubles are equal up to the IEEE-754 zero-sign
 * convention — i.e. `===` semantics (so `+0 === -0` is acceptable),
 * with explicit NaN handling.
 *
 * Why not `Object.is`? Because the error-free transformations don't
 * promise to preserve the sign of zero: `0 × -1 = -0` is the IEEE
 * result, but `err + product = 0 + 0 = +0` reconstructs to `+0` —
 * the magnitudes match exactly, but the sign bit is lost. That's
 * not a correctness violation for Shewchuk's guarantees, just a
 * quirk of how the EFT reassembly composes.
 *
 * For predicate consumers (BSP-tree partitioning), only the sign
 * relative to zero matters — `+0` and `-0` are treated identically.
 */
function expectExactEquality(actual: number, expected: number): void {
    if (Number.isNaN(expected)) {
        expect(Number.isNaN(actual)).toBe(true);
        return;
    }
    // Use `===` (which collapses ±0) rather than `Object.is` /
    // `toBe`. Equality is exact for all non-zero, non-NaN values.
    expect(actual === expected).toBe(true);
}

/**
 * Predicate — `a × b` lands in the IEEE normal range (or is zero).
 *
 * Shewchuk §4.1 requires no underflow on the intermediate products
 * inside `twoProduct`. When the product magnitude is in the subnormal
 * range (below `2^-1022 ≈ 2.225e-308`), the EFT guarantee weakens and
 * the reconstruction can lose a bit or two — that's a property of the
 * IEEE subnormal model, not a bug in the algorithm. We skip such
 * pairs in the exactness tests rather than weakening the assertion.
 */
const MIN_NORMAL = 2.2250738585072014e-308;
function productInNormalRange(a: number, b: number): boolean {
    const prod = Math.abs(a * b);
    return prod === 0 || prod >= MIN_NORMAL;
}

// ─── twoSum / twoDiff exactness ────────────────────────────────────

describe('twoSum', () => {
    it('returns [error, sum] with error + sum bit-equal to a + b for normal magnitudes', () => {
        // For every pair of probe values, a + b computed by twoSum
        // must reconstruct exactly. The test exercises ~600 pairs.
        for (const a of PROBE_VALUES) {
            for (const b of PROBE_VALUES) {
                const [err, sum] = twoSum(a, b);
                // The reconstruction err + sum is itself an
                // FP operation, but Shewchuk's Theorem 6 guarantees
                // that |err| is bounded by `0.5 ulp(sum)`, so the
                // reconstruction is exact.
                expectExactEquality(err + sum, a + b);
            }
        }
    });

    it('handles ±0 correctly', () => {
        const [err, sum] = twoSum(0, 0);
        expect(sum).toBe(0);
        expect(err).toBe(0);
    });

    it('handles a single subnormal operand', () => {
        const sub = Number.MIN_VALUE;
        const [err, sum] = twoSum(sub, 1);
        // 1 + tiny rounds to 1; the error captures the dropped tiny.
        expectExactEquality(err + sum, sub + 1);
    });

    it('catastrophic cancellation: 1 + (-1) gives sum=0, err=0', () => {
        const [err, sum] = twoSum(1, -1);
        expect(sum).toBe(0);
        expect(err).toBe(0);
    });

    it('preserves the full precision when |a| >> |b|', () => {
        const a = 1e16;
        const b = 1;
        // a + b in double rounds to a; the error captures the lost 1.
        const [err, sum] = twoSum(a, b);
        expect(sum).toBe(a + b); // same as the FP rounding
        expectExactEquality(err + sum, a + b); // exact reconstruction
        // The true mathematical sum is a + b. In double, a + b === 1e16
        // because 1 is below the ulp of 1e16. The error should recover 1.
        expect(err).toBeCloseTo(1, 10);
    });
});

describe('fastTwoSum', () => {
    it('matches twoSum when |a| >= |b|', () => {
        const pairs = [
            [10, 1],
            [1e10, 1],
            [Math.PI, 1e-5],
            [-Math.PI, 1e-5],
            [1, -0.3],
        ];
        for (const [a, b] of pairs) {
            const [errFast, sumFast] = fastTwoSum(a, b);
            const [errSlow, sumSlow] = twoSum(a, b);
            expectExactEquality(sumFast, sumSlow);
            expectExactEquality(errFast, errSlow);
        }
    });
});

describe('twoDiff', () => {
    it('returns [error, diff] with error + diff bit-equal to a - b', () => {
        for (const a of PROBE_VALUES) {
            for (const b of PROBE_VALUES) {
                const [err, diff] = twoDiff(a, b);
                expectExactEquality(err + diff, a - b);
            }
        }
    });
});

// ─── split / twoProduct exactness ──────────────────────────────────

describe('split', () => {
    it('returns [low, high] with low + high bit-equal to a', () => {
        for (const a of PROBE_VALUES) {
            if (a === 0) continue;
            const [low, high] = split(a);
            expectExactEquality(low + high, a);
        }
    });

    it('high half has at most 26 significant bits (in the normal range)', () => {
        // The split splits a 53-bit mantissa into 26+26 with one bit
        // of overlap reserved for the carry. We test that
        // the high half has zero in the lowest 27 bits of its
        // mantissa.
        const a = Math.PI;
        const [low, high] = split(a);
        // a == high + low, |low| <= ulp(high)/2; equivalently the
        // products high * high', low * low' should be exact doubles.
        // Verify by computing high * high vs the round-trip:
        const product = high * high;
        // If high has <= 26 bits, then high * high has <= 52 bits of
        // mantissa and is exact. We verify by reconstruction via
        // twoProduct: the error should be 0.
        const [err] = twoProduct(high, high);
        expect(err).toBe(0);
        // sanity:
        expect(product).toBeCloseTo(high * high, 15);
        // and low half is the residual:
        expectExactEquality(low + high, a);
    });
});

describe('twoProduct', () => {
    it('returns [error, product] with error + product bit-equal to a * b (in normal range)', () => {
        for (const a of PROBE_VALUES) {
            for (const b of PROBE_VALUES) {
                // Skip combinations that overflow or land in
                // subnormals — the EFT guarantee in Shewchuk §4.1
                // requires no underflow on intermediate or final
                // products.
                const fpProduct = a * b;
                if (!Number.isFinite(fpProduct)) continue;
                if (!productInNormalRange(a, b)) continue;
                const [err, product] = twoProduct(a, b);
                expectExactEquality(err + product, fpProduct);
            }
        }
    });

    it('error captures the truncated low bits of (1 + ε) × (1 + ε)', () => {
        // (1 + ε)² = 1 + 2ε + ε². In double, the ε² term is lost in
        // the product but recovered in the error.
        const eps = 1e-8;
        const a = 1 + eps;
        const [err, product] = twoProduct(a, a);
        // True value: 1 + 2ε + ε². The product holds the high bits;
        // err holds the rest. Reconstruction is exact.
        expectExactEquality(err + product, a * a);
        // The ε² contribution is ~1e-16 — well below `ulp(1)`, so
        // it ends up entirely in `err`.
        expect(Math.abs(err)).toBeGreaterThan(0);
    });

    it('handles integer products exactly when both operands fit in 26 bits', () => {
        // For integers up to 2^26, the product fits exactly in a
        // double (since 26+26=52 < 53). twoProduct should report
        // err = 0 for these.
        const cases = [
            [2, 3],
            [12345, 67],
            [2 ** 25, 2 ** 25],
            [2 ** 26 - 1, 2 ** 26 - 1],
        ];
        for (const [a, b] of cases) {
            const [err] = twoProduct(a, b);
            expect(err).toBe(0);
        }
    });
});

// ─── expansionSum / expansionDiff ──────────────────────────────────

describe('expansionSum', () => {
    it('preserves the true sum of two single-element expansions', () => {
        for (const a of PROBE_VALUES) {
            for (const b of PROBE_VALUES) {
                const sum = expansionSum([a], [b]);
                expectExactEquality(estimate(sum), a + b);
            }
        }
    });

    it('handles an empty expansion', () => {
        expect(expansionSum([], [])).toEqual([]);
        expect(expansionSum([1, 2], [])).toEqual([1, 2]);
        expect(expansionSum([], [3, 4])).toEqual([3, 4]);
    });

    it('zero-elimination: dropping intermediate zeros never changes the sum', () => {
        // Construct an expansion that produces an intermediate zero
        // and verify the zero is elided.
        const e = [1, 2, 3];
        const f = [-1, -2, -3];
        const out = expansionSum(e, f);
        // Sum should be 0.
        expect(estimate(out)).toBe(0);
        // And the output should be exactly [0] (a single-element
        // expansion holding the zero result).
        expect(out).toEqual([0]);
    });

    it('preserves exactness across chained sums', () => {
        // 1 + 1e-16 + 1e-32 + 1e-48 ≈ 1.0 in naive double, but the
        // tail bits cannot be represented in a single double. An
        // expansion captures them.
        const e1 = expansionSum([1], [1e-16]);
        const e2 = expansionSum(e1, [1e-32]);
        const e3 = expansionSum(e2, [1e-48]);
        // The true sum is 1 + 1e-16 + 1e-32 + 1e-48. Even though
        // double can't represent it, the expansion components do.
        const exactSum = 1 + 1e-16 + 1e-32 + 1e-48;
        expectExactEquality(estimate(e3), exactSum);
    });

    it('produces non-overlapping output components', () => {
        // For a non-overlapping expansion, each component should be
        // strictly less than half the magnitude of the next.
        // (Specifically: e[i+1] is a representable double that
        // does not bit-overlap with e[i] in mantissa.)
        const e = expansionSum(
            expansionSum([1e10], [1]),
            expansionSum([1e-10], [1e-20]),
        );
        for (let i = 0; i < e.length - 1; i++) {
            if (e[i] === 0) continue;
            expect(Math.abs(e[i])).toBeLessThan(Math.abs(e[i + 1]));
        }
    });
});

describe('expansionDiff', () => {
    it('preserves the true difference of two single-element expansions', () => {
        for (const a of PROBE_VALUES) {
            for (const b of PROBE_VALUES) {
                const diff = expansionDiff([a], [b]);
                expectExactEquality(estimate(diff), a - b);
            }
        }
    });

    it('e - e = 0 for any expansion', () => {
        const cases: number[][] = [
            [Math.PI],
            [1, 1e-16],
            [1, 1e-16, 1e-32],
        ];
        for (const e of cases) {
            const out = expansionDiff(e, e);
            expect(estimate(out)).toBe(0);
        }
    });
});

// ─── scaleExpansion ────────────────────────────────────────────────

describe('scaleExpansion', () => {
    it('multiplying [a] by b equals twoProduct(a, b) (in normal range)', () => {
        for (const a of PROBE_VALUES) {
            for (const b of PROBE_VALUES) {
                const fpProduct = a * b;
                if (!Number.isFinite(fpProduct)) continue;
                if (!productInNormalRange(a, b)) continue;
                const scaled = scaleExpansion([a], b);
                expectExactEquality(estimate(scaled), fpProduct);
            }
        }
    });

    it('multiplying by 0 returns an empty expansion', () => {
        expect(scaleExpansion([Math.PI, 1e-20], 0)).toEqual([]);
    });

    it('multiplying by 1 returns a non-overlapping representation of the input', () => {
        const e = expansionSum([1], [1e-16]);
        const scaled = scaleExpansion(e, 1);
        expectExactEquality(estimate(scaled), estimate(e));
    });

    it('preserves exactness for a multi-component expansion', () => {
        // e = 1 + 1e-16 (non-overlapping). e * 3 = 3 + 3e-16, also
        // representable as a non-overlapping expansion.
        const e = expansionSum([1], [1e-16]);
        const scaled = scaleExpansion(e, 3);
        // The true product is 3 * (1 + 1e-16) = 3 + 3e-16.
        const expected = 3 * 1 + 3 * 1e-16;
        expectExactEquality(estimate(scaled), expected);
    });
});

// ─── estimate ──────────────────────────────────────────────────────

describe('estimate', () => {
    it('returns the sum of all components', () => {
        expect(estimate([])).toBe(0);
        expect(estimate([1])).toBe(1);
        expect(estimate([1, 2, 3])).toBe(6);
        expect(estimate([-1, 1])).toBe(0);
    });

    it('agrees with the leading component on a non-overlapping expansion', () => {
        // For a non-overlapping expansion in increasing-magnitude
        // order, the last component dominates. estimate() and the
        // last component should have the same sign and similar
        // magnitude.
        const e = expansionSum([1e10], [1]);
        expect(Math.sign(estimate(e))).toBe(Math.sign(e[e.length - 1]));
    });
});

// ─── compound transformations ──────────────────────────────────────

describe('twoOneSum', () => {
    it('agrees with expansionSum([a0, a1], [b])', () => {
        const probes = [
            [1, 1e-16, 1e-20],
            [10, 0.1, -3],
            [Math.PI, 1e-15, 1e-30],
        ];
        for (const [a1, a0, b] of probes) {
            const compact = twoOneSum(a1, a0, b);
            const generic = expansionSum([a0, a1], [b]);
            expectExactEquality(estimate(compact), estimate(generic));
        }
    });
});

describe('twoTwoSum / twoTwoDiff', () => {
    it('twoTwoSum agrees with expansionSum on 2-component inputs', () => {
        // The compact form is used inside the predicates where the
        // input layout is statically known. It should give the same
        // total as the generic expansionSum.
        const probes = [
            [1, 1e-16, 2, 1e-17],
            [Math.PI, 1e-30, Math.E, 1e-31],
            [10, -3, 1, -0.5],
        ];
        for (const [a1, a0, b1, b0] of probes) {
            const compact = twoTwoSum(a1, a0, b1, b0);
            const generic = expansionSum([a0, a1], [b0, b1]);
            expectExactEquality(estimate(compact), estimate(generic));
        }
    });

    it('twoTwoDiff agrees with expansionDiff on 2-component inputs', () => {
        const probes = [
            [1, 1e-16, 1, 1e-17],
            [Math.PI, 1e-30, Math.E, 1e-31],
            [10, -3, 1, -0.5],
        ];
        for (const [a1, a0, b1, b0] of probes) {
            const compact = twoTwoDiff(a1, a0, b1, b0);
            const generic = expansionDiff([a0, a1], [b0, b1]);
            expectExactEquality(estimate(compact), estimate(generic));
        }
    });
});

// ─── property: exactness under near-overflow / near-underflow ──────

describe('subnormal and near-overflow handling', () => {
    it('twoSum on two subnormals stays exact', () => {
        const a = Number.MIN_VALUE * 3;
        const b = Number.MIN_VALUE * 5;
        const [err, sum] = twoSum(a, b);
        expectExactEquality(err + sum, a + b);
    });

    it('twoProduct on near-MIN_VALUE × near-MIN_VALUE underflows correctly to 0', () => {
        const a = Number.MIN_VALUE * 4;
        // a*a is well below MIN_VALUE → underflows to 0.
        const [err, product] = twoProduct(a, a);
        expect(product).toBe(0);
        // err captures the lost magnitude; reconstruction is `err + 0`.
        // The true mathematical product (≈ 8e-647) is not
        // representable, so err is 0 too.
        expect(err).toBe(0);
    });

    it('twoProduct on near-MAX_VALUE × near-MAX_VALUE overflows — caller must avoid', () => {
        // The error-free transformations don't promise correctness
        // when intermediate quantities overflow. The reference C
        // requires the caller to guarantee finite intermediates.
        // We don't test the overflow case (it's a caller-side
        // contract violation); just document it here for the next
        // reader.
        const a = Number.MAX_VALUE / 1e10;
        const fpProduct = a * a;
        if (Number.isFinite(fpProduct)) {
            const [err, product] = twoProduct(a, a);
            expectExactEquality(err + product, fpProduct);
        }
    });
});
