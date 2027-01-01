/**
 * A rail sampled relative to a point near it. A Bézier rail far from the
 * origin, sampled in world coordinates, comes back rounded to the
 * coordinates' ulp: near a northing of 1e7 that is ~2e-9, and a
 * derivative taken by difference over it reads the rounding as shape (a
 * folded strip's development was refused as twisted, and its pattern
 * strip-approximated, 3e-5 off in area). Its controls
 * less the point are exact to the same ulp, and evaluated there the
 * curve carries the rounding of its own size instead.
 */
import { Vector3 } from '../math/linear';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from '../math/BezierGeneralMath';
import type { HalfEdge } from './HalfEdgeMesh';

/**
 * `he` at `params` as `sample` gives it (the kernel's half-edge sampler),
 * less `origin`: a Bézier edge evaluated on its controls less `origin`,
 * any other edge sampled and then moved. The same points, to the
 * rounding of the edge's own size.
 * @internal
 */
export function sampleLocal(
    he: HalfEdge, params: readonly number[], origin: Vector3, sample: (he: HalfEdge, params: number[]) => Vector3[],
): Vector3[] {
    const c = he.curve;
    const from = he.twin?.vertex.position;
    if (!from || (c.type !== 'bezier-cubic' && c.type !== 'rational-bezier-cubic' && c.type !== 'bezier-general' && c.type !== 'rational-bezier-general')) {
        return sample(he, [...params]).map((p) => p.sub(origin));
    }
    const to = he.vertex.position;
    // The walk's direction, by the rule the sampler uses.
    const p0 = c.controls[0];
    const forward = p0.distanceToSquared(from) <= p0.distanceToSquared(to);
    const controls = c.controls.map((p) => p.clone().sub(origin));
    const at = (t: number): Vector3 => {
        switch (c.type) {
            case 'bezier-cubic': return pointOnBezier({ type: c.type, controls: controls as [Vector3, Vector3, Vector3, Vector3] }, t);
            case 'rational-bezier-cubic': return pointOnRationalBezier({ type: c.type, controls: controls as [Vector3, Vector3, Vector3, Vector3], weights: c.weights }, t);
            case 'bezier-general': return pointOnBezierGeneral({ type: c.type, controls }, t);
            case 'rational-bezier-general': return pointOnRationalBezierGeneral({ type: c.type, controls, weights: c.weights }, t);
        }
    };
    return params.map((u) => (u <= 0 ? from.clone().sub(origin) : u >= 1 ? to.clone().sub(origin) : at(forward ? u : 1 - u)));
}
