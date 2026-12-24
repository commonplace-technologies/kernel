/**
 * Where a flat face pushed past the first event of its slide beside a
 * leaning wall goes on to (`OffsetPastEvent`): the frustum it sweeps, and
 * where its sides meet on the way, the line (or point) it ends in.
 *
 * A push of exactly that distance removes the face, and the sides beside
 * it meet in a sharp edge: a chamfer pulled out until its corner is square
 * again. Past it there is no face left to push: `too-far`, the distance its
 * one stop (decision 2026-12-24), as a rod's wall ends at its axis
 * (`PushPastAxis`).
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { PlaneMovePlan } from '../half-edge/PlaneResolve';
import { findSolidShells } from '../half-edge/DisjointShells';
import { hasCurvedFace } from '../half-edge/ExactCarve';
import { fuseGrownPrism } from '../half-edge/GrownFaceOverlap';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import type { PastEvent } from './OffsetCarvePocket';
import { frustumSolid, slideFrustum, type SlideFrustum } from './OffsetPastEvent';
import { type OffsetNoticeEnv, type OffsetSaid, refuseSaid } from './OffsetStepEnv';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';

/**
 * What the push of `face` by `distance` carves or grows past its slide's
 * first event, with the slide's refusal (`said`) for where that is no
 * answer; `'refused'` past the line the face narrows to; `null` where the
 * slide has no frustum.
 * @internal
 */
export function slidePastEvent(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan, distance: number, env: OffsetNoticeEnv, said: OffsetSaid): PastEvent | 'refused' | null {
    // Looked for a hair past the push, so a push of the line's own distance, rounded, still finds it.
    const met = slideFrustum(mesh, face, plan, distance * (1 + 2 * APPROXIMATION_REL), true);
    // On an open sheet there is no solid for the sides to close.
    const line = met && onClosedSolid(mesh, face.id) ? met : null;
    if (line && Math.abs(distance) > Math.abs(line.reach) * (1 + APPROXIMATION_REL)) {
        refuseSaid(env, 'too-far', offsetSaid('offset/past-line', { limit: Math.abs(line.reach) }, env.formatDistance), [line.reach]);
        return 'refused';
    }
    const frustum = line ?? slideFrustum(mesh, face, plan, distance);
    return frustum && { frustum, refuse: () => refuseSaid(env, 'too-far', said) };
}

const onClosedSolid = (mesh: HalfEdgeMesh, faceId: string): boolean => findSolidShells(mesh).solids.some((s) => s.has(faceId));

/**
 * The frustums fused whole onto the face `faceId` of `mesh`, where they end
 * in a ridge: composed on a solid of flat faces, by the exact Boolean on one
 * with a curved face. `false` where neither builds it, or the face is on no
 * closed solid (an open sheet: the frustums would stand beside it).
 * @internal
 */
export function fuseFrustum(mesh: HalfEdgeMesh, faceId: string, frustum: SlideFrustum, distance: number): boolean {
    if (!onClosedSolid(mesh, faceId)) return false;
    if (!hasCurvedFace(mesh)) return fuseGrownPrism(mesh, faceId, distance, () => frustumSolid(frustum, distance));
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull();
    const solid = drill && frustumSolid(frustum, distance);
    return !!solid && drill.fuseSolidExactly(mesh, solid) === null;
}
