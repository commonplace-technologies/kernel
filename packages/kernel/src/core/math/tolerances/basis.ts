/**
 * The tolerance basis (plan 041 §3).
 *
 * A handful of quanta of different kinds, as OCCT states `Confusion`,
 * `Angular`, `PConfusion` and `Approximation`. Every other tolerance in
 * `packages/kernel/src/core` should be one of these, or a named multiple of one with its
 * reason, or say that it is unbased. The ratchet
 * (`eslint-rules/tolerance-literals.mjs`) counts a literal anywhere else.
 *
 * Plain module constants, not object properties: the minifier renames a
 * constant to one or two characters, so naming a literal here costs no
 * first-paint bytes, where a `TOLERANCES.<key>` read would.
 *
 * Every value below equals, to the bit, the literal it replaced. Moving a
 * value onto another quantum changes results, and is P3 of the plan, which
 * waits for the ruling.
 * @module
 */

/**
 * Linear resolution relative to an operand's size (ADR-083 D2): two points
 * closer than `RESOLUTION_REL · L` are one point, `L` the operand's
 * bounding-box diagonal. `ScaleRelativeTolerance`'s `WELD_REL` is this
 * quantum.
 * @internal
 */
export const RESOLUTION_REL = 1e-9;

/**
 * The relative deviation allowed of anything fitted or sampled (chords,
 * re-fits, residuals), `1e3 · RESOLUTION_REL`. OCCT's `Approximation` is
 * ten times its `Confusion`; ours sits three orders above resolution
 * because a fit's residual is a sum of many rounded terms.
 * @internal
 */
export const APPROXIMATION_REL = 1e-6;

/**
 * Resolution of a dimensionless quantity of order one: a curve or surface
 * parameter normalized to [0, 1], an angle in radians, a fraction, a ratio
 * of two lengths. Two such values closer than this are one.
 * @internal
 */
export const PARAM_RESOLUTION = 1e-9;

/**
 * Zero for a quantity of order one that comes out of arithmetic rather than
 * input (a unit vector's component, a cross product of unit vectors, a
 * determinant of unit columns, a normalized residual): below it the value
 * is rounding, not signal. About 10⁴ units in the last place.
 * @internal
 */
export const UNIT_ZERO = 1e-12;

/**
 * {@link UNIT_ZERO} squared, for a squared length.
 * @internal
 */
export const UNIT_ZERO_SQ = 1e-24;

/**
 * Angular resolution: an angle in radians, or the sine, cosine gap, dot or
 * determinant of unit vectors, below which two directions are one (or
 * square, or a turn is none). `1e-6`, a micro-radian: about 1 mm across a
 * kilometer, far tighter than the user's coplanarity setting (1e-4 rad)
 * and far looser than {@link UNIT_ZERO}, which is arithmetic noise. Not
 * scaled by any size. It judges whether directions coincide;
 * {@link PARAM_RESOLUTION} judges whether two computed values of one
 * parameter or angle are the same value.
 * @internal
 */
export const ANGULAR_RESOLUTION = 1e-6;

/**
 * {@link ANGULAR_RESOLUTION} squared, for a test on `sin²θ` or a squared
 * cross product of unit vectors.
 * @internal
 */
export const ANGULAR_RESOLUTION_SQ = ANGULAR_RESOLUTION * ANGULAR_RESOLUTION;

/**
 * Not a tolerance: a floor that keeps a division, a logarithm or a
 * normalization finite. Any positive value works; it is never compared to
 * geometry.
 * @internal
 */
export const TINY = 1e-300;

/**
 * Unit roundoff of float64, `2⁻⁵³`: the relative error of one rounded
 * operation. A rounding bound is `k · UNIT_ROUNDOFF · |x|` for an
 * expression of `k` operations on values of size `|x|`.
 * @internal
 */
export const UNIT_ROUNDOFF = 2 ** -53;

/**
 * `Number.EPSILON`, `2⁻⁵²`, the gap between 1 and the next float64: twice
 * {@link UNIT_ROUNDOFF}. Named so a rounding bound written against it is
 * counted here, once.
 * @internal
 */
export const FLOAT64_EPSILON = Number.EPSILON;

/**
 * Unit roundoff of float32, `2⁻²⁴`: the relative error of a coordinate
 * stored in a `Float32Array` (manifold's `Mesh`, the render buffers).
 * The float32 counterpart of {@link UNIT_ROUNDOFF}.
 * @internal
 */
export const FLOAT32_UNIT_ROUNDOFF = 2 ** -24;

/**
 * The gap between 1 and the next float32, `2⁻²³`: twice
 * {@link FLOAT32_UNIT_ROUNDOFF}.
 * @internal
 */
export const FLOAT32_EPSILON = 2 ** -23;

/**
 * Step of a central first difference `(f(t + h) − f(t − h)) / 2h` in a
 * parameter of unit range, for an `f` evaluated in closed form (rounding
 * error of order {@link FLOAT64_EPSILON}): `2⁻¹⁷ ≈ 7.6e-6`, the power of two
 * nearest `∛ε ≈ 6.1e-6`, where truncation (`∝ h²`) and rounding
 * (`∝ ε/h`) errors balance. A power of two, so `t ± h` is exact for a
 * dyadic `t`. Not for an `f` that is itself sampled or solved, whose noise
 * sets a larger step.
 * @internal
 */
export const CENTRAL_DIFFERENCE_STEP = 2 ** -17;

/**
 * The model size an absolute length in model units was calibrated at: 1,
 * a part whose bounding-box diagonal is one unit. A length stated as
 * `q · REFERENCE_SIZE` (an area as `q · REFERENCE_SIZE²`, a volume as
 * `q · REFERENCE_SIZE³`) is the relative quantum `q` of such a part:
 * `booleanTessellationChord` is {@link APPROXIMATION_REL} of a unit part,
 * which is why `BooleanScale` scales it by the operands' diagonal, capped
 * at 1. ADR-083 D2 calibrates its relative bands the same way (a
 * unit-diagonal context reproduces the absolute values they replaced).
 *
 * Writing the factor names a value's dimension where it is defined, and
 * `KernelTolerances.test.ts` checks it against `TOLERANCE_DIMENSIONS`: it
 * loads the table with this set to 2, and a length must double, an area
 * quadruple, a dimensionless value stay put.
 * @internal
 */
export const REFERENCE_SIZE = 1;

/**
 * `quantum · 10^k`, the same double the decimal literal would be:
 * `decades(RESOLUTION_REL, 2)` is exactly `1e-7`, where
 * `100 * RESOLUTION_REL` is one unit in the last place above it. For a
 * value that sits a whole number of decades from its quantum, so it can
 * be stated against the quantum without moving by a bit. `quantum` must
 * be a decimal quantum (one of the `1eN` values above, or a square of one);
 * for a power-of-two quantum multiply by a power of two instead, which is
 * exact.
 * @internal
 */
export function decades(quantum: number, k: number): number {
    const [mantissa, exponent] = quantum.toExponential().split('e');
    return Number(`${mantissa}e${Number(exponent) + k}`);
}
