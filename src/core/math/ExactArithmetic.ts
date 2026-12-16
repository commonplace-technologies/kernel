/**
 * ADR-036 Phase 1 — Expansion arithmetic substrate.
 *
 * A TypeScript port of the floating-point expansion arithmetic
 * primitives from
 *
 *   Jonathan R. Shewchuk, "Adaptive Precision Floating-Point Arithmetic
 *   and Fast Robust Geometric Predicates," *Discrete & Computational
 *   Geometry* 18:305-363 (1997).
 *
 * The core idea: represent a real number as a sum of `n` non-overlapping
 * IEEE-754 doubles, ordered by increasing magnitude. The sum of the
 * components equals the represented value *exactly* — no rounding error
 * remains as long as every intermediate operation is itself computed
 * with the error-free transformations below.
 *
 * The operations in this module are the building blocks used by
 * {@link ./ExactPredicates.ts} to evaluate `orient2d` and `orient3d`
 * to the correct sign even on inputs that lie on, or arbitrarily close
 * to, the geometric degeneracy locus.
 *
 * ## IEEE-754 assumptions
 *
 * Shewchuk's algorithms assume IEEE-754 double-precision arithmetic
 * with round-to-nearest-even on every elementary operation. The ECMA-262
 * spec mandates exactly this for the JavaScript `Number` type, so all
 * mainstream engines (V8, JavaScriptCore, SpiderMonkey) satisfy the
 * preconditions without further work. The one subtle requirement —
 * that intermediate doubles do *not* get widened to 80-bit Intel
 * registers — is automatic in JS because `Number` is specified to be
 * IEEE-754 double; engines spill / round at each statement boundary.
 *
 * Range: `twoSum` and `twoDiff` are exact for any finite operands,
 * subnormals included. `twoProduct` is not: Veltkamp splitting (`split`)
 * overflows for magnitudes above about `2^996` and returns `NaN` parts,
 * and Dekker's product loses its low part once the product's rounding
 * error falls below the smallest subnormal (operand exponents summing
 * below about `-970`). Shewchuk's analysis assumes neither happens. The
 * predicates keep their inputs inside a range where it cannot
 * ({@link ./ExactRange.ts}); other callers of `twoProduct` must do the
 * same.
 *
 * @see {@link ./ExactPredicates.ts} for the geometric-predicate consumers.
 */

// ─── Error-free transformations ─────────────────────────────────────

/**
 * Shewchuk Theorem 6 — `Two-Sum`.
 *
 * Given two doubles `a` and `b`, returns `[error, sum]` such that
 *
 *   `sum + error === a + b` (in exact real arithmetic, no FP rounding).
 *
 * `sum = fl(a + b)` is the rounded-to-nearest sum, and `error` is the
 * exact correction that recovers the missing low bits.
 *
 * Six floating-point operations, no branches.
 * @internal
 */
export function twoSum(a: number, b: number): [number, number] {
    const sum = a + b;
    const bVirtual = sum - a;
    const aVirtual = sum - bVirtual;
    const bRoundoff = b - bVirtual;
    const aRoundoff = a - aVirtual;
    const error = aRoundoff + bRoundoff;
    return [error, sum];
}

/**
 * Specialized `Two-Sum` when |a| ≥ |b| is known by the caller.
 * Shewchuk Theorem 7 — `Fast-Two-Sum`.
 *
 * Saves three operations relative to {@link twoSum} but is *incorrect*
 * if the magnitude precondition is violated. We use it only from
 * sites where the precondition is provable from context (e.g. inside
 * {@link expansionSumZeroElim} after a sorted scan).
 * @internal
 */
export function fastTwoSum(a: number, b: number): [number, number] {
    const sum = a + b;
    const bVirtual = sum - a;
    const error = b - bVirtual;
    return [error, sum];
}

/**
 * Difference variant — `Two-Diff` (Shewchuk's `TWO_DIFF` macro).
 *
 * Returns `[error, diff]` such that `diff + error === a - b` exactly.
 * @internal
 */
export function twoDiff(a: number, b: number): [number, number] {
    const diff = a - b;
    const bVirtual = a - diff;
    const aVirtual = diff + bVirtual;
    const bRoundoff = bVirtual - b;
    const aRoundoff = a - aVirtual;
    const error = aRoundoff + bRoundoff;
    return [error, diff];
}

// ─── Split + two-product ────────────────────────────────────────────

/**
 * Splitter for Dekker / Veltkamp splitting.
 *
 * For an `n`-bit significand (53 for IEEE double), the splitter is
 * `2^ceil(n/2) + 1 = 2^27 + 1`. Multiplying a double by `splitter` and
 * recovering the high half via `(x*splitter) - ((x*splitter) - x)`
 * gives a value with at most 26 significant bits, leaving its low
 * complement representable in another 26 bits — so the product of two
 * 26-bit halves fits exactly in a double.
 */
