import { Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { bezierTangentAt, pointOnBezier, LANG_ROSCHEL_MIN_RULING, LANG_ROSCHEL_TOLERANCE } from './BezierMath';
import { rulingTwistRatio } from './RulingTwist';
import * as libm from './fdlibm';

/**
 * ADR-032 §7.2 — the residual the Developable Brush shows while rail B is
 * drawn.
 *
 * A ruled surface `S(u, v) = (1 − v)·A(u) + v·B(u)` is developable exactly
 * when, at every `u`, the ruling `r = B(u) − A(u)` and the two rail tangents
 * `A'(u)`, `B'(u)` are coplanar: `det(r, A', B') = 0` (the tangent plane is
 * constant along the ruling). {@link rulingResidual} is that determinant on
 * unit vectors, `|r̂ · (Â' × B̂')|` — the sine-like measure of how far the
 * tangent plane turns along the ruling, 0 on a developable ruling and at
 * most 1.
 *
 * The commit decides on the control points (`isLangRoschelDevelopable`):
 * the ladder (every control quad planar) and no ruling twist (the
 * Bernstein coefficients of `det(B − A, A', B')`, `rulingTwistRatio`).
 * The ladder alone is not sufficient (rulings can twist with every quad
 * planar) and its middle quad is not necessary, so the preview reports
 * both: the pointwise residual colors each ruling, and
 * {@link isDevelopableRailPair} gives the verdict the commit will reach.
 * @internal
 */

/**
 * `|r̂ · (Â' × B̂')|` at parameter `u`, both rails read at the same `u`
 * (the correspondence the brush's rulings use). 0 where the ruling or a
 * tangent is degenerate: the condition is vacuous there, and a degenerate
 * point is not the residual's to flag.
 * @internal
 */
export function rulingResidual(railA: BezierCurve, railB: BezierCurve, u: number): number {
    const r = new Vector3().subVectors(pointOnBezier(railB, u), pointOnBezier(railA, u));
    const rLen = r.length();
    if (rLen < LANG_ROSCHEL_MIN_RULING) return 0;
    const ta = bezierTangentAt(railA, u);
    const tb = bezierTangentAt(railB, u);
    if (ta.lengthSq() === 0 || tb.lengthSq() === 0) return 0;
    return Math.min(1, Math.abs(r.divideScalar(rLen).dot(ta.cross(tb))));
}

/**
 * The three Lang–Röschel ladder ratios `|e_j · (d_j × d_{j+1})| /
 * (|e_j|·|d_j|·|d_{j+1}|)` of a non-rational cubic pair — the quantity
 * `isLangRoschelDevelopable` tests rung by rung — or `null` when a control
 * ruling `d_j` is degenerate (the commit refuses the developable kind then
 * too).
 * @internal
 */
export function ladderRatios(railA: BezierCurve, railB: BezierCurve): [number, number, number] | null {
    const A = railA.controls;
    const B = railB.controls;
    const out: [number, number, number] = [0, 0, 0];
    for (let j = 0; j < 3; j++) {
        const e = new Vector3().subVectors(A[j + 1], A[j]);
        const dj = new Vector3().subVectors(B[j], A[j]);
        const djp1 = new Vector3().subVectors(B[j + 1], A[j + 1]);
        const dMag = dj.length();
        const dp1Mag = djp1.length();
        if (dMag < LANG_ROSCHEL_MIN_RULING || dp1Mag < LANG_ROSCHEL_MIN_RULING) return null;
        const denom = e.length() * dMag * dp1Mag;
        out[j] = denom < LANG_ROSCHEL_MIN_RULING ? 0 : Math.abs(e.dot(dj.cross(djp1))) / denom;
    }
    return out;
}

/**
 * The commit's verdict on a non-rational cubic pair, without half-edges:
 * every ladder ratio and the ruling twist within `LANG_ROSCHEL_TOLERANCE`
 * (what `isLangRoschelDevelopable` decides for the same curves).
 * @internal
 */
export function isDevelopableRailPair(railA: BezierCurve, railB: BezierCurve): boolean {
    const ladder = ladderRatios(railA, railB);
    if (ladder === null || Math.max(...ladder) > LANG_ROSCHEL_TOLERANCE) return false;
    return rulingTwistRatio(railA.controls, railB.controls) <= LANG_ROSCHEL_TOLERANCE;
}

/**
 * One sampled ruling of the preview: its two ends and its residual.
 * @internal
 */
export interface ResidualRuling {
    readonly a: Vector3;
    readonly b: Vector3;
    readonly residual: number;
}

/**
 * The brush's live read of a rail pair: `samples + 1` rulings at `u = i /
 * samples`, and whether the commit would make a `developable-bezier` face
 * ({@link isDevelopableRailPair}).
 * @internal
 */
export interface BrushResidual {
    readonly rulings: readonly ResidualRuling[];
    readonly developable: boolean;
    readonly worstLadderRatio: number;
}

/** @internal */
export function brushResidual(railA: BezierCurve, railB: BezierCurve, samples: number): BrushResidual {
    const rulings: ResidualRuling[] = [];
    for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        rulings.push({ a: pointOnBezier(railA, u), b: pointOnBezier(railB, u), residual: rulingResidual(railA, railB, u) });
    }
    const ladder = ladderRatios(railA, railB);
    const worst = ladder ? Math.max(...ladder) : Infinity;
    return { rulings, developable: isDevelopableRailPair(railA, railB), worstLadderRatio: worst };
}

/**
 * Where a residual lands on the sequential ramp: 0 at or below the
 * Lang–Röschel tolerance, 1 at `RESIDUAL_RAMP_TOP` and past it, log-scaled
 * between, so a pair a hair off developable already reads as off.
 * @internal
 */
export const RESIDUAL_RAMP_TOP = 0.1;

/** @internal */
export function residualRampPosition(residual: number): number {
    if (!(residual > LANG_ROSCHEL_TOLERANCE)) return 0;
    const lo = libm.log10(LANG_ROSCHEL_TOLERANCE);
    const hi = libm.log10(RESIDUAL_RAMP_TOP);
    return Math.min(1, (libm.log10(residual) - lo) / (hi - lo));
}
