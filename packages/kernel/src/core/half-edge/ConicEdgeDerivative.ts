/**
 * The exact first derivative of a conic edge (an arc or an ellipse,
 * ADR-107) with respect to the half-edge's own parameter `u`, for the
 * boundary and rail integrals in `FaceArea.ts`.
 *
 * Those integrals took the derivative by a central finite difference of
 * the edge's points. On a conic with a tiny sweep that difference is
 * mostly rounding: a plane 1e-7 rad off a cylinder's axis cuts it in an
 * ellipse 1.5e7 across whose edge sweeps 9e-11 rad. Its angle
 * `startAngle + t·sweepAngle` moves by one unit in the last place every
 * 1.2e-6 of `t`, so the points step along the edge in a staircase, and a
 * difference over `h ≈ 7.6e-6` read the speed 0.79 to 1.12 times its
 * value. A flat face bounded by that edge measured 2% of its area wrong
 * (fuzz hunt bucket d51db0e2ea). The derivative of the closed form,
 * `sweepAngle · (−sin θ·U + cos θ·V)`, has no such cancellation.
 */
import { Vector3 } from '../math/linear';
import { ellipseDerivative } from '../math/EllipseMath';
import { conicWalksForward } from './EdgeTessellation';
import type { ArcCurve } from './EdgeCurve';
import type { HalfEdge } from './HalfEdgeMesh';
import * as libm from '../math/fdlibm';

/** `dP/dt` of `arc` at `t`: `sweepAngle · r · (−sin θ·X + cos θ·Y)`, `X` the reference axis and `Y = n × X`. */
function arcDerivative(arc: ArcCurve, t: number): Vector3 {
    const th = arc.startAngle + t * arc.sweepAngle;
    const y = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return new Vector3()
        .addScaledVector(arc.refAxis, -libm.sin(th))
        .addScaledVector(y, libm.cos(th))
        .multiplyScalar(arc.sweepAngle * arc.radius);
}

/**
 * `dP/du` at each of `params` along `he`, `u` running from its origin
 * vertex to its destination as `sampleHalfEdgeAtParameters` walks it;
 * `null` unless `he` is an arc or an ellipse with both ends.
 * @internal
 */
export function conicEdgeDerivatives(he: HalfEdge, params: readonly number[]): Vector3[] | null {
    const c = he.curve;
    if (c.type !== 'arc' && c.type !== 'ellipse') return null;
    const origin = he.twin?.vertex.position;
    if (!origin) return null;
    const forward = conicWalksForward(he, c, origin, he.vertex.position);
    return params.map((u) => {
        const t = forward ? u : 1 - u;
        const d = c.type === 'arc' ? arcDerivative(c, t) : ellipseDerivative(c, t);
        return forward ? d : d.negate();
    });
}