const SPLITTER = 134217729; // 2^27 + 1

/**
 * Veltkamp split — decompose `a` into `[low, high]` such that
 *
 *   `a === high + low`     (exact)
 *   |high| has ≤ 26 bits of mantissa
 *   |low|  has ≤ 26 bits of mantissa
 *
 * The split is the precondition for {@link twoProduct}.
 * @internal
 */
export function split(a: number): [number, number] {
    const c = SPLITTER * a;
    const aBig = c - a;
    const high = c - aBig;
    const low = a - high;
    return [low, high];
}

/**
 * Shewchuk Theorem 18 — `Two-Product`.
 *
 * Returns `[error, product]` such that `product + error === a * b`
 * exactly. The hot path computes `fl(a*b)` once, splits each operand,
 * and recovers the lost bits algebraically.
 *
 * 17 floating-point operations, no branches, no library calls.
 * @internal
 */
export function twoProduct(a: number, b: number): [number, number] {
    const product = a * b;
    const [aLow, aHigh] = split(a);
    const [bLow, bHigh] = split(b);
    const err1 = product - aHigh * bHigh;
    const err2 = err1 - aLow * bHigh;
    const err3 = err2 - aHigh * bLow;
    const error = aLow * bLow - err3;
    return [error, product];
}

/**
 * `Two-Product` specialized for the case where the split of one
 * operand has already been computed — Shewchuk's `Two-Product-Presplit`.
 *
 * Used inside {@link scaleExpansion} where the scalar `b` is split
 * once and re-used across every component of the expansion.
 * @internal
 */
export function twoProductPresplit(
    a: number,
    b: number,
    bLow: number,
    bHigh: number,
): [number, number] {
    const product = a * b;
    const [aLow, aHigh] = split(a);
    const err1 = product - aHigh * bHigh;
    const err2 = err1 - aLow * bHigh;
    const err3 = err2 - aHigh * bLow;
    const error = aLow * bLow - err3;
    return [error, product];
}

// ─── Expansion-level operations ─────────────────────────────────────

/**
 * Sum two non-overlapping, increasing-magnitude expansions `e` and
 * `f`, returning a non-overlapping, increasing-magnitude expansion
 * whose sum equals `Σe + Σf` exactly.
 *
 * Shewchuk Theorem 13 — `Expansion-Sum-Zeroelim`.
 *
 * Merges `e` and `f` by magnitude (linear pass), applying `twoSum` to
 * each pair and propagating the running error component down the
 * merged sequence. Zero components are elided so the output never
 * carries a spurious 0 between non-zero terms.
 *
 * Complexity: `O(|e| + |f|)`.
 * @internal
 */
export function expansionSum(e: readonly number[], f: readonly number[]): number[] {
    // Merge e and f by magnitude (ascending) using a two-cursor scan,
    // accumulating with Two-Sum, then strip zero components.
    const eLen = e.length;
    const fLen = f.length;
    if (eLen === 0) return f.filter(stripZero);
    if (fLen === 0) return e.filter(stripZero);

    const merged: number[] = new Array(eLen + fLen);
    let ei = 0;
    let fi = 0;
    for (let i = 0; i < eLen + fLen; i++) {
        if (ei === eLen) {
            merged[i] = f[fi++];
        } else if (fi === fLen) {
            merged[i] = e[ei++];
        } else {
            // Ascending-magnitude merge.
            merged[i] = Math.abs(e[ei]) < Math.abs(f[fi]) ? e[ei++] : f[fi++];
        }
    }

    // Now sweep through `merged` accumulating with twoSum; the running
    // error term cascades down the chain. After the sweep, components
    // hold the non-overlapping pieces of the true sum.
    const out: number[] = [];
    let q = merged[0];
    for (let i = 1; i < merged.length; i++) {
        const [error, sum] = twoSum(q, merged[i]);
        if (error !== 0) out.push(error);
        q = sum;
    }
    if (q !== 0 || out.length === 0) out.push(q);
    return out;
}

/**
 * Predicate for `Array.prototype.filter` — drops exact zeros.
 * Used when an input expansion may legitimately contain zero
 * components (e.g. an empty operand).
 */
function stripZero(x: number): boolean {
    return x !== 0;
}

/**
 * Difference of two expansions — returns `e - f` as a non-overlapping
 * expansion. Implemented as `expansionSum(e, -f)` where `-f` is the
 * pointwise-negated expansion (negation is a no-op on the
 * non-overlap structure).
 * @internal
 */
export function expansionDiff(e: readonly number[], f: readonly number[]): number[] {
    const negF: number[] = new Array(f.length);
    for (let i = 0; i < f.length; i++) negF[i] = -f[i];
    return expansionSum(e, negF);
}

