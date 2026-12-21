/**
 * The lazy half of the pick contract (`KernelPick.ts`): the exact solves
 * a snap reads, by pick and id. Where two curves cross (ADR-108 K1, with
 * the host a surface trim lives on), where a curve meets a face inside
 * its trim (K2), the plane a face has where a ray meets it, and the
 * polyline an edge is drawn along.
 *
 * Off first paint: the host snapping code's exact-snaps chunk is the only
 * reader, and it loads with that chunk. A seam module, so the snap code
 * imports it; what it reads behind the pick stays here.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { edgeDrawPolyline } from './CurvedEdgeGeometry';
import { hasRails } from './FaceSurface';
import { meshOfPick } from './PickMesh';
import { intersectCurves, type CurveIntersectionResult, type CurveRef } from '../math/CurveIntersection';
import {
    curveInputOfHalfEdge,
    faceModel,
    intersectCurveFace,
    type CurveFaceInput,
    type CurveFaceIntersection,
} from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { APPROXIMATION_REL, TINY, UNIT_ZERO_SQ } from '../math/tolerances/basis';
import type { KernelPick } from './KernelPick';
import { deviationOf } from './RenderDeviation';

export type { CurveFaceInput, CurveFaceIntersection } from '../math/CurveSurfaceIntersection';
export type { CurveIntersectionResult, CurveRef } from '../math/CurveIntersection';

/**
 * The deviation an edge is drawn (and its box padded) within: its own
 * render deviation (`RenderDeviation.deviationOf`); 0 for an unknown id.
 * @internal
 */
export function edgeDrawDeviation(pick: KernelPick, halfId: string): number {
    const h = half(pick, halfId);
    return h ? deviationOf(h) : 0;
}

// The tolerance a drawing commit welds with: a point this close to a
// vertex is that vertex. Re-exported, not wrapped: the exact snaps read
// it once per face of the mesh.
export { activeWeldTolerance as weldTolerance } from './Cutter';

function half(pick: KernelPick, halfId: string): HalfEdge | null {
    return meshOfPick(pick)?.halfEdges.get(halfId) ?? null;
}

function faceOf(pick: KernelPick, faceId: string): Face | null {
    return meshOfPick(pick)?.faces.get(faceId) ?? null;
}

/**
 * The polyline an edge is drawn, picked and indexed along, start to end
 * (two points for a line). Empty for an unknown id.
 * @internal
 */
export function edgeDrawPoints(pick: KernelPick, halfId: string): Vector3[] {
    const h = half(pick, halfId);
    return h ? edgeDrawPolyline(h, meshOfPick(pick)!) : [];
}

/**
 * An edge as a K2 curve, in its mesh's frame; `null` for an unknown id or
 * a curve K2 does not read.
 * @internal
 */
export function edgeCurveFaceInput(pick: KernelPick, halfId: string): CurveFaceInput | null {
    const h = half(pick, halfId);
    return h ? curveInputOfHalfEdge(h) : null;
}

/**
 * Where two curves cross (K1). `host`: the pick a surface trim or an
 * ADR-106 curve among them lives in (both in its frame); `null` when
 * neither needs one. May throw where an evaluator cannot run, as K1 does.
 * @internal
 */
export function intersectEdgeCurves(a: CurveRef, b: CurveRef, host: KernelPick | null): CurveIntersectionResult {
    const mesh = host ? meshOfPick(host) : null;
    return intersectCurves(a, b, mesh ? { hostOf: (id: string) => mesh.faces.get(id) ?? null } : {});
}

/**
 * Where a curve (in the face's mesh frame) meets a face (K2), inside its
 * trim or not. An unknown face is refused. May throw where an evaluator
 * cannot run, as K2 does.
 * @internal
 */
export function intersectCurveWithFace(input: CurveFaceInput, pick: KernelPick, faceId: string): CurveFaceIntersection {
    const mesh = meshOfPick(pick);
    const face = mesh?.faces.get(faceId);
    if (!mesh || !face) return { kind: 'refused', reason: 'surface-unresolved', message: /* internal */ `no face ${faceId}` };
    return intersectCurveFace(input, face, { faces: mesh.faces });
}

/**
 * A face that is one plane: straight lines meet it once, if at all.
 * `false` for an unknown id.
 * @internal
 */
export function faceIsFlat(pick: KernelPick, faceId: string): boolean {
    const face = faceOf(pick, faceId);
    if (!face) return false;
    const s = face.surface;
    if (s.kind === 'planar') return true;
    return hasRails(s) && s.railA.curve.type === 'line' && s.railB.curve.type === 'line';
}

/**
 * Where the ray (in the face's mesh frame) first meets the face inside
 * its trimmed region, and the surface's two partial derivatives there
 * (both in that frame): the plane the face has at that point. `null` when
 * the ray misses, the surface cannot be read, or its partials are
 * parallel.
 * @internal
 */
export function faceTangentPlane(
    pick: KernelPick,
    faceId: string,
    ray: { origin: Vector3; direction: Vector3 },
): { point: Vector3; su: Vector3; sv: Vector3 } | null {
    const mesh = meshOfPick(pick);
    const face = mesh?.faces.get(faceId);
    if (!mesh || !face) return null;
    const faces = mesh.faces;
    let res: ReturnType<typeof intersectCurveFace>;
    try {
        res = intersectCurveFace({ type: 'ray', origin: ray.origin, direction: ray.direction }, face, { faces });
    } catch {
        return null;
    }
    if (res.kind !== 'intersection') return null;
    let hit: (typeof res.points)[number] | null = null;
    for (const p of res.points) if (p.inside && p.t >= 0 && (!hit || p.t < hit.t)) hit = p;
    if (!hit) return null;
    const model = cachedFaceModel(face, { faces }, faceModel);
    if (typeof model === 'string') return null;
    let su: Vector3, sv: Vector3;
    if (model.plane) {
        su = model.plane.e1.clone();
        sv = model.plane.e2.clone();
    } else if (model.surf) {
        // The reported (u, v) is the surface's own parameter; check it reads the point.
        const at = model.surf.point(hit.u, hit.v);
        if (at.distanceTo(hit.point) > APPROXIMATION_REL * Math.max(model.surf.scale, 1)) return null;
        ({ su, sv } = model.surf.partials(hit.u, hit.v));
    } else {
        return null;
    }
    const n = new Vector3().crossVectors(su, sv);
    if (!(n.lengthSq() > UNIT_ZERO_SQ * Math.max(su.lengthSq() * sv.lengthSq(), TINY))) return null;
    return { point: hit.point.clone(), su: su.clone(), sv: sv.clone() };
}
