/**
 * Whether the solid a face sweeps on a straight shift overlaps itself
 * though the face never turns back: a thread's flank winds the part many
 * times, and shifted along the axis past its pitch each turn runs into the
 * next (ABC 00069097, 00076995, 0007-00071608). No shell bounds that
 * sweep, so nothing can be joined to the part or cut from it; a face that
 * does turn back is `foldsAlong`'s (`FreeformShift.ts`).
 *
 * Read by rays: a line along the shift from a point of the face that meets
 * the face again within the shift's length.
 */
import type { Vector3 } from '../math/linear';
import { faceModel, intersectCurveFace } from '../math/CurveSurfaceIntersection';
import type { SurfaceEval } from '../math/CurveSurfaceSolve';
import { cachedFaceModel } from '../math/FaceModelCache';
import { holdingFaceModels } from '../math/FaceModelHold';
import { piecePoint, regionContains } from '../math/FaceTrimRegion';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/** Points tried across the face's `(u, v)` box, each way. */
const TRIED_ALONG = 16, TRIED_ACROSS = 4;

/** Rays that must meet the face again. */
const MET = 3;

/** Which side of the surface `dir` leaves by at `(u, v)`: the sign of `(S_u × S_v) · dir`. */
function sideAlong(surf: SurfaceEval, u: number, v: number, dir: Vector3): number {
    const { su, sv } = surf.partials(u, v);
    return Math.sign(su.clone().cross(sv).dot(dir));
}

/**
 * Whether trimmed-patch `face` shifted by `by` runs into itself on the way:
 * {@link MET} rays from its inside along `by` cross the face again, cleanly
 * and out of the same side (a wall folded back is crossed from the other),
 * before the shift ends. `false` where that is not
 * seen (any other face, one that cannot be read).
 * @internal
 */
export function sweepsOverItself(mesh: HalfEdgeMesh, face: Face, by: Vector3): boolean {
    if (face.surface.kind !== 'trimmed-patch') return false;
    const reach = by.length();
    if (!(reach > 0)) return false;
    const opts = { faces: mesh.faces };
    return holdingFaceModels(() => {
        const m = cachedFaceModel(face, opts, faceModel);
        if (typeof m === 'string' || !m.surf || m.region.outer?.kind !== 'path') return false;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const piece of m.region.outer.pieces) {
            const [u, v] = piecePoint(piece, 0);
            u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
        }
        const direction = by.clone().divideScalar(reach);
        const near = TOLERANCES.solidClassifyRel * m.surf.scale;
        const [nu, nv] = u1 - u0 >= v1 - v0 ? [TRIED_ALONG, TRIED_ACROSS] : [TRIED_ACROSS, TRIED_ALONG];
        let met = 0;
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
            const u = u0 + ((i + 0.5) / nu) * (u1 - u0), v = v0 + ((j + 0.5) / nv) * (v1 - v0);
            if (!regionContains(m.region, u, v)) continue;
            const side = sideAlong(m.surf, u, v, direction);
            const hit = intersectCurveFace({ type: 'ray', origin: m.surf.point(u, v), direction }, face, opts, m);
            if (hit.kind === 'refused' || !hit.certified) continue;
            if (hit.points.some((p) => p.inside && !p.tangent && p.t > near && p.t < reach - near && sideAlong(m.surf!, p.u, p.v, direction) * side > 0) && ++met === MET) return true;
        }
        return false;
    });
}
