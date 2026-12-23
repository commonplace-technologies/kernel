import * as libm from '../math/fdlibm';

/**
 * ADR-135 D2 and D4 — the arithmetic of a bent plate: bend allowance,
 * setback, bend deduction, the DIN 6935 K-factor, the flat length of a
 * part drawn as mold lines, and `c(θ)`, the translation that carries a
 * sheet's panel to its plate across a bend.
 *
 * Pure numbers, no model. Angles are bend angles in radians: the size of
 * a crease's fold angle (ADR-123's reading, 0 flat), never negative here.
 * Lengths are in model units.
 *
 * @module
 */

/**
 * Where a sheet's faces sit in its plate (ADR-135 D1): `front`, the plate
 * lies behind the faces; `back`, in front of them; `middle`, centered.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type SheetSide = 'front' | 'middle' | 'back';

/**
 * A bend at or past this angle is a closed hem: its mold line, off the
 * inside skin, is unbounded (ADR-135 D4). A policy angle, in degrees, not a
 * tolerance.
 * @internal
 */
export const HEM_DEGREES = 179;

/** DIN 6935: `k = 0.65 + ½·log₁₀(r/t)` below `r/t = 5`, `K = k/2`. */
const DIN_K_INTERCEPT = 0.65;
const DIN_K_SLOPE = 0.5;
const DIN_RADIUS_RATIO_LIMIT = 5;
/** The neutral layer's greatest depth: the plate's middle. */
const K_MAX = 0.5;

/**
 * The K-factor DIN 6935 gives for inside radius `radius` and thickness
 * `thickness`: `K = k/2`, `k = 0.65 + ½·log₁₀(r/t)`, clamped to
 * `[0, ½]` (`0` puts the neutral layer on the inside skin, the least the
 * standard allows), and `½` at `radius ≥ 5·thickness`.
 *
 * Continuous in `radius`: below `r/t ≈ 0.05` the formula is under 0 and
 * clamps there, so a sharp bend (`radius = 0`) takes that limit, `0`, and
 * keeps the inside skin's length. A host that means a sharp fold whose
 * middle keeps its length (scored board) passes `kFactor: 0.5` itself.
 * @internal
 */
export function dinKFactor(radius: number, thickness: number): number {
    if (radius <= 0) return 0;
    const ratio = radius / thickness;
    if (ratio >= DIN_RADIUS_RATIO_LIMIT) return K_MAX;
    const k = 0.5 * (DIN_K_INTERCEPT + DIN_K_SLOPE * libm.log10(ratio));
    return Math.min(K_MAX, Math.max(0, k));
}

/**
 * Bend allowance: the length the bend takes on the neutral layer,
 * `θ·(r + K·t)`.
 * @internal
 */
export function bendAllowance(theta: number, radius: number, thickness: number, kFactor: number): number {
    return theta * (radius + kFactor * thickness);
}

/**
 * Setback of the layer at depth `depth` below the inside skin: from where
 * the bend starts to the virtual sharp (mold line) of that layer,
 * `(r + d)·tan(θ/2)`. `0` when `r + d` is 0 (the inside skin of a sharp
 * bend), at any angle; unbounded at 180° otherwise.
 * @internal
 */
export function setback(theta: number, radius: number, depth: number): number {
    const arm = radius + depth;
    return arm === 0 ? 0 : arm * libm.tan(theta / 2);
}

/**
 * Bend deduction at depth `depth`: the two setbacks less the allowance,
 * what is taken off the sum of the mold-line lengths.
 * @internal
 */
export function bendDeduction(theta: number, radius: number, thickness: number, kFactor: number, depth: number): number {
    return 2 * setback(theta, radius, depth) - bendAllowance(theta, radius, thickness, kFactor);
}

/**
 * `d` of ADR-135 D1: the distance from the sheet's faces to the plate's
 * inside skin at a crease, from the sheet's `side` and the sign of the
 * crease's fold angle (positive a mountain seen from the front, ADR-123 D3;
 * a valley closes the front sides, so its inside skin is the front).
 * @internal
 */
export function insideDepth(side: SheetSide, thickness: number, foldSign: number): number {
    if (side === 'middle') return thickness / 2;
    const valley = foldSign < 0;
    return (side === 'front') === valley ? 0 : thickness;
}

/**
 * ADR-135 D2's `c(θ)`, in the crease frame (`x` across the crease towards
 * the moving panel, `z` the inside normal): the translation from the
 * sheet's panel, turned by `θ` about the crease, to the plate's panel,
 * turned by `θ` about the bend axis after the neutral arc.
 * `c(θ) = (I − R(θ))·(−BA/2, r + d) − R(θ)·(BA, 0)`.
 * @internal
 */
export function bendOffset(theta: number, radius: number, thickness: number, kFactor: number, depth: number): [number, number] {
    if (theta === 0) return [0, 0];
    const ba = bendAllowance(theta, radius, thickness, kFactor);
    const c = libm.cos(theta);
    const s = libm.sin(theta);
    const px = -ba / 2;
    const pz = radius + depth;
    // (I − R)·p − R·(BA, 0), with R taking +x towards +z.
    return [px - (c * px - s * pz) - c * ba, pz - (s * px + c * pz) - s * ba];
}

/**
 * One bend of a part drawn as mold lines: its angle, inside radius, and
 * the depth of the drawn faces below its inside skin.
 * @internal
 */
export interface MoldBend {
    theta: number;
    radius: number;
    depth: number;
}

/**
 * {@link moldFlatLength}'s answer.
 * @internal
 */
export type MoldFlatLength =
    | { ok: true; length: number }
    | { ok: false; code: 'hem-mold-line'; bend: number };

/**
 * The flat length of a strip drawn as mold lines (ADR-135 D4 reading 2):
 * the sum of its mold-line lengths less each bend's deduction. A closed
 * hem off the inside skin has no mold line and is refused, naming the bend.
 * @internal
 */
export function moldFlatLength(
    moldLengths: readonly number[],
    bends: readonly MoldBend[],
    thickness: number,
    kFactor: number,
): MoldFlatLength {
    let length = moldLengths.reduce((sum, l) => sum + l, 0);
    const hem = (HEM_DEGREES * Math.PI) / 180;
    for (let i = 0; i < bends.length; i++) {
        const b = bends[i];
        if (b.theta >= hem && b.radius + b.depth > 0) return { ok: false, code: 'hem-mold-line', bend: i };
        length -= bendDeduction(b.theta, b.radius, thickness, kFactor, b.depth);
    }
    return { ok: true, length };
}
