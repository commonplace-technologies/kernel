/**
 * Cant (superelevation) from `IfcAlignmentCantSegment` design parameters:
 * the heights of the left and right rails (or pavement edges) over the
 * alignment, each running from its start to its end value by the kind's
 * transition shape s(t), t = x/L:
 *
 * | kind             | s(t)                              |
 * |------------------|-----------------------------------|
 * | CONSTANTCANT     | 0 (the start values throughout)   |
 * | LINEARTRANSITION | t                                 |
 * | HELMERTCURVE     | 2t² to t = ½, then 1 − 2(1 − t)²  |
 * | BLOSSCURVE       | 3t² − 2t³                         |
 * | COSINECURVE      | (1 − cos πt)/2                    |
 * | SINECURVE        | t − sin(2πt)/(2π)                 |
 * | VIENNESEBEND     | 35t⁴ − 84t⁵ + 70t⁶ − 20t⁷         |
 *
 * The cant angle is asin((right − left)/railHeadDistance): positive raises
 * the right side.
 */
import { CivilRefusal, finite } from './refusal';

/**
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CantKind = 'CONSTANTCANT' | 'LINEARTRANSITION' | 'HELMERTCURVE' | 'BLOSSCURVE' | 'COSINECURVE' | 'SINECURVE' | 'VIENNESEBEND';

/**
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantSegment {
    readonly kind: CantKind;
    readonly startDistAlong: number;
    readonly horizontalLength: number;
    readonly startCantLeft: number;
    /** Absent: the start value (a constant cant). */
    readonly endCantLeft?: number | null;
    /** Absent: the same as the left (IFC: StartCantRight is optional for a single value). */
    readonly startCantRight?: number | null;
    readonly endCantRight?: number | null;
}

/**
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantInput { readonly railHeadDistance: number; readonly segments: readonly CantSegment[] }

/**
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantPoint { readonly left: number; readonly right: number; readonly angle: number }

/**
 * @internal
 */
export interface CantPiece { from: number; length: number; at(x: number): { left: number; right: number } }

const SHAPES: Record<CantKind, (t: number) => number> = {
    CONSTANTCANT: () => 0,
    LINEARTRANSITION: (t) => t,
    HELMERTCURVE: (t) => (t <= 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
    BLOSSCURVE: (t) => t * t * (3 - 2 * t),
    COSINECURVE: (t) => (1 - Math.cos(Math.PI * t)) / 2,
    SINECURVE: (t) => t - Math.sin(2 * Math.PI * t) / (2 * Math.PI),
    VIENNESEBEND: (t) => t * t * t * t * (35 + t * (-84 + t * (70 - 20 * t))),
};

const opt = (v: number | null | undefined, fallback: number, what: string, i: number) => (v === null || v === undefined ? fallback : finite(v, what, i));

/**
 * @internal
 */
export function cantPiece(c: CantSegment, i: number): CantPiece {
    const shape = SHAPES[c.kind];
    if (!shape) throw new CivilRefusal('unknown-kind', `cant segment kind ${String(c.kind)}`, i);
    const from = finite(c.startDistAlong, 'startDistAlong', i), L = finite(c.horizontalLength, 'horizontalLength', i);
    if (!(L >= 0)) throw new CivilRefusal('bad-input', 'a negative horizontal length', i);
    const l0 = finite(c.startCantLeft, 'startCantLeft', i), r0 = opt(c.startCantRight, l0, 'startCantRight', i);
    const l1 = c.kind === 'CONSTANTCANT' ? l0 : opt(c.endCantLeft, l0, 'endCantLeft', i);
    const r1 = c.kind === 'CONSTANTCANT' ? r0 : opt(c.endCantRight, r0, 'endCantRight', i);
    return { from, length: L, at: (x) => { const s = L > 0 ? shape(Math.min(1, Math.max(0, x / L))) : 0; return { left: l0 + (l1 - l0) * s, right: r0 + (r1 - r0) * s }; } };
}
