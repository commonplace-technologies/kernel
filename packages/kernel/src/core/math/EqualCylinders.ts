/**
 * Two right circular cylinders of one radius whose axes cross: where they
 * meet is two plane ellipses (a Steinmetz pair), in closed form.
 *
 * With unit axes `d₁`, `d₂` through one point `O` and radius `r`, a point
 * `p` is on both when `|p − O|² − ((p − O)·d₁)² = r² = |p − O|² − ((p − O)·d₂)²`,
 * that is `((p − O)·d₁)² = ((p − O)·d₂)²`: `p` lies on one of the two
 * planes through `O` square to `d₁ − d₂` and to `d₁ + d₂`. Each plane cuts
 * either cylinder in an ellipse, and the two ellipses cross at the two
 * points where the cylinders touch. A general trace finds the curve only
 * as a chart that cannot be followed through those two singular points
 * (OCCT `bop*_simple` ZE1, DeepCAD 0051: two blind holes crossing); the
 * planes give the ellipses exactly (ADR-107), each as the plane's section
 * of the first face (`FaceFaceIntersection.solveRails`).
 * @internal
 */
import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import type { RailPairValue } from './RailPairEval';
import { railPoint } from './RailPairScale';
import { TOLERANCES } from './KernelTolerances';

/** A right circular cylinder: a point of its axis, the unit axis, the radius. */
interface Cylinder {
    point: Vector3;
    axis: Vector3;
    radius: number;
}

/** The rail pair as a right circular cylinder (two circles of one radius, one over the other, in step), or null. */
function cylinderOf(s: RailPairValue, tol: number): Cylinder | null {
    const a = s.railA, b = s.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return null;
    const arcA = a as ArcCurve, arcB = b as ArcCurve;
    if (Math.abs(arcA.radius - arcB.radius) > tol) return null;
    const axis = arcA.normal.clone().normalize();
    if (Math.abs(Math.abs(axis.dot(arcB.normal.clone().normalize())) - 1) > TOLERANCES.normalParallelism) return null;
    const off = arcB.center.clone().sub(arcA.center);
    if (off.clone().addScaledVector(axis, -off.dot(axis)).length() > tol) return null;
    // In step: every ruling is the offset between the centers.
    for (const u of [0, 0.25, 0.5, 0.75]) {
        if (railPoint(b, u).sub(railPoint(a, u)).sub(off).length() > tol) return null;
    }
    return { point: arcA.center.clone(), axis, radius: arcA.radius };
}

/**
 * The two planes the curve where two equal right circular cylinders with
 * crossing axes meet lies on (see the module doc), or null when the rail
 * pairs are not such cylinders. `tol` is the solve's distance tolerance.
 * @internal
 */
export function equalCylinderPlanes(
    s1: RailPairValue, s2: RailPairValue, tol: number,
): Array<{ point: Vector3; normal: Vector3 }> | null {
    const c1 = cylinderOf(s1, tol), c2 = cylinderOf(s2, tol);
    if (!c1 || !c2 || Math.abs(c1.radius - c2.radius) > tol) return null;
    const d1 = c1.axis, d2 = c2.axis;
    const cross = new Vector3().crossVectors(d1, d2);
    const sin = cross.length();
    // Parallel axes: coaxial walls or two parallel walls, not this case.
    if (!(sin > TOLERANCES.normalParallelism)) return null;
    // The closest points of the two axes, which must meet.
    const w = c1.point.clone().sub(c2.point);
    const b = d1.dot(d2), d = d1.dot(w), e = d2.dot(w);
    const den = 1 - b * b;
    const t1 = (b * e - d) / den, t2 = (e - b * d) / den;
    const p1 = c1.point.clone().addScaledVector(d1, t1), p2 = c2.point.clone().addScaledVector(d2, t2);
    if (p1.distanceTo(p2) > tol) return null;
    const o = p1.add(p2).multiplyScalar(0.5);
    // The two axes may run either way; the planes are the same.
    return [
        { point: o.clone(), normal: d1.clone().sub(d2).normalize() },
        { point: o.clone(), normal: d1.clone().add(d2).normalize() },
    ];
}
