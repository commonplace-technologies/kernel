/**
 * ADR-107 slice 3 — the metric questions Sweep asks of an ellipse path:
 * where a length along it falls, and how tightly it turns. Kept out of
 * `EllipseMath` (first paint) because only Sweep, a lazy chunk, asks them.
 * @internal
 */
import { Vector3 } from './linear';

import type { EllipseCurve } from '../half-edge/EdgeCurve';
import { isAngleInArcSpan } from './ArcMath';
import { ellipseAngle, ellipseLength, ellipsePrincipalForm } from './EllipseMath';
import { ELLIPSE_ARC_LENGTH_INVERSE_REL } from './tolerances/math';
import { hypot3 } from './hypot';
import * as libm from './fdlibm';

const TWO_PI = 2 * Math.PI;

/** `|dP/dθ|` at angle `θ`. */
function speed(e: EllipseCurve, th: number): number {
    const c = libm.cos(th), s = libm.sin(th);
    return hypot3(-s * e.axisU.x + c * e.axisV.x, -s * e.axisU.y + c * e.axisV.y, -s * e.axisU.z + c * e.axisV.z);
}

/**
 * The parameter `t` at which the length from `t = 0` along the curve is
 * `s` (clamped to `[0, length]`): the inverse of {@link ellipseLength},
 * by Newton on `ellipseLength(e, 0, t) − s` (its derivative is the speed
 * `|P′(t)|`), kept inside a bracket that bisection narrows when a step
 * leaves it. For Sweep, which places stations by length along a path.
 * @internal
 */
export function ellipseParameterAtLength(e: EllipseCurve, s: number): number {
    const total = ellipseLength(e);
    if (!(total > 0)) return 0;
    const target = Math.max(0, Math.min(total, s));
    let lo = 0, hi = 1;
    let t = target / total;
    for (let k = 0; k < 60; k++) {
        const f = ellipseLength(e, 0, t) - target;
        if (Math.abs(f) <= ELLIPSE_ARC_LENGTH_INVERSE_REL * total) return t;
        if (f > 0) hi = t; else lo = t;
        const v = speed(e, ellipseAngle(e, t)) * Math.abs(e.sweepAngle);
        let next = v > 0 ? t - f / v : (lo + hi) / 2;
        if (!(next > lo && next < hi)) next = (lo + hi) / 2;
        t = next;
    }
    return t;
}

/**
 * The radius of curvature at angle `θ`: `|P′|³ / |P′ × P″|`, with
 * `P′ = −sin θ·U + cos θ·V` and `P″ = −(P − C)`, so `|P′ × P″| = |U × V|`.
 * `b²/a` at the ends of the major axis, `a²/b` at the ends of the minor.
 * @internal
 */
function ellipseRadiusOfCurvature(e: EllipseCurve, th: number): number {
    const sp = speed(e, th);
    const cross = new Vector3().crossVectors(e.axisU, e.axisV).length();
    return cross > 0 ? (sp * sp * sp) / cross : Infinity;
}

/**
 * The smallest radius of curvature over the curve's sweep: `b²/a` when an
 * end of the major axis is in it, else the smaller at the two ends (the
 * radius is monotone between the ends of the principal axes).
 * @internal
 */
export function ellipseMinRadiusOfCurvature(e: EllipseCurve): number {
    const { phi } = ellipsePrincipalForm(e);
    const full = Math.abs(e.sweepAngle) >= TWO_PI;
    let best = Math.min(ellipseRadiusOfCurvature(e, e.startAngle), ellipseRadiusOfCurvature(e, e.startAngle + e.sweepAngle));
    for (const th of [phi, phi + Math.PI]) {
        if (full || isAngleInArcSpan(th, e.startAngle, e.sweepAngle)) best = Math.min(best, ellipseRadiusOfCurvature(e, th));
    }
    return best;
}