/**
 * Multiply an expansion `e` by a single double `b`. Returns a
 * non-overlapping expansion whose sum equals `b · Σe` exactly.
 *
 * Shewchuk Theorem 19 — `Scale-Expansion-Zeroelim`.
 *
 * The scalar is pre-split once (saving |e| splits over the naïve
 * implementation); each component is then multiplied via
 * {@link twoProductPresplit} and the resulting pair is folded into the
 * running expansion with Two-Sum.
 *
 * Complexity: `O(|e|)`.
 * @internal
 */
export function scaleExpansion(e: readonly number[], b: number): number[] {
    if (e.length === 0) return [];
    if (b === 0) return [];

    const [bLow, bHigh] = split(b);
    const out: number[] = [];

    const first = twoProductPresplit(e[0], b, bLow, bHigh);
    if (first[0] !== 0) out.push(first[0]);
    let q = first[1];

    for (let i = 1; i < e.length; i++) {
        const [errProd, prod] = twoProductPresplit(e[i], b, bLow, bHigh);
        // Fold the running expansion (q) and the new product (prod)
        // into the output. Shewchuk's chain is:
        //   sum1 = twoSum(q, errProd)
        //   sum2 = twoSum(sum1.sum, prod)
        // The two error terms (err of sum1, err of sum2) and q's
        // role as the new "running" term are propagated as written.
        const [sum1err, sum1sum] = twoSum(q, errProd);
        if (sum1err !== 0) out.push(sum1err);
        const [sum2err, sum2sum] = twoSum(sum1sum, prod);
        if (sum2err !== 0) out.push(sum2err);
        q = sum2sum;
    }
    if (q !== 0 || out.length === 0) out.push(q);
    return out;
}

/**
 * Fast approximate sum — returns the leading (largest-magnitude)
 * component of the expansion.
 *
 * Used in the fast-path test inside the geometric predicates:
 * `|estimate(e)| > errorBound` ⇒ the sign of the predicate is the
 * sign of `estimate(e)`, and we can return without falling back to
 * adaptive expansion arithmetic.
 *
 * Shewchuk Theorem 25 — the largest component of a non-overlapping
 * expansion is within a factor of 2 of the true value, which is
 * tight enough for the error-bound comparison.
 * @internal
 */
export function estimate(e: readonly number[]): number {
    // The expansion is in increasing-magnitude order; the last
    // non-zero component dominates the sum. Summing all of them
    // (which is what Shewchuk's reference C does) is more robust
    // when the leading component is tiny — and it's O(|e|) regardless.
    let s = 0;
    for (let i = 0; i < e.length; i++) s += e[i];
    return s;
}

// ─── Compactly-used compound transformations ────────────────────────

/**
 * `Two-One-Sum` — sum a 2-component expansion `[a0, a1]` with a single
 * double `b`, returning a 3-component expansion `[c0, c1, c2]`.
 *
 * Equivalent to (but faster than) `expansionSum([a0, a1], [b])` because
 * the merge order is known statically.
 * @internal
 */
export function twoOneSum(a1: number, a0: number, b: number): [number, number, number] {
    const [c0, qsum] = twoSum(a0, b);
    const [c1, c2] = twoSum(a1, qsum);
    return [c0, c1, c2];
}

/**
 * `Two-Two-Sum` — sum two 2-component expansions `[a0, a1]` and
 * `[b0, b1]`, returning a 4-component expansion.
 *
 * Used by predicates that have already produced their tail-error
 * pairs and want to merge them without invoking the generic
 * `expansionSum`.
 * @internal
 */
export function twoTwoSum(
    a1: number,
    a0: number,
    b1: number,
    b0: number,
): [number, number, number, number] {
    const [u0, u1, u2sum] = twoOneSum(a1, a0, b0);
    const [v0, v1, v2] = twoOneSum(u2sum, u1, b1);
    return [u0, v0, v1, v2];
}

/**
 * `Two-One-Diff` — `[a0, a1] - b` as a 3-component expansion.
 * @internal
 */
export function twoOneDiff(a1: number, a0: number, b: number): [number, number, number] {
    const [c0, qdiff] = twoDiff(a0, b);
    const [c1, c2] = twoSum(a1, qdiff);
    return [c0, c1, c2];
}

/**
 * `Two-Two-Diff` — `[a0, a1] - [b0, b1]` as a 4-component expansion.
 * @internal
 */
export function twoTwoDiff(
    a1: number,
    a0: number,
    b1: number,
    b0: number,
): [number, number, number, number] {
    const [u0, u1, u2diff] = twoOneDiff(a1, a0, b0);
    const [v0, v1, v2] = twoOneDiff(u2diff, u1, b1);
    return [u0, v0, v1, v2];
}
