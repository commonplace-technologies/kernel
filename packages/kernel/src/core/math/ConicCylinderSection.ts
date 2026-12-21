/**
 * ADR-106 Q4 / ADR-107 — a plane's section of a cylinder over a conic that
 * is not a circular one (an elliptic cylinder: an ellipse drawn and
 * pushed; an oblique one) as the ellipse it is, for the plane × face
 * solver (`PlaneFaceIntersection`), which reads circular cylinders and
 * cones in closed form itself. Off first paint.
 * @internal
 */
import type { Vector3 } from './linear';
import type { FaceModel } from './CurveSurfaceIntersection';
import { ellipseFromArc } from './EllipseMath';
import type { PlaneFaceCurve } from './PlaneFaceIntersection';
import { planeSectionEllipse } from './PlaneRailSection';
import { ellipseRecord } from './SphereTorusSection';

const TWO_PI = 2 * Math.PI;
/** Samples of the closed form checked on the plane and on the surface (as `PlaneFaceIntersection`'s). */
const CHECK_SAMPLES = 8;

/**
 * The section of a cylinder over a conic that is not a circular one (an
 * elliptic cylinder: an ellipse drawn and pushed; an oblique one) as the
 * ellipse it is (ADR-106 Q4, ADR-107), for `[ua, ub]`; `null` when the
 * face is no such cylinder (`planeSectionEllipse`), or a sample misses.
 * The section keeps rail A's angle, `φ = A.start + u·A.sweep`, so its
 * `(u, v)` is the ruling's `u` and where the plane meets that ruling.
 * `sec` reads the rail pair's section (`PlaneFaceIntersection.railSection`);
 * `touchesAlong` tells a tangent section.
 * @internal
 */
export function conicCylinderRecord(
    m: FaceModel, cx: { n: Vector3; d: number; tol: number }, ua: number, ub: number, closed: boolean,
    sec: { W: (u: number) => number; vOf: (u: number) => number },
    touchesAlong: (surf: NonNullable<FaceModel['surf']>, n: Vector3, uvAt: (s: number) => [number, number]) => boolean,
): PlaneFaceCurve | null {
    const val = m.railValue;
    if (!val || (val.railA.type !== 'arc' && val.railA.type !== 'ellipse')) return null;
    const ps = planeSectionEllipse(val, cx.n.clone().multiplyScalar(cx.d), cx.n);
    if (ps.kind !== 'ellipse' || ps.surface !== 'cylinder') return null;
    const A = val.railA.type === 'arc' ? ellipseFromArc(val.railA) : val.railA;
    const surf = m.surf!;
    const { center, axisU, axisV } = ps.ellipse;
    const sweep = (ub - ua) * A.sweepAngle;
    const rec = ellipseRecord(center, axisU, axisV, A.startAngle + ua * A.sweepAngle, closed ? Math.sign(sweep) * TWO_PI : sweep, closed, () => [0, 0]);
    const uOf = (s: number) => ua + s * (closed ? Math.sign(ub - ua) : ub - ua);
    rec.uv = (s) => [sec.W(uOf(s)), sec.vOf(uOf(s))];
    for (let i = 0; i <= CHECK_SAMPLES; i++) {
        const s = i / CHECK_SAMPLES;
        const P = rec.point(s);
        const [u, v] = rec.uv(s);
        if (!(Math.abs(cx.n.dot(P) - cx.d) <= cx.tol) || !(surf.point(u, v).distanceTo(P) <= cx.tol)) return null;
    }
    rec.tangent = touchesAlong(surf, cx.n, rec.uv);
    return rec;
}
