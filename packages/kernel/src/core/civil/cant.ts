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
import { civilRefusal, finite } from './refusal';
import { say } from '../messages/say';

/**
 * The kinds of cant transition `IfcAlignmentCantSegment` names.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CantKind = 'CONSTANTCANT' | 'LINEARTRANSITION' | 'HELMERTCURVE' | 'BLOSSCURVE' | 'COSINECURVE' | 'SINECURVE' | 'VIENNESEBEND';

/**
 * `IfcAlignmentCantSegment`'s design parameters, in meters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantSegment {
    /** The kind of cant transition. */
    readonly kind: CantKind;
    /** Where the segment starts, in meters along the alignment. */
    readonly startDistAlong: number;
    /** The segment's length measured along the horizontal layout, in meters. */
    readonly horizontalLength: number;
    /** The height of the left rail or edge at the segment's start, in meters. */
    readonly startCantLeft: number;
    /** Absent: the start value (a constant cant). */
    readonly endCantLeft?: number | null;
    /** Absent: the same as the left (IFC: StartCantRight is optional for a single value). */
    readonly startCantRight?: number | null;
    /** The height of the right rail or edge at the segment's end, in meters. Absent: the start value. */
    readonly endCantRight?: number | null;
}

/**
 * An alignment's cant: the rail head distance and the cant segments.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantInput {
    /** The distance between the rail heads, in meters, which turns a difference in cant into an angle. */
    readonly railHeadDistance: number;
    /** The cant segments, in order. */
    readonly segments: readonly CantSegment[];
}

/**
 * The cant at a point of the alignment: the heights of the left and right rails or edges, and the angle between them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantPoint {
    /** The height of the left rail or edge, in meters. */
    readonly left: number;
    /** The height of the right rail or edge, in meters. */
    readonly right: number;
    /** The cant angle, in degrees: asin((right − left) / railHeadDistance). Positive raises the right side. */
    readonly degrees: number;
    /** The earlier name of `degrees`, in radians, kept until 0.2.0. @deprecated Use `degrees`. */
    readonly angle: number;
}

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
    if (!shape) throw civilRefusal('unknown-kind', say('civil.unknown-kind', { part: 'cant', segment: i, kind: String(c.kind) }), i);
    const from = finite(c.startDistAlong, 'startDistAlong', i), L = finite(c.horizontalLength, 'horizontalLength', i);
    if (!(L >= 0)) throw civilRefusal('bad-input', say('civil.negative-length#horizontal', { segment: i }), i);
    const l0 = finite(c.startCantLeft, 'startCantLeft', i), r0 = opt(c.startCantRight, l0, 'startCantRight', i);
    const l1 = c.kind === 'CONSTANTCANT' ? l0 : opt(c.endCantLeft, l0, 'endCantLeft', i);
    const r1 = c.kind === 'CONSTANTCANT' ? r0 : opt(c.endCantRight, r0, 'endCantRight', i);
    return { from, length: L, at: (x) => { const s = L > 0 ? shape(Math.min(1, Math.max(0, x / L))) : 0; return { left: l0 + (l1 - l0) * s, right: r0 + (r1 - r0) * s }; } };
}
