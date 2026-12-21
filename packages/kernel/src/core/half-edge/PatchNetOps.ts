import { Vector3 } from '../math/linear';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';

/*
 * ADR-028 R4 — small operations on a revolved patch's net, shared by the
 * Revolve builders and the Offset plane-move. Kept out of
 * `RationalBezierSurfaceMath.ts`, which is on first paint.
 */

/**
 * The unit front normal `S_u × S_v` of a patch at the middle of its domain,
 * by central differences (the middle of a revolved patch is never a pole).
 * @internal
 */
export function patchMidNormal(s: RationalBezierBicubicPatchFaceSurface): Vector3 {
    const p = { type: 'rational-bezier-bicubic' as const, controls: s.controls, weights: s.weights };
    const h = 0.25;
    const su = pointOnRationalBezierBicubic(p, 0.5 + h, 0.5).sub(pointOnRationalBezierBicubic(p, 0.5 - h, 0.5));
    const sv = pointOnRationalBezierBicubic(p, 0.5, 0.5 + h).sub(pointOnRationalBezierBicubic(p, 0.5, 0.5 - h));
    return su.cross(sv).normalize();
}

/**
 * The same patch with `u` reversed: it faces the other way.
 * @internal
 */
export function reversePatchU(s: RationalBezierBicubicPatchFaceSurface): RationalBezierBicubicPatchFaceSurface {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(s.controls[(3 - i) * 4 + j]);
            weights.push(s.weights[(3 - i) * 4 + j]);
        }
    }
    return { kind: 'rational-bezier-bicubic-patch', controls, weights };
}
