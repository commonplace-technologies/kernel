/**
 * A rail pair read into the caller's vectors, for rails in closed form: an
 * arc, an ellipse or a segment (a right cylinder or cone between two
 * circles, an elliptic or slanted cut of one, a plane or a twisted quad
 * between two lines). The same numbers `railPairPoint` / `railPairPartials`
 * give, in the same order of operations, with no new vector: the exact
 * intersection solves read these surfaces millions of times (decision,
 * 2026-11-15: closed-form evaluators, cylinders and cones first).
 * @internal
 */
import { Vector3 } from './linear';
import type { RailCurveValue, RailPairValue } from './RailPairEval';
import type { SurfaceEval } from './CurveSurfaceSolve';

/** A rail read here: an arc, an ellipse or a segment. */
type ClosedFormRail = Extract<RailCurveValue, { type: 'arc' | 'ellipse' | 'segment' }>;

/**
 * Are both rails of `s` in closed form ({@link railPairPointInto} reads them)?
 * @internal
 */
export function isClosedFormRailPair(s: RailPairValue): boolean {
    return isClosedFormRail(s.railA) && isClosedFormRail(s.railB);
}

function isClosedFormRail(c: RailCurveValue): c is ClosedFormRail {
    return c.type === 'arc' || c.type === 'ellipse' || c.type === 'segment';
}

/** `railPoint(c, u)` into `out`. */
function railPointInto(c: ClosedFormRail, u: number, out: Vector3): Vector3 {
    if (c.type === 'arc') {
        const angle = c.startAngle + u * c.sweepAngle;
        return out.set(0, 0, 0)
            .addScaledVector(c.refAxis, Math.cos(angle))
            .addScaledVector(BINORMAL.crossVectors(c.normal, c.refAxis), Math.sin(angle))
            .multiplyScalar(c.radius)
            .add(c.center);
    }
    if (c.type === 'ellipse') {
        const th = c.startAngle + u * c.sweepAngle;
        return out.copy(c.center).addScaledVector(c.axisU, Math.cos(th)).addScaledVector(c.axisV, Math.sin(th));
    }
    return out.lerpVectors(c.a, c.b, u);
}

/** `railDerivative(c, u)` into `out`. */
function railDerivativeInto(c: ClosedFormRail, u: number, out: Vector3): Vector3 {
    if (c.type === 'arc') {
        const angle = c.startAngle + u * c.sweepAngle;
        return out.set(0, 0, 0)
            .addScaledVector(c.refAxis, -Math.sin(angle))
            .addScaledVector(BINORMAL.crossVectors(c.normal, c.refAxis), Math.cos(angle))
            .multiplyScalar(c.radius * c.sweepAngle);
    }
    if (c.type === 'ellipse') {
        const th = c.startAngle + u * c.sweepAngle;
        return out.set(0, 0, 0).addScaledVector(c.axisU, -Math.sin(th)).addScaledVector(c.axisV, Math.cos(th)).multiplyScalar(c.sweepAngle);
    }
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
