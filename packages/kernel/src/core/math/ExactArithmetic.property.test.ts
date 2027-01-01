/**
 * Properties of the floating-point expansion arithmetic (Shewchuk's
 * adaptive-precision primitives: two-sum, Dekker's two-product by
 * Veltkamp splitting, expansion sums and scaling), each checked against
 * an exact BigInt oracle on random doubles.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { estimate, expansionDiff, expansionSum, fastTwoSum, scaleExpansion, split, twoDiff, twoProduct, twoSum } from './ExactArithmetic';
import { exact, exactSum } from './exactOracle.testutil';

const RUNS = { numRuns: 400 };
/** Doubles whose products and sums cannot overflow or lose bits to underflow. */
const moderate = fc.double({ min: -1e100, max: 1e100, noNaN: true, noDefaultInfinity: true })
    .filter((x) => x === 0 || Math.abs(x) > 1e-100);
/**
 * Doubles with bits scattered over a wide range of exponents, to make
 * rounding visible; none so small that a product underflows, which the
 * arithmetic does not claim to survive.
 */
const scattered = fc.tuple(fc.double({ min: -1, max: 1, noNaN: true }), fc.integer({ min: -60, max: 60 }))
    .map(([m, e]) => m * 2 ** e).filter((x) => x === 0 || Math.abs(x) > 1e-60);
const expansion = fc.array(scattered, { maxLength: 6 }).map((xs) => xs.reduce<number[]>((e, x) => expansionSum(e, [x]), []));

/** An expansion's terms are nonoverlapping and grow in magnitude (zeros allowed). */
function wellFormed(e: readonly number[]): boolean {
    const terms = e.filter((x) => x !== 0);
    for (let i = 1; i < terms.length; i++) if (Math.abs(terms[i]) <= Math.abs(terms[i - 1])) return false;
    return true;
}


/** The exact value `big × 2^-1074` as a double, rounded once (to within one unit in the last place). */
function toDouble(big: bigint): number {
    const neg = big < 0n;
    const m = neg ? -big : big;
    const k = Math.max(0, m.toString(2).length - 64);
    const e = k - 1074;
    const x = Number(m >> BigInt(k)) * 2 ** Math.floor(e / 2) * 2 ** Math.ceil(e / 2);
    return neg ? -x : x;
}

describe('two-sum and two-difference', () => {
    it('twoSum(a, b) = [error, fl(a + b)] with a + b = s + e exactly', () => {
        fc.assert(fc.property(scattered, scattered, (a, b) => {
            const [e, s] = twoSum(a, b);
            expect(s === a + b).toBe(true);
            expect(exact(s) + exact(e)).toBe(exact(a) + exact(b));
        }), RUNS);
    });

    it('fastTwoSum agrees with twoSum when |a| ≥ |b|', () => {
        fc.assert(fc.property(scattered, scattered, (x, y) => {
            const [a, b] = Math.abs(x) >= Math.abs(y) ? [x, y] : [y, x];
            const [fe, fs] = fastTwoSum(a, b);
            const [e, s] = twoSum(a, b);
            expect(fs === s && fe === e).toBe(true);
        }), RUNS);
    });

    it('twoDiff(a, b): a − b = s + e exactly', () => {
        fc.assert(fc.property(scattered, scattered, (a, b) => {
            const [e, s] = twoDiff(a, b);
            expect(s === a - b).toBe(true);
            expect(exact(s) + exact(e)).toBe(exact(a) - exact(b));
        }), RUNS);
    });
});

describe('Veltkamp splitting and Dekker\'s two-product', () => {
    it('split(a) = [lo, hi] with a = hi + lo exactly, each half in 26 significant bits', () => {
        fc.assert(fc.property(moderate, (a) => {
            const [lo, hi] = split(a);
            expect(exact(hi) + exact(lo)).toBe(exact(a));
            for (const h of [hi, lo]) {
                if (h === 0) continue;
                let m = exact(h);
                if (m < 0n) m = -m;
                while ((m & 1n) === 0n) m >>= 1n;
                expect(m.toString(2).length).toBeLessThanOrEqual(26);
            }
        }), RUNS);
    });

    it('twoProduct(a, b): a · b = p + e exactly', () => {
        fc.assert(fc.property(moderate, moderate, (a, b) => {
            const [e, p] = twoProduct(a, b);
            expect(p === a * b).toBe(true);
            // Scaled by 2^1074 each side: compare p + e (scaled once) with a·b (scaled twice).
            expect((exact(p) + exact(e)) * 2n ** 1074n).toBe(exact(a) * exact(b));
        }), RUNS);
    });
});

describe('expansions', () => {
    it('expansionSum is exact and well formed', () => {
        fc.assert(fc.property(expansion, expansion, (e, f) => {
            const g = expansionSum(e, f);
            expect(exactSum(g)).toBe(exactSum(e) + exactSum(f));
            expect(wellFormed(g)).toBe(true);
        }), RUNS);
    });

    it('expansionDiff is exact, and e − e is zero', () => {
        fc.assert(fc.property(expansion, expansion, (e, f) => {
            expect(exactSum(expansionDiff(e, f))).toBe(exactSum(e) - exactSum(f));
            expect(exactSum(expansionDiff(e, e))).toBe(0n);
        }), RUNS);
    });

    it('scaleExpansion is exact', () => {
        fc.assert(fc.property(expansion, scattered, (e, b) => {
            expect(exactSum(scaleExpansion(e, b)) * 2n ** 1074n).toBe(exactSum(e) * exact(b));
        }), RUNS);
    });

    it('estimate is within a few units in the last place of the exact value rounded, with its sign', () => {
        fc.assert(fc.property(expansion, (e) => {
            const truth = exactSum(e);
            const value = toDouble(truth);
            const est = estimate(e);
            expect(Math.sign(est)).toBe(truth > 0n ? 1 : truth < 0n ? -1 : 0);
            expect(Math.abs(est - value)).toBeLessThanOrEqual(4 * Number.EPSILON * Math.max(Math.abs(est), Math.abs(value), Number.MIN_VALUE));
        }), RUNS);
    });
});
