/**
 * ADR-134 D5 — a face's cached cylinder or cone (`Face.recognized`) as
 * the analytic surface STEP writes, when the surface the writer would
 * otherwise write lies on it.
 *
 * The check is on the written surface itself: a grid of points of its
 * NURBS form (rational, evaluated by the Cox–de Boor recursion one
 * direction at a time) must lie on the cached surface within the kernel's
 * resolution of its size, or within the export tolerance more when the
 * NURBS form is itself a fit. A face an edit reshaped fails the check and
 * is written as it would have been without the cache.
 * @internal
 */
import { Vector3 } from '@commonplace-technologies/kernel/step-support';
import type { Face } from '@commonplace-technologies/kernel/step-support';
import { recognizedFits, recognizedSense } from '@commonplace-technologies/kernel/step-support';
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { NURBS_DIFFERENCE_STEP } from '@commonplace-technologies/kernel/step-support';
import type { AnalyticSurface, NurbsSurfaceData } from './BrepGeometry';
import { evalNurbs } from './StepNurbs';

/** Grid points per direction the written surface is checked at. */
const CHECK_STEPS = 8;

/** `S(u, v)` of a NURBS surface, `u` and `v` in its knot domain. */
function surfacePoint(s: NurbsSurfaceData, u: number, v: number): Vector3 {
    const q: Vector3[] = [];
    const w: number[] = [];
    for (let i = 0; i < s.rows.length; i++) {
        const wi = s.weights ? s.weights[i] : null;
        q.push(evalNurbs({ degree: s.dv, knots: s.kv, controls: s.rows[i], weights: wi }, v));
        w.push(wi ? evalNurbs({ degree: s.dv, knots: s.kv, controls: wi.map((x) => new Vector3(x, 0, 0)), weights: null }, v).x : 1);
    }
    return evalNurbs({ degree: s.du, knots: s.ku, controls: q, weights: s.weights ? w : null }, u);
}

/** The knot domain of one direction. */
function domain(k: readonly number[], d: number): [number, number] {
    return [k[d], k[k.length - d - 1]];
}

/**
 * The analytic surface to write for `face` in place of `g`, or `null`.
 * `sense` and `mirror` are the writer's: `sense` is whether the face's
 * outward normal is the written NURBS's `S_u × S_v` as the file will see
 * it, after a mirror (`mirror`) turned it.
 * @internal
 */
export function recognizedAnalytic(
    face: Face, g: NurbsSurfaceData & { sense: boolean; fitted: boolean }, mirror: boolean, tolerance: number,
): AnalyticSurface | null {
    const r = face.recognized;
    if (!r) return null;
    const [u0, u1] = domain(g.ku, g.du), [v0, v1] = domain(g.kv, g.dv);
    if (!(u1 > u0) || !(v1 > v0)) return null;
    const pts: Vector3[] = [];
    for (let i = 0; i <= CHECK_STEPS; i++) {
        for (let j = 0; j <= CHECK_STEPS; j++) {
            pts.push(surfacePoint(g, u0 + ((u1 - u0) * i) / CHECK_STEPS, v0 + ((v1 - v0) * j) / CHECK_STEPS));
        }
    }
    let size = 0;
    for (const p of pts) size = Math.max(size, p.distanceTo(pts[0]));
    size = Math.max(size, r.radius);
    if (!recognizedFits(r, pts, RESOLUTION_REL * size + (g.fitted ? tolerance : 0))) return null;
    // The face's outward normal at the middle, from the written surface's own S_u × S_v.
    const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
    const eu = NURBS_DIFFERENCE_STEP * (u1 - u0), ev = NURBS_DIFFERENCE_STEP * (v1 - v0);
    const su = surfacePoint(g, um + eu, vm).sub(surfacePoint(g, um - eu, vm));
    const sv = surfacePoint(g, um, vm + ev).sub(surfacePoint(g, um, vm - ev));
    const n = su.cross(sv);
    if (g.sense === mirror) n.negate();
    const sense = recognizedSense(r, surfacePoint(g, um, vm), n);
    if (sense === null) return null;
    return {
        type: r.type, origin: r.origin.clone(), axis: r.axis.clone(), x: r.x.clone(),
        radius: r.radius, semiAngle: r.semiAngle, sense,
    };
}
