/**
 * Deep copies of the directrix curves a tangent-developable face stores
 * (`CurvedSurfaceBuilders.ts`), split out to keep that file under its
 * size entry.
 */
import type { RationalBezierCubic } from './EdgeCurve';
import type { NurbsCurveCubic } from '../math/NurbsMath';

/**
 * Deep-copy a rational cubic Bezier so the face's stored directrix is
 * immune to caller-side mutation. Mirrors the cubic Bezier snapshot
 * pattern used by `makeTangentDevelopableFaceBezier`.
 * @internal
 */
export function cloneRationalBezierCubic(curve: RationalBezierCubic): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
        weights: [
            curve.weights[0],
            curve.weights[1],
            curve.weights[2],
            curve.weights[3],
        ],
    };
}

/**
 * Deep-copy a cubic NURBS curve so the face's stored directrix is
 * immune to caller-side mutation. Mirrors `cloneRationalBezierCubic`
 * but for the variable-length controls + weights + knots arrays.
 * @internal
 */
export function cloneNurbsCubic(curve: NurbsCurveCubic): NurbsCurveCubic {
    return {
        degree: 3,
        controls: curve.controls.map((c) => c.clone()),
        weights: [...curve.weights],
        knots: [...curve.knots],
    };
}
