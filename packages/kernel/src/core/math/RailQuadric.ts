/**
 * Reads a rail pair as a right circular cylinder or cone when it is one:
 * two coaxial arcs, or an arc and a point on its axis (a pointed cone).
 */
import type { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import type { RailPairValue } from './RailPairSurface';
import { classifyDevelopmentCached } from './RuledDevelopment';
import { TOLERANCES } from './KernelTolerances';
import type { QuadricOfRevolution } from './CurveSurfaceSolve';

const INCIDENCE_REL = TOLERANCES.railSurfaceIncidenceRel;

/**
 * A rail pair that is a right circular cylinder or cone (certified by `classifyDevelopment`).
 * @internal
 */
export function quadricOf(rails: RailPairValue, scale: number): QuadricOfRevolution | null {
    const A = rails.railA, B = rails.railB;
    if (A.type === 'arc' && B.type === 'segment') return pointedConeOf(A, B, scale);
    if (A.type !== 'arc' || B.type !== 'arc') return null;
    const c = classifyDevelopmentCached({ railA: { kind: 'arc', arc: A }, railB: { kind: 'arc', arc: B } });
    if (!c.ok) return null;
    let axis = A.normal.clone().normalize();
    let height = B.center.clone().sub(A.center).dot(axis);
    if (height < 0) { axis = axis.negate(); height = -height; }
    if (!(height > INCIDENCE_REL * scale)) return null;
    return { base: A.center.clone(), axis, r0: A.radius, k: (B.radius - A.radius) / height, height };
}

/**
 * A rail pair from an arc to a single point on the arc's axis, off its
 * plane (Revolve's pointed cone, stored `trimmed-rail`): a right circular
 * cone whose radius falls to zero at the apex.
 */
function pointedConeOf(A: ArcCurve, B: { a: Vector3; b: Vector3 }, scale: number): QuadricOfRevolution | null {
    const tol = INCIDENCE_REL * scale;
    if (!(B.a.distanceTo(B.b) <= tol) || !(A.radius > tol)) return null;
    let axis = A.normal.clone().normalize();
    const w = B.a.clone().sub(A.center);
    let height = w.dot(axis);
    if (!(w.addScaledVector(axis, -height).length() <= tol)) return null;
    if (height < 0) { axis = axis.negate(); height = -height; }
    if (!(height > tol)) return null;
    return { base: A.center.clone(), axis, r0: A.radius, k: -A.radius / height, height };
}
