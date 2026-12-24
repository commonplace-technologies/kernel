/**
 * A rail pair read into the caller's vectors, for rails in closed form (an
 * arc, an ellipse or a segment: a right cylinder or cone between two
 * circles, an elliptic or slanted cut of one, a plane or a twisted quad
 * between two lines) and for rational cubic Bézier rails (a revolved or
 * swept face's rails). The same numbers `railPairPoint` / `railPairPartials`
 * give, in the same order of operations, with no new vector for a point:
 * the exact intersection solves read these surfaces millions of times
 * (decision, 2026-11-15: closed-form evaluators, cylinders and cones
 * first). A rational rail's derivative is `railDerivative`'s, copied.
 * @internal
 */
import { Vector3 } from './linear';
import { railDerivative, type RailCurveValue, type RailPairValue } from './RailPairEval';
import { pointOnRationalBezierInto } from './RationalBezierMath';
import type { SurfaceEval } from './CurveSurfaceSolve';
import * as libm from './fdlibm';

/** A rail read here: an arc, an ellipse, a segment or a rational cubic Bézier. */
type ClosedFormRail = Extract<RailCurveValue, { type: 'arc' | 'ellipse' | 'segment' | 'rational-bezier-cubic' }>;

/**
 * Are both rails of `s` ones {@link railPairPointInto} reads?
 * @internal
 */
export function isClosedFormRailPair(s: RailPairValue): boolean {
    return isClosedFormRail(s.railA) && isClosedFormRail(s.railB);
}

function isClosedFormRail(c: RailCurveValue): c is ClosedFormRail {
    return c.type === 'arc' || c.type === 'ellipse' || c.type === 'segment' || c.type === 'rational-bezier-cubic';
}

/** `railPoint(c, u)` into `out`. */
function railPointInto(c: ClosedFormRail, u: number, out: Vector3): Vector3 {
    if (c.type === 'arc') {
        const sc = libm.sinCos(c.startAngle + u * c.sweepAngle), sn = sc[0], cs = sc[1];
        return out.set(0, 0, 0)
            .addScaledVector(c.refAxis, cs)
            .addScaledVector(BINORMAL.crossVectors(c.normal, c.refAxis), sn)
            .multiplyScalar(c.radius)
            .add(c.center);
    }
    if (c.type === 'ellipse') {
        const sc = libm.sinCos(c.startAngle + u * c.sweepAngle), sn = sc[0], cs = sc[1];
        return out.copy(c.center).addScaledVector(c.axisU, cs).addScaledVector(c.axisV, sn);
    }
    if (c.type === 'rational-bezier-cubic') return pointOnRationalBezierInto(c, u, out);
    return out.lerpVectors(c.a, c.b, u);
}

/** `railDerivative(c, u)` into `out`. */
function railDerivativeInto(c: ClosedFormRail, u: number, out: Vector3): Vector3 {
    if (c.type === 'arc') {
        const sc = libm.sinCos(c.startAngle + u * c.sweepAngle), sn = sc[0], cs = sc[1];
        return out.set(0, 0, 0)
            .addScaledVector(c.refAxis, -sn)
            .addScaledVector(BINORMAL.crossVectors(c.normal, c.refAxis), cs)
            .multiplyScalar(c.radius * c.sweepAngle);
    }
    if (c.type === 'ellipse') {
        const sc = libm.sinCos(c.startAngle + u * c.sweepAngle), sn = sc[0], cs = sc[1];
        return out.set(0, 0, 0).addScaledVector(c.axisU, -sn).addScaledVector(c.axisV, cs).multiplyScalar(c.sweepAngle);
    }
    if (c.type === 'rational-bezier-cubic') return out.copy(railDerivative(c, u));
    return out.subVectors(c.b, c.a);
}

const BINORMAL = new Vector3();
const FAR = new Vector3();

/**
 * `railPairPoint(s, u, v)` into `out`; both rails in closed form
 * ({@link isClosedFormRailPair}).
 * @internal
 */
export function railPairPointInto(s: RailPairValue, u: number, v: number, out: Vector3): Vector3 {
    railPointInto(s.railA as ClosedFormRail, u, out);
    railPointInto(s.railB as ClosedFormRail, u, FAR);
    return out.multiplyScalar(1 - v).addScaledVector(FAR, v);
}

/**
 * `railPairPartials(s, u, v)` into `su` and `sv`; both rails in closed
 * form ({@link isClosedFormRailPair}).
 * @internal
 */
export function railPairPartialsInto(s: RailPairValue, u: number, v: number, su: Vector3, sv: Vector3): void {
    const a = s.railA as ClosedFormRail, b = s.railB as ClosedFormRail;
    railDerivativeInto(a, u, su).multiplyScalar(1 - v).addScaledVector(railDerivativeInto(b, u, FAR), v);
    railPointInto(b, u, sv).sub(railPointInto(a, u, FAR));
}

/**
 * `pointInto` and `partialsInto` for a {@link SurfaceEval} of `s` when both
 * its rails are in closed form ({@link isClosedFormRailPair}), else none.
 * @internal
 */
export function closedFormReadsInto(s: RailPairValue): Pick<SurfaceEval, 'pointInto' | 'partialsInto'> {
    if (!isClosedFormRailPair(s)) return {};
    return {
        pointInto: (u, v, out) => railPairPointInto(s, u, v, out),
        partialsInto: (u, v, su, sv) => railPairPartialsInto(s, u, v, su, sv),
    };
}
