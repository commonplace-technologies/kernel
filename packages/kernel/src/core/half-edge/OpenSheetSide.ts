/**
 * Which side of an open sheet a point lies on. A sheet encloses nothing, so
 * the ray-parity test of a closed solid (`ExactSolidClassify`) has no
 * answer there. Beside the sheet there is one all the same: the first face
 * a ray from the point meets is seen from its front or from behind, and
 * behind is where the sheet's material would be. Rays past the sheet's open
 * ends can disagree, so the nearest first meeting decides. The exact Boolean
 * reads a push's slab against an open sheet by it (`PrepareExactOptions.openA`).
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import { cachedFaceModel } from '../math/FaceModelCache';
import { TOLERANCES } from '../math/KernelTolerances';
import { faceModel, intersectCurveFace, type CurveSolveMemo } from '../math/CurveSurfaceIntersection';
import { CLASSIFY_DIRECTIONS, rayHitsBox, shellBoundaryTest, type ClassifyPointOptions, type SolidClassification } from './ExactSolidClassify';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { shapeSpan } from './BooleanScale';
import { frontNormalNear } from './RadialAngles';

/** The rays a point is read by: the closed test's directions, each way. */
const DIRECTIONS: readonly Vector3[] = CLASSIFY_DIRECTIONS.flatMap((d) => [d, d.clone().negate()]);

/**
 * A classifier of points against the open sheet `mesh`, which stands still
 * while it is held: `'on'` within the tolerance of a face, else `'in'` behind
 * the nearest face a ray meets and `'out'` in front of it. Refuses where no
 * ray meets the sheet cleanly. Never throws.
 * @internal
 */
export function sheetClassifier(mesh: HalfEdgeMesh, opts: ClassifyPointOptions = {}, keepUncached = false): (point: Vector3) => SolidClassification {
    const tol = opts.tol ?? TOLERANCES.solidClassifyRel * Math.min(shapeSpan([mesh]) || Infinity, opts.scaleCap ?? Infinity);
    const boundary = shellBoundaryTest(mesh, { tol }, keepUncached);
    if (typeof boundary === 'string') return () => ({ kind: 'refused', reason: 'face-unresolved', message: boundary });
    const ctx = { faces: mesh.faces };
    return (point) => {
        if (boundary.on(point)) return { kind: 'classified', side: 'on', rays: 0, direction: null, crossings: 0 };
        try {
            let near: { t: number; face: Face; at: Vector3; dir: Vector3 } | null = null;
            for (const direction of DIRECTIONS) {
                const memo: CurveSolveMemo = new Map();
                for (const face of mesh.faces.values()) {
                    const model = cachedFaceModel(face, ctx, faceModel, keepUncached);
                    if (typeof model === 'string') return { kind: 'refused', reason: 'face-unresolved', message: model };
                    if (!rayHitsBox(model.bounds, point, direction, tol)) continue;
                    const met = intersectCurveFace({ type: 'ray', origin: point, direction }, face, ctx, model, memo);
                    if (met.kind === 'refused') continue;
                    for (const p of met.points) if (p.inside && !p.tangent && !(near && near.t <= p.t)) near = { t: p.t, face, at: p.point, dir: direction };
                }
            }
            const front = near && frontNormalNear(mesh, near.face, near.at);
            if (near && front) return { kind: 'classified', side: front.dot(near.dir) > 0 ? 'in' : 'out', rays: DIRECTIONS.length, direction: near.dir, crossings: 1 };
        } catch (e) {
            return { kind: 'refused', reason: 'face-unresolved', message: e instanceof Error ? e.message : String(e) };
        }
        return { kind: 'refused', reason: 'no-clean-ray', message: /* internal */ 'No ray from the point meets the sheet.' };
    };
}
