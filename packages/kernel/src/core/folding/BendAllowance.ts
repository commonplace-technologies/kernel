import * as libm from '../math/fdlibm';
import { SHEET_THICKNESS_SPREAD } from '../math/tolerances/sheetReading';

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
 * One measured bend of a shop's bend table: at fold angle `degrees` and
 * inside radius `radius`, the bend takes `allowance` of the flat (its
 * length on the neutral layer, as the shop measured it).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface BendTableRow {
    /** The fold angle, degrees, more than 0 and at most 180. */
    readonly degrees: number;
    /** The inside bend radius. */
    readonly radius: number;
    /** The length the bend takes of the flat. */
    readonly allowance: number;
}

/**
 * Whether `table` is a bend table: each row's angle more than 0 and at
 * most 180°, its radius 0 or more and its allowance more than 0, all
 * finite.
 * @internal
 */
export function isBendTable(table: readonly BendTableRow[]): boolean {
    return table.every((r) => Number.isFinite(r.degrees) && r.degrees > 0 && r.degrees <= 180
        && Number.isFinite(r.radius) && r.radius >= 0
        && Number.isFinite(r.allowance) && r.allowance > 0);
}

/**
 * The K-factor a shop's bend table gives a bend of angle `theta`
 * (radians) and inside radius `radius` in a plate `thickness` thick, or
 * `undefined` when no row has that radius (within
 * {@link SHEET_THICKNESS_SPREAD} of the thickness, as a sheet's bend radii
 * are read as one; a row that is not a bend table's is passed over).
 * Each row of that radius gives its own K,
 * `allowance/θ − r` over `t`; between two rows' angles K is taken by
 * straight-line interpolation in angle, and past the first or last row it
 * is that row's. So a bend at a row's angle takes exactly that row's
 * allowance.
 * @internal
 */
export function tableKFactor(table: readonly BendTableRow[] | undefined, theta: number, radius: number, thickness: number): number | undefined {
    if (!table?.length || !(theta > 0)) return undefined;
    const near = SHEET_THICKNESS_SPREAD * thickness;
    const rows = table
        .filter((r) => isBendTable([r]) && Math.abs(r.radius - radius) <= near)
        .map((r) => {
            const th = (r.degrees * Math.PI) / 180;
            return { th, k: (r.allowance / th - r.radius) / thickness };
        })
        .sort((a, b) => a.th - b.th);
    if (rows.length === 0) return undefined;
    if (theta <= rows[0].th) return rows[0].k;
    const last = rows[rows.length - 1];
    if (theta >= last.th) return last.k;
    let i = 1;
    while (rows[i].th < theta) i++;
    const a = rows[i - 1], b = rows[i];
    const f = b.th === a.th ? 0 : (theta - a.th) / (b.th - a.th);
    return a.k + f * (b.k - a.k);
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
