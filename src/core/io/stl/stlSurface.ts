/**
 * The surfaces an STL region is fitted with: the plane, sphere, cylinder,
 * cone and torus, the surfaces of a STEP file's elementary geometry. Each
 * has a signed distance (positive on the side its natural normal points
 * to: up a plane's normal, away from the axis or center otherwise), the
 * unit normal there, and the nearest point on it.
 *
 * A cone is the one nappe its axis runs into from the apex: a point is
 * measured against the generator in its own meridian half-plane.
 * @internal
 */
import { add, cross, dot, len, perpendicular, reject, scale, sub, unit, type V3 } from './stlMath';
import { hypot2 } from '../../math/hypot';

/** @internal */
export type FitSurface =
    | { type: 'plane'; origin: V3; normal: V3 }
    | { type: 'sphere'; center: V3; radius: number }
    | { type: 'cylinder'; origin: V3; axis: V3; radius: number }
    /** `axis` runs from the apex into the nappe; `semiAngle` in (0, π/2). */
    | { type: 'cone'; apex: V3; axis: V3; semiAngle: number }
    | { type: 'torus'; center: V3; axis: V3; major: number; minor: number };

/** @internal */
export type FitSurfaceType = FitSurface['type'];

/**

 * The distance of `p` from `s`, signed by the side `s`'s normal points to.

 * @internal

 */
export function signedDistance(s: FitSurface, p: V3): number {
    switch (s.type) {
        case 'plane': return dot(sub(p, s.origin), s.normal);
        case 'sphere': return len(sub(p, s.center)) - s.radius;
        case 'cylinder': return len(reject(sub(p, s.origin), s.axis)) - s.radius;
        case 'cone': {
            const q = sub(p, s.apex), h = dot(q, s.axis), rho = len(reject(q, s.axis));
            return rho * Math.cos(s.semiAngle) - h * Math.sin(s.semiAngle);
        }
        case 'torus': {
            const q = sub(p, s.center), h = dot(q, s.axis), rho = len(reject(q, s.axis));
            return hypot2(rho - s.major, h) - s.minor;
        }
    }
}

/**

 * The unit normal of `s` at (or nearest to) `p`.

 * @internal

 */
export function surfaceNormal(s: FitSurface, p: V3): V3 {
    switch (s.type) {
        case 'plane': return s.normal;
        case 'sphere': return unit(sub(p, s.center));
        case 'cylinder': return radial(sub(p, s.origin), s.axis);
        case 'cone': {
            const e = radial(sub(p, s.apex), s.axis);
            return add(scale(e, Math.cos(s.semiAngle)), scale(s.axis, -Math.sin(s.semiAngle)));
        }
        case 'torus': {
            const q = sub(p, s.center), e = radial(q, s.axis);
            const tube = add(s.center, scale(e, s.major));
            return unit(sub(p, tube));
        }
    }
}

/** The unit direction of `q` square to unit `axis` (any square direction when `q` is on the axis). */
function radial(q: V3, axis: V3): V3 {
    const r = reject(q, axis);
    return len(r) > 0 ? unit(r) : perpendicular(axis);
}

/**

 * The point of `s` nearest `p`.

 * @internal

 */
export function projectOnto(s: FitSurface, p: V3): V3 {
    return sub(p, scale(surfaceNormal(s, p), signedDistance(s, p)));
}

/**

 * The surface's axis (a plane's normal; a sphere has none).

 * @internal

 */
export function axisOf(s: FitSurface): V3 | null {
    switch (s.type) {
        case 'plane': return s.normal;
        case 'sphere': return null;
        default: return s.axis;
    }
}

/**

 * A point on the axis (a plane's origin, a sphere's center).

 * @internal

 */
export function centerOf(s: FitSurface): V3 {
    switch (s.type) {
        case 'plane': return s.origin;
        case 'sphere': return s.center;
        case 'cylinder': return s.origin;
        case 'cone': return s.apex;
        case 'torus': return s.center;
    }
}

/**

 * Whether `a` and `b` are the same surface to within `tol` at the size `size` (used to join regions).

 * @internal

 */
export function sameSurface(a: FitSurface, b: FitSurface, tol: number, size: number): boolean {
    if (a.type !== b.type) return false;
    const angTol = tol / size;
    const parallel = (u: V3, v: V3) => len(cross(u, v)) <= angTol;
    switch (a.type) {
        case 'plane': { const B = b as typeof a; return parallel(a.normal, B.normal) && dot(a.normal, B.normal) > 0 && Math.abs(dot(sub(B.origin, a.origin), a.normal)) <= tol; }
        case 'sphere': { const B = b as typeof a; return len(sub(a.center, B.center)) <= tol && Math.abs(a.radius - B.radius) <= tol; }
        case 'cylinder': { const B = b as typeof a; return parallel(a.axis, B.axis) && len(reject(sub(B.origin, a.origin), a.axis)) <= tol && Math.abs(a.radius - B.radius) <= tol; }
        case 'cone': { const B = b as typeof a; return parallel(a.axis, B.axis) && dot(a.axis, B.axis) > 0 && len(sub(a.apex, B.apex)) <= tol && Math.abs(a.semiAngle - B.semiAngle) <= angTol; }
        case 'torus': { const B = b as typeof a; return parallel(a.axis, B.axis) && len(sub(a.center, B.center)) <= tol && Math.abs(a.major - B.major) <= tol && Math.abs(a.minor - B.minor) <= tol; }
    }
}
