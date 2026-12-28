/**
 * ADR-106 Q4 — an ellipse edge of a `trimmed-rail` face's outline, read
 * again on the face's offset surface (split out of `TrimmedRailOffset.ts`).
 */
import { Vector3 } from '../math/linear';
import * as libm from '../math/fdlibm';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import type { RailPairValue } from '../math/RailPairSurface';
import { pointOnEllipse, pointToEllipseAngle } from '../math/EllipseMath';
import { planeSectionEllipse } from '../math/PlaneRailSection';

/**
 * The ellipse edge as the rig holds it: its curve now, the plane it lies
 * in, and whether it is a whole turn.
 * @internal
 */
export interface SectionEllipse {
    curve: EllipseCurve;
    plane: { point: Vector3; normal: Vector3 };
    closed: boolean;
}

/**
 * ADR-106 Q4 — the section of `rails` by `el`'s plane, from `start` to
 * `end`, walked the way `el.curve` walks now: its semi-diameters turned so
 * their plane normal `U × V` points as the old one did (which half of a
 * self-loop walks it forward is read off that normal), its sweep the same
 * sign. `null` when the section is not an ellipse or misses an end.
 * @internal
 */
export function sectionEllipseBetween(
    rails: RailPairValue, el: SectionEllipse, start: Vector3, end: Vector3, tol: number,
): EllipseCurve | null {
    const sec = planeSectionEllipse(rails, el.plane.point, el.plane.normal);
    if (sec.kind !== 'ellipse') return null;
    const { center, axisU } = sec.ellipse;
    let axisV = sec.ellipse.axisV;
    const was = new Vector3().crossVectors(el.curve.axisU, el.curve.axisV);
    if (new Vector3().crossVectors(axisU, axisV).dot(was) < 0) axisV = axisV.clone().negate();
    const full: EllipseCurve = { type: 'ellipse', center, axisU, axisV, startAngle: 0, sweepAngle: 2 * Math.PI };
    const th0 = pointToEllipseAngle(full, start);
    const sign = Math.sign(el.curve.sweepAngle) || 1;
    let sweep: number;
    if (el.closed) {
        sweep = sign * 2 * Math.PI;
    } else {
        let d = pointToEllipseAngle(full, end) - th0;
        d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        sweep = sign > 0 ? d : d - 2 * Math.PI;
    }
    const c: EllipseCurve = { ...full, startAngle: th0, sweepAngle: sweep };
    if (pointOnEllipse(c, 0).distanceTo(start) > tol || pointOnEllipse(c, 1).distanceTo(end) > tol) return null;
    return c;
}

/**
 * The arc of the offset surface between its ends' new places `pa` and
 * `pb`, from `section` (the rail-parallel circle through `pa`), or `null`
 * when `pb` is not on it within `100 · tol`. Where the flat face the arc
 * lies in stands a hair off square to the wall's axis, the rail's circle
 * misses `pb` by up to the tilt times the diameter: the arc is then the
 * one in that face's plane (`normal`), about the axis's point in it, the
 * same way round. The plane's true section is an ellipse whose axes differ
 * by a factor `1/cos θ`, which at such a tilt is a circle to rounding.
 * @internal
 */
export function sectionArcTo(section: ArcCurve, normal: Vector3, pa: Vector3, pb: Vector3, tol: number): ArcCurve | null {
    if (pointOnArc(section, 1).distanceTo(pb) <= tol) return section;
    const n = normal.clone().normalize();
    const along = section.normal.dot(n);
    if (Math.abs(along) <= 0.5) return null;
    const center = section.center.clone().addScaledVector(section.normal, pa.clone().sub(section.center).dot(n) / along);
    const ra = pa.clone().sub(center), rb = pb.clone().sub(center);
    const refAxis = ra.clone().normalize();
    const turn = Math.sign(section.sweepAngle) * Math.sign(along);
    // Signed angle from `pa` to `pb` about `n`, taken the section's way round.
    let sweep = libm.atan2(n.dot(ra.clone().cross(rb)), ra.dot(rb));
    if (turn > 0 && sweep < 0) sweep += 2 * Math.PI;
    if (turn < 0 && sweep > 0) sweep -= 2 * Math.PI;
    const arc: ArcCurve = { ...section, center, normal: n, refAxis, radius: ra.length(), startAngle: 0, sweepAngle: sweep };
    return pointOnArc(arc, 1).distanceTo(pb) <= 100 * tol ? arc : null;
}
