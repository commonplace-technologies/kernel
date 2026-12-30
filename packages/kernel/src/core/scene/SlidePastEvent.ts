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
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { coneShaft, turnedEndSweep } from '../half-edge/ClosedBandPastReach';
import { flatFaceNormal, isClosedBandLoop } from '../half-edge/FaceRegion';
import { PlaneResolveRejection, planeMoveLimitAt, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { curvedFaceNormalAt } from '../half-edge/CurvedFanSort';
import { findSolidShells } from '../half-edge/DisjointShells';
import { hasCurvedFace, hasCurvedOutline, innerLoopShaft, loopsLeftOpen, pushCylinderWallPastReach, standingLoops } from '../half-edge/ExactCarve';
import { fuseGrownPrism, fuseGrownPrismExactly } from '../half-edge/GrownFaceOverlap';
import { moveRefusal } from '../half-edge/OffsetRefusalText';
import { OUT_OF_RANGE, offsetSaid } from '../half-edge/OffsetSaid';
import { Vector3 } from '../math/linear';
import { say, sentences } from '../messages/say';
import { TOLERANCES } from '../math/KernelTolerances';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { sweptBesideRoundWall } from './BesideRoundWall';
import { carvePocketIntoSolid, type PastEvent } from './OffsetCarvePocket';
import { edgesStandSquare, facesAlike, facesStandSquare, nearlyLevelBeside, wallsStandSquare } from './OffsetFaceWalls';
import { frustumCarveKeepsGoneFacesGone, frustumSolid, slideFrustum, type SlideFrustum } from './OffsetPastEvent';
import { growWithHoles } from './HoledGrowth';
import { partBehind } from './PushToBackFace';
import { roundPartSolid } from './RoundPart';
import { sliceBeneath } from './SliceBeneath';
import { type OffsetNoticeEnv, type OffsetSaid, refuse, refuseSaid } from './OffsetStepEnv';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';

/**
 * What the push of `face` by `distance` carves or grows past its slide's
 * first event, with the slide's refusal (`said`) for where that is no
 * answer; `'refused'` past the line the face narrows to; `null` where the
 * slide has no frustum.
 * @internal
 */
export function slidePastEvent(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan | null, distance: number, env: OffsetNoticeEnv, said: OffsetSaid): PastEvent | 'refused' | null {
    // Looked for a hair past the push, so a push of the line's own distance, rounded, still finds it.
    const met = slideFrustum(mesh, face, plan, distance * (1 + 2 * APPROXIMATION_REL), true);
    // On an open sheet there is no solid for the sides to close.
    const line = met && onClosedSolid(mesh, face.id) ? met : null;
    // Pushed in, a part standing alone may end before that line: past its far end there is only air, and the carve says what is left.
    const inAir = !!line && distance < 0 && (partBehind(mesh, face)?.far ?? Infinity) < -line.reach;
    if (line && !inAir && Math.abs(distance) > Math.abs(line.reach) * (1 + APPROXIMATION_REL)) {
        refuseSaid(env, 'too-far', offsetSaid('offset/past-line', { limit: Math.abs(line.reach) }, env.formatDistance), [line.reach]);
        return 'refused';
    }
    const frustum = line ?? slideFrustum(mesh, face, plan, distance);
    if (!frustum) return null;
    const event: PastEvent = {
        frustum,
        refuse: () => {
            const still = mesh.faces.get(face.id); // a declined carve may have read the mesh back
            if (still && sliceBeneath(mesh, still, distance)) event.sliced = true;
            else refuseSaid(env, 'too-far', said);
        },
    };
    return event;
}

/**
 * The push of a flat face whole round an axis (a rod's end, a tube's) by
 * `distance`, past the first event of its slide or to where its outline runs into a hole in it: what it sweeps between the
 * cones and cylinders beside it is cut away or joined on, to the circle or the
 * point it narrows to and no farther. A hole off the axis goes on up through a
 * pull (a flange's bolt holes, ABC 00069769). `null`, the mesh untouched, where it is
 * no such face, or that is not built exactly.
 * @internal
 */
export function pushTurnedEndPast(mesh: HalfEdgeMesh, face: Face, distance: number, env: OffsetNoticeEnv): 'done' | 'refused' | null {
    const holes: HalfEdge[] = [];
    const swept = onClosedSolid(mesh, face.id) ? turnedEndSweep(mesh, face, distance, holes) : null;
    if (!swept) return null;
    const kept = holes.length === 0 ? [] : loopsKept(mesh, face, distance).filter((i) => holes.includes(face.innerLoops[i]));
    if (!kept.every((i) => edgesStandSquare(mesh, face, i))) return null;
    if ('meetAt' in swept) {
        refuseSaid(env, 'too-far', offsetSaid('offset/past-line', { limit: swept.meetAt }, env.formatDistance), [Math.sign(distance) * swept.meetAt]);
        return 'refused';
    }
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull();
    if (!drill || !swept.less.every((part) => drill.carveCutterExactly(swept.whole, part) === null)) return null;
    if (!clearOfLoops(mesh, swept.whole, flatFaceNormal(mesh, face)!.normalize(), distance, kept.map((i) => face.innerLoops[i]))) return null;
    return (distance < 0 ? drill.carveCutterExactly(mesh, swept.whole) : drill.fuseSolidExactly(mesh, swept.whole)) === null ? 'done' : null;
}

/**
 * The push of a flat face by `distance`, past the first event of its slide or where that is no valid solid, beside a round wall that runs along
 * one of its edges ({@link sweptBesideRoundWall}), to the line it narrows to and no farther. A hole in the face goes on up through a pull
 * and is cut away by a push past its floor (DeepCAD 0009-00097593). `null`, the mesh untouched, where it is no such face, or that is not built exactly.
 * @internal
 */
export function pushBesideRoundWallPast(mesh: HalfEdgeMesh, face: Face, distance: number, env: OffsetNoticeEnv, level = false): 'done' | 'refused' | null {
    const kept = loopsKept(mesh, face, distance);
    if (!kept.every((i) => edgesStandSquare(mesh, face, i))) return null;
    const swept = sweptBesideRoundWall(mesh, face, distance, true, level);
    if (!swept || !onClosedSolid(mesh, face.id)) return null;
    if ('meetAt' in swept) {
        refuseSaid(env, 'too-far', offsetSaid('offset/past-line', { limit: swept.meetAt }, env.formatDistance), [Math.sign(distance) * swept.meetAt]);
        return 'refused';
    }
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull();
    if (!clearOfLoops(mesh, swept.solid, flatFaceNormal(mesh, face)!.normalize(), distance, kept.map((i) => face.innerLoops[i]))) return null;
    return drill && (distance < 0 ? drill.carveCutterExactly(mesh, swept.solid) : drill.fuseSolidExactly(mesh, swept.solid)) === null ? 'done' : null;
}

/**
 * The push into its part of a flat face between a round wall and a flat one within a degree of level with it: round the one, and cut
 * straight beside the other at any depth, as between square walls (decision 2026-12-28; ABC 00067494). Whether it was made, a
 * refusal said with the mesh untouched, or `null` where it is no such face, or that is not built exactly.
 * @internal
 */
export function pushBesideRoundAndLevel(mesh: HalfEdgeMesh, face: Face, distance: number, env: OffsetNoticeEnv): boolean | null {
    const pushed = distance < 0 && nearlyLevelBeside(mesh, face, false) ? pushBesideRoundWallPast(mesh, face, distance, env, true) : null;
    return pushed && pushed === 'done';
}

/**
 * The push of a whole round wall whose slide has no plan (a rim of it touches another edge of the flat face it is on, ABC
 * 00060671): cut out as the cylinder of the pushed radius, or the ring it shrinks by joined on. `'unavailable'`, the mesh
 * untouched, for any other face, or where that is not built exactly.
 * @internal
 */
export function pushBandWithoutSlide(mesh: HalfEdgeMesh, face: Face, distance: number, env: OffsetNoticeEnv): 'done' | 'refused' | 'unavailable' {
    if (!isClosedBandLoop(mesh, face) || !onClosedSolid(mesh, face.id)) return 'unavailable';
    const pushed = pushCylinderWallPastReach(mesh, face, distance, () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading'), (c, m, d) => refuse(env, c, m, d));
    if (pushed === 'unused') return 'unavailable';
    return pushed ? 'done' : 'refused';
}

/**
 * Flat `face` pulled out by `distance`, past the first event of its slide, where round walls and flat ones stand square to it (a round
 * plate past the top of a boss on it): the prism it sweeps, less a shaft over each of its inner loops (decision 2026-12-28), joined on
 * exactly. `false`, the mesh untouched, for any other face or push.
 * @internal
 */
export function pullRoundPast(mesh: HalfEdgeMesh, face: Face, distance: number): boolean {
    return distance > 0 && !!flatFaceNormal(mesh, face) && wallsStandSquare(mesh, face, true) && onClosedSolid(mesh, face.id)
        && fuseGrownPrismExactly(mesh, face.id, distance, () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading'));
}

const onClosedSolid = (mesh: HalfEdgeMesh, faceId: string): boolean => findSolidShells(mesh).solids.some((s) => s.has(faceId));

/**
 * The push of a flat face with holes by `distance`, past the first event of
 * its slide (`plan`) beside a leaning wall, or to where its outline runs
 * into a hole: whether it was carved or grown, a refusal said with the mesh
 * untouched, or `null` where the straight prism is the slide's own solid,
 * or the slide is not planned. Called where the slide has not done it.
 *
 * Pushed in, the frustum the face's outline sweeps is the cutter, the
 * holes' air in it, less a shaft under what stands in the face. Pulled out,
 * it is fused on less a shaft up through each hole, and whole round what
 * stands in the face. A hole whose walls lean goes on up in their planes
 * where the solid is all flat (`growWithHoles`); elsewhere such a shaft is
 * not built: the straight prism would leave a wedge of the leaning wall, or
 * an overhang past it, so the push is refused.
 * @internal
 */
export function pushHoledFacePast(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan | null, distance: number, env: OffsetNoticeEnv): boolean | null {
    if (!plan) return null;
    // No limit: the slide was tried and is no valid solid, its outline run into a hole on the way.
    const limit = planeMoveLimitAt(plan, distance);
    if (limit?.arcRunsOut || limit?.curvedEdge || face.innerLoops.length === 0 || !flatFaceNormal(mesh, face)) return null;
    const square = face.innerLoops.map((_, i) => edgesStandSquare(mesh, face, i)), holesSquare = square.every(Boolean);
    if (edgesStandSquare(mesh, face, 'outer') && (distance < 0 || holesSquare)) return null;
    if (distance < 0 && !limit && holesSquare && roundWallsCloseIn(mesh, face)) return null;
    const said = limit && moveRefusal(new PlaneResolveRejection(limit.reason, OUT_OF_RANGE), env.formatDistance, limit.t);
    const refused = (): false => {
        if (said) refuseSaid(env, 'too-far', said);
        else refuse(env, 'reaches-far-wall', sentences(say('reaches-far-wall')), /* internal */ '(the face\'s outline runs into a hole in it)');
        return false;
    };
    return moveByFrustum(mesh, face, plan, distance, env, said ?? { message: '', detail: '' }, square, refused);
}

/** `face` carved or grown by the frustums of its slide (`plan`), round its inner loops, those `square` with walls along the push. */
function moveByFrustum(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan | null, distance: number, env: OffsetNoticeEnv, said: OffsetSaid, square: readonly boolean[], refused: () => false): boolean {
    const holed = square.every(Boolean) ? null : growWithHoles(mesh, face, plan, distance, env);
    if (holed !== null) return holed;
    const past = slidePastEvent(mesh, face, plan, distance, env, said);
    if (past === 'refused') return false;
    const kept = loopsKept(mesh, face, distance).map((i) => face.innerLoops[i]);
    const shaftFor = (loop: HalfEdge) => square[face.innerLoops.indexOf(loop)] || (distance > 0 && coneShaft(mesh, loop, flatFaceNormal(mesh, face)!.normalize(), distance));
    if (!past || !kept.every(shaftFor)) return refused();
    const event = { ...past, refuse: () => { refused(); }, solid: (travel: number) => frustumBeside(mesh, past.frustum, travel, kept) };
    if (distance < 0) return carvePocketIntoSolid(mesh, face, distance, new Vector3(), env, event);
    const before = mesh.toJSON();
    if (fuseFrustum(mesh, face.id, event.frustum, distance) && frustumCarveKeepsGoneFacesGone(event.frustum, mesh)) return true;
    mesh.fromJSON(before);
    return refused();
}

/**
 * The push of a part of a flat face by `distance`, the faces that lean beside it holding their planes as they do beside a
 * whole face, and the part cut straight along the push where the flat face goes on past it: whether it was carved or
 * grown, a refusal said with the mesh untouched, or `null` where it is no such part, or nothing leans beside it (the
 * straight push is then the same solid).
 * @internal
 */
export function pushPartFollowing(mesh: HalfEdgeMesh, face: Face, distance: number, env: OffsetNoticeEnv): boolean | null {
    const n = flatFaceNormal(mesh, face)?.normalize();
    if (!n) return null;
    const beside = mesh.getFaceHalfEdges(face, 'outer').map((h) => h.twin?.face).filter((f): f is Face => !!f);
    const goesOn = beside.map((f) => facesAlike(mesh, f, n));
    if (!goesOn.includes(true)) return null;
    if (beside.every((f, i) => goesOn[i] || facesStandSquare(mesh, [f], n))) return null;
    if (hasCurvedOutline(mesh, face) || beside.some((f) => !flatFaceNormal(mesh, f))) {
        const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull(), solid = drill && roundPartSolid(mesh, face, distance, drill);
        if (solid && (distance < 0 ? drill.carveCutterExactly(mesh, solid) : drill.fuseSolidExactly(mesh, solid)) === null) return true;
    }
    // Round a face drawn in the part, the part is cut straight too.
    const square = face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i).every((h) => !!h.twin?.face && (facesAlike(mesh, h.twin.face, n) || facesStandSquare(mesh, [h.twin.face], n))));
    return moveByFrustum(mesh, face, null, distance, env, { message: '', detail: '' }, square, () => {
        refuse(env, 'cannot-build', sentences(say('cannot-build#sides-follow')), /* internal */ '(no frustum of the part, or it is no answer)');
        return false;
    });
}

/**
 * Whether every wall around `face`'s outline that does not stand square to it is a round one that closes in under it
 * (the flat side of a round bar's segment, ABC 00066815): the straight prism then cuts what the slide does, its sides
 * out in the air past the wall. A flat wall that leans is the frustums' to answer for.
 */
function roundWallsCloseIn(mesh: HalfEdgeMesh, face: Face): boolean {
    const n = flatFaceNormal(mesh, face)!.normalize();
    return mesh.getFaceHalfEdges(face, 'outer').every((h) => {
        const wall = h.twin?.face;
        if (!wall) return false;
        const m = flatFaceNormal(mesh, wall)?.normalize() ?? curvedFaceNormalAt(mesh, wall, h.vertex.position)?.normalize();
        if (!m) return false;
        const lean = m.dot(n);
        return Math.abs(lean) <= TOLERANCES.planeResolveAgreement || (lean < 0 && !flatFaceNormal(mesh, wall));
    });
}

/** The frustums `travel` on as one solid, less a shaft through each of `loops`, inner loops of the face; `null` where it cannot be built. */
function frustumBeside(mesh: HalfEdgeMesh, frustum: SlideFrustum, travel: number, loops: readonly HalfEdge[]): HalfEdgeMesh | null {
    const solid = frustumSolid(frustum, travel);
    return solid && clearOfLoops(mesh, solid, frustum.normal, travel, loops) ? solid : null;
}

/** The inner loops of flat `face` a push of `distance` leaves, by index: pulled out, every hole goes on up, and a pit stays over what the pull passes; pushed in, what stands in the face keeps its ground. */
const loopsKept = (mesh: HalfEdgeMesh, face: Face, distance: number): number[] => (distance < 0 ? standingLoops(mesh, face) : loopsLeftOpen(mesh, face, distance));

/** Take from `solid`, what a flat face (unit normal `normal`) sweeps on its way by `travel`, the shaft over each of its inner `loops`: whether each was built and cut. */
function clearOfLoops(mesh: HalfEdgeMesh, solid: HalfEdgeMesh, normal: Vector3, travel: number, loops: readonly HalfEdge[]): boolean {
    if (loops.length === 0) return true;
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull();
    return !!drill && loops.every((loop) => {
        const shaft = (travel > 0 ? coneShaft(mesh, loop, normal, travel) : null) ?? innerLoopShaft(loop, normal, travel);
        return !!shaft && drill.carveCutterExactly(solid, shaft) === null;
    });
}

/**
 * The frustums fused whole onto the face `faceId` of `mesh`, less a shaft up
 * through each inner loop the pull leaves open ({@link loopsLeftOpen}), where they end in a ridge or the face has inner loops:
 * composed on a solid of flat faces, by the exact Boolean on one with a
 * curved face. `false` where neither builds it, or the face is on no
 * closed solid (an open sheet: the frustums would stand beside it).
 * @internal
 */
export function fuseFrustum(mesh: HalfEdgeMesh, faceId: string, frustum: SlideFrustum, distance: number): boolean {
    if (!onClosedSolid(mesh, faceId)) return false;
    if (!hasCurvedFace(mesh)) return fuseGrownPrism(mesh, faceId, distance, () => frustumSolid(frustum, distance));
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull();
    const face = mesh.faces.get(faceId), open = face ? loopsLeftOpen(mesh, face, distance).map((i) => face.innerLoops[i]) : [];
    const solid = drill && frustumBeside(mesh, frustum, distance, open);
    return !!solid && drill.fuseSolidExactly(mesh, solid) === null;
}
