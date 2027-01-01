/**
 * The Push of one face, executed (split out of `OffsetCore.ts`): {@link executeOffsetPlan} runs the plan `planOffset` chose
 * (extrude, slide, slant, carve a pocket), and the face-move helpers the tool's preview also reads.
 */
import { Vector3 } from '../math/linear';
import { closeBottomFromNullFaceLoop, reverseFaceWindingByComponent } from '../half-edge/CuboidBuilder';
import { extrudeFaceNormal } from '../half-edge/CurvedSurfaceBuilders';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { flatFaceNormal, isClosedBandLoop } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { closedBandReach } from '../half-edge/ClosedBandReach';
import { moveRefusal } from '../half-edge/OffsetRefusalText';
import { BENT_FLAT_FACE_REASON } from '../half-edge/analyzeVertexMoveInvariants';
import { OUT_OF_RANGE, offsetSaid } from '../half-edge/OffsetSaid';
import { isIntrinsicDiscFace, isIntrinsicPatchFace } from '../half-edge/HostPatchCore';
import { offsetFaceNormal, type OffsetPlan } from '../half-edge/OffsetPlan';
import { isOffsetSurgeryFallback, offsetSurface, removeSlabPushedThrough, type FaceTranslation } from '../half-edge/OffsetSurface';
import { PatchPushRejection, pushPatch } from '../half-edge/PatchPush';
import { PlaneResolveRejection, applyPlaneMove, isPlaneResolveRejection, planPlaneMove, planeMoveLimitAt, planeMoveReaches, reindexPlaneMove, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { carveDevelopedDiscThroughHost, extrudeFaceSubRegionBump } from '../half-edge/SubRegionExtrude';
import { trimmedRailImplOrNull } from '../half-edge/TrimmedRailCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { closedBandAxisLimit, closedBandLineLimit } from '../half-edge/ClosedBandPastReach';
import { pushCylinderWallPastReach, seamedFace } from '../half-edge/ExactCarve';
import { carveOnOpenSheetGrows, collectShellFaces, onOpenSheet } from '../half-edge/ShellParts';
import { cylinderWallSweep } from '../half-edge/CylinderWallSweep';
import { sweepsOverItself } from '../half-edge/SweptOverItself';
import { shiftedFaceCrossing } from '../half-edge/ShiftedFaceCrossing';
import { fuseGrownPrism, fuseGrownPrismExactly, fuseRingOfRoundWall, fuseSweptFreeform, grownFaceLaidOnFace, sweptFreeform, laidRefusal } from '../half-edge/GrownFaceOverlap';
import { FreeformShiftRejection, freeformSheetSlab, isShiftableFreeform } from '../half-edge/FreeformShift';
import { facesAround, ruledStandingAround } from './RuledStanding';
import { loopsInOnePlane, nearlyLevelBeside, unevenFaceLeansBeside, wallsStandSquare } from './OffsetFaceWalls';
import { type OffsetNoticeEnv, refuse, restoreStart, type OffsetSaid, refuseSaid } from './OffsetStepEnv';
import { checkZeroLengthLines } from '../half-edge/DegeneracyRules';
import { flatFaceCrossingAround } from '../half-edge/SelfCrossingLoop';
import { faceFoldsBack } from '../half-edge/FoldedBackLoop';
import { cornerOnlyFaceTilted, cornerOnlyPlanes } from './CornerOnlyNeighbors';
import { finelyCrossingAround, finelyTangledAround, joinFoldedCorners, outlineWouldChange, selfTouchingAround } from './FineLoopCrossing';
import { carvePocketIntoSolid, onCurvedRailWall, shearVertices, type PastEvent } from './OffsetCarvePocket';
import { frustumCarveKeepsGoneFacesGone, frustumFusedWhole, frustumSolid, growFrustum, outlineMeetsItselfAt } from './OffsetPastEvent';
import { joinSweptFreeform } from './CappedSheetSlab';
import { pushRoundEndPast } from './RoundEndPast';
import { pushRoundPiecePast } from './RoundPiecePast';
import { pushBandWithoutSlide, pushBesideRoundAndLevel, pushBesideRoundWallPast, fuseFrustum, pullRoundPast, pushPartFollowing, pushHoledFacePast, slidePastEvent, pushTurnedEndPast } from './SlidePastEvent';
import { runsIntoRounding, sliceBeneath } from './SliceBeneath';
import { separateSolids, solidsSharingCorners } from './TouchingSolids';
import { detachSheetFace, sheetFaceJoined } from '../half-edge/SheetFaceDetach';
import { checkRadialRings } from '../half-edge/RadialRing';
import { say, sentences } from '../messages/say';

/**
 * May an outward push move this face in place (rather than grow a segment)?
 * Everything but a developed disc and a host patch, whose outward push is
 * their own bump / re-offset; `offsetSurface` declines the rest it cannot
 * move (holes, sub-regions, curved hosts) and the caller grows instead.
 * @internal
 */
export function canMoveFaceInPlace(face: Face): boolean {
    return !isIntrinsicDiscFace(face) && face.surface.kind !== 'host-patch';
}

/** The previews {@link curvedSlidePreview} made. */
const CURVED_SLIDES = new WeakSet<FaceTranslation>();

/**
 * The in-place preview of a face no translate can carry but the slide
 * can: a cylinder or cone wall, whose push changes its radius while the
 * caps hold their planes (what `slideFace` commits). It has no rigid
 * move, so `moveTo` and `restore` both put the face back where it
 * started; the live drag moves it with the slide alone. `null` when the
 * slide has no plan for the face.
 * @internal
 */
export function curvedSlidePreview(mesh: HalfEdgeMesh, face: Face): FaceTranslation | null {
    if (!canMoveFaceInPlace(face) || flatFaceNormal(mesh, face)) return null;
    const plan = planFaceExtend(mesh, face);
    if (!plan) return null;
    const back = (): void => applyPlaneMove(plan, 0);
    const preview: FaceTranslation = {
        verts: mesh.getFaceVertices(face, 'outer'),
        normal: new Vector3(),
        moveTo: back,
        restore: back,
    };
    CURVED_SLIDES.add(preview);
    return preview;
}

/**
 * Is `t` a curved wall's slide preview ({@link curvedSlidePreview})?
 * @internal
 */
export function isCurvedSlide(t: FaceTranslation): boolean {
    return CURVED_SLIDES.has(t);
}

/**
 * Ids of the faces around `vertices` that lie in one plane — taken before a face moves.
 * @internal
 */
export function planarFacesAround(mesh: HalfEdgeMesh, vertices: readonly Vertex[]): Set<string> {
    const ids = new Set<string>();
    for (const f of facesAround(vertices)) {
        if (loopsInOnePlane(mesh, f)) ids.add(f.id);
    }
    return ids;
}

/**
 * After a solid's face moved in place: did any face around the moved
 * vertices that WAS planar leave its plane? A neighbor meeting the face
 * along an edge parallel to one it keeps (a prism's side) stays planar;
 * others bend. A face that was never planar (a cylinder's wall) is the
 * validator's to judge, not this check's (ADR-095 amendment 2026-09-26).
 * @internal
 */
export function moveBendsNeighbor(mesh: HalfEdgeMesh, moved: readonly Vertex[], wasPlanar: ReadonlySet<string>): boolean {
    for (const f of facesAround(moved)) {
        if (wasPlanar.has(f.id) && !loopsInOnePlane(mesh, f)) return true;
    }
    return false;
}

/**
 * Whether a flat face beside `face` (one of `planar`) leans from the
 * line of `face`'s normal, so moving `face` along its normal would tilt
 * it. Walls square to the face only stretch.
 * @internal
 */
function leansFromMove(mesh: HalfEdgeMesh, face: Face, planar: ReadonlySet<string>): boolean {
    const n = offsetFaceNormal(mesh, face);
    for (const f of facesAround(mesh.getFaceVertices(face, 'outer'))) {
        if (f === face || !planar.has(f.id)) continue;
        const m = flatFaceNormal(mesh, f);
        if (m && Math.abs(m.dot(n)) > TOLERANCES.planeResolveAgreement) return true;
    }
    return false;
}

/**
 * The planes of the flat faces around `face` other than itself (`planar`),
 * read before a rigid move along `face`'s normal: a wall that leans off
 * that normal is turned by the move, and may stay flat as it turns, which
 * `moveBendsNeighbor` does not read. {@link turnedOffPlane} reads it.
 */
function planesAround(mesh: HalfEdgeMesh, face: Face, planar: ReadonlySet<string>): Map<string, { n: Vector3; d: number }> {
    const planes = new Map<string, { n: Vector3; d: number }>();
    for (const f of facesAround(mesh.getFaceVertices(face, 'outer'))) {
        const n = f === face || !planar.has(f.id) ? null : flatFaceNormal(mesh, f)?.normalize();
        const at = n ? mesh.getFaceVertices(f, 'outer')[0]?.position : undefined;
        if (n && at) planes.set(f.id, { n, d: n.dot(at) });
    }
    return planes;
}

/**
 * Whether a face of `planes` ({@link planesAround}) has a corner off the
 * plane it held before the move: a wall leaning off the push turned about
 * its far edge, flat or not. The push holds every face beside it in its
 * plane (plan 101 Q8); a turned wall moves the solid's outline, and an
 * inward push beside a wall at 45° gained volume (nightly verb soak,
 * seed 22).
 */
function turnedOffPlane(mesh: HalfEdgeMesh, planes: ReadonlyMap<string, { n: Vector3; d: number }>): boolean {
    for (const [id, { n, d }] of planes) {
        const f = mesh.faces.get(id);
        if (f && mesh.getFaceVertices(f, 'outer').some((v) => Math.abs(n.dot(v.position) - d) > TOLERANCES.facePlanarity)) return true;
    }
    return false;
}

/**
 * Is a face offset a straight push: no in-plane part beyond rounding?
 * (A point picked on the face's normal leaves a shear of ~1e-17.)
 * @internal
 */
export function isStraightPush(shear: Vector3, distance: number): boolean {
    return distance !== 0 && shear.length() <= TOLERANCES.planeResolveAgreement * Math.abs(distance);
}

/**
 * The plan for moving `face` along its normal with every face beside it
 * holding its plane (plan 101 Q8): the Phase 1 solve with one moved face.
 * `null` when the solve refuses the face, or would have to split a corner
 * (a topology change the live preview cannot show).
 * @internal
 */
export function planFaceExtend(mesh: HalfEdgeMesh, face: Face): PlaneMovePlan | null {
    try {
        const plan = planPlaneMove(mesh, new Map([[face.id, 1]]));
        return plan.splits.length === 0 ? plan : null;
    } catch (err) {
        if (isPlaneResolveRejection(err)) return null;
        throw err;
    }
}

/**
 * The `distance` to hand `extrudeFace` so the face actually moves by
 * `distance` along {@link offsetFaceNormal} — the SAME normal the live
 * drag (drag face normal) and the translate / through-cut executors
 * use, so the preview and every commit agree.
 *
 * For a straight-edged face (and a monogon disk) `extrudeFace`'s own
 * direction already is that normal and this returns `distance`
 * unchanged. For a monogon / digon face whose loop runs against its
 * arcs' orientation (a cylinder's bottom cap; a digon disk)
 * `extrudeFace` falls back to the arc's parameter normal, which points
 * the other way — so the distance is negated to land the geometry on
 * the side the person dragged to. Topology is direction-independent;
 * `sketch-cap`'s winding repair still keys on the plan's own sign.
 * @internal
 */
export function extrudeDistanceAlongOutward(mesh: HalfEdgeMesh, face: Face, distance: number): number {
    const along = extrudeFaceNormal(mesh, face).dot(offsetFaceNormal(mesh, face));
    return along < 0 && !isIntrinsicPatchFace(face) ? -distance : distance; // (a circle or a piece of one: along its wall's normals)
}

/**
 * The `sketch-cap` plan: a loose face (2D sketch) extruded in the dragged
 * direction, the bottom cap backfilled from the boundary loop the kernel
 * leaves behind (one outer-edge twin captured BEFORE `extrudeFace`
 * deletes the source face). Both directions; `shear` slants the top.
 */
function sketchCap(mesh: HalfEdgeMesh, face: Face, distance: number, shear: Vector3 | null): FaceOffsetExecution {
    const baseOuterHE = face.outerLoop;
    if (!baseOuterHE || !baseOuterHE.twin) return { committed: false, validated: false };
    const baseOuterTwin = baseOuterHE.twin;
    const baseHoleTwins = face.innerLoops.map((h) => h.twin).filter((h): h is HalfEdge => !!h);
    // The base is the sketch's own surface where it is carried
    // by value (a Tangent Developable strip), not one rebuilt
    // from the loop.
    const baseSurface = face.surface;
    const made: { topFace?: Face } = {};
    const top = mesh.extrudeFace(face, extrudeDistanceAlongOutward(mesh, face, distance), made);
    if (shear) shearVertices(top, shear);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin, baseSurface, baseHoleTwins); // a holed sheet's holes too
    // A pull AGAINST the sketch's normal (`distance < 0`)
    // builds the shell wound by the source face's normal,
    // which now points INTO the solid — every face of the
    // new shell is inverted (signed volume < 0). Rule 10
    // under the '+1' expectation below would reject and
    // revert it, so the gesture silently failed for half of
    // all authored rectangles (the sketch normal follows
    // click order). Rewind the freshly-closed component so
    // both pull directions yield a positively-wound solid.
    if (distance < 0) reverseFaceWindingByComponent(collectShellFaces(baseOuterTwin));
    return { committed: true, validated: false, top: made.topFace ?? null };
}

// ─── The executors of a face offset (ADR-078) ─────────────────────────────

/**
 * ADR-078 — run the executor a {@link OffsetPlan} names.
 *
 * Returns `{ committed, validated }`:
 *  - `committed` — `true` if the mesh was mutated, `false` on a refusal
 *    (the caller restores / leaves the pre-drag mesh on `false`).
 *  - `validated` — `true` only when the executor ALREADY ran the full
 *    `validateMesh` postcondition (the `translate` path does, inside
 *    `offsetSurface`), so the caller can skip a redundant second pass.
 *    `false` means the caller still owes the postcondition.
 *
 *  - `top` — on a commit, the face that stands for the operand
 *    afterwards (selection contract S1): absent when `face` itself
 *    moved in place and keeps its id; the face the executor made (the
 *    new top of an extrusion, the pushed sub-region); `null` when the
 *    operand face is gone and no face is known to stand for it (a
 *    composer pocket, a through-cut, a Boolean sweep).
 *
 * `expectClosed` is threaded to the `translate` executor so its single
 * internal validation asserts the Euler–Poincaré invariant.
 *
 * `opts.operandSign` is read only where the void policy applies (the
 * through-style plans: ADR-014 Q2, a `−1` void refuses them);
 * `opts.startState` is the mesh to put back when an executor fails part
 * way. Refusals go to `env.notify`.
 * @internal
 */
export function executeOffsetPlan(
    mesh: HalfEdgeMesh,
    face: Face,
    planned: OffsetPlan,
    expectClosed: boolean,
    shear: Vector3,
    opts: FaceOffsetPolicy,
    env: OffsetNoticeEnv,
): FaceOffsetExecution {
    const plan = carveOnOpenSheetGrows(mesh, face, planned); // a carve has no solid behind a face of an open sheet
    // ADR-095 amendment 2026-09-26 — a rhombic offset runs the plan the
    // NORMAL component names, then slants: the moved loop (the new top
    // cap, the translated face) or the carving prism's far cap is
    // translated by `shear`. Every moved edge keeps its direction, so a
    // face bounded by it and a fixed parallel edge stays planar; any
    // other neighbor is checked (`refuseIfShearBends`).
    const sheared = shear.lengthSq() > 0;
    const pushes = plan.kind === 'grow' || plan.kind === 'translate' || plan.kind === 'composer-carve' || plan.kind === 'through-cut';
    if (pushes && !sheared && canMoveFaceInPlace(face) && flatFaceNormal(mesh, face) && unevenFaceLeansBeside(mesh, face)) {
        refuse(env, 'cannot-build', BENT_FLAT_FACE_REASON, /* internal */ '(a face beside it stands too far off its plane to hold it)');
        return { committed: false, validated: false };
    }
    const followed = pushes && !sheared && opts.sides !== 'straight' && opts.operandSign() === '+1' ? (opts.sides ? pushPartFollowing : pushBesideRoundAndLevel)(mesh, face, plan.distance, env) : null;
    if (followed !== null) return { committed: followed, validated: false, top: null };
    // Asked for straight beside a wall that leans, or left to choose beside a face all but level: the prism the face sweeps, not its slide.
    const straight = pushes && !sheared && (opts.sides === 'straight' || (!opts.sides && nearlyLevelBeside(mesh, face))) && !!flatFaceNormal(mesh, face) && !wallsStandSquare(mesh, face);
    if (straight && (plan.kind === 'translate' || plan.kind === 'composer-carve')) return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env), validated: false, top: null };
    if (pushes && !sheared && opts.sides !== 'straight' && opts.operandSign() === '+1' && runsIntoRounding(mesh, face) && sliceBeneath(mesh, face, plan.distance)) return { committed: true, validated: false, top: null };
    switch (plan.kind) {
        case 'reject':
            refuse(env, 'zero-distance', plan.reason);
            return { committed: false, validated: false };

        case 'sketch-cap': {
            // A face joined to a solid's edges whose slab would run into
            // the solid (the ring cannot hold it): the slab is built from
            // the face detached, and the push joins it to the solid.
            const joined = sheetFaceJoined(mesh, face) ? mesh.toJSON() : null;
            const capped = sketchCap(mesh, face, plan.distance, sheared ? shear : null);
            if (!joined || !capped.committed || checkRadialRings(mesh).length === 0) return capped;
            mesh.fromJSON(joined);
            const own = detachSheetFace(mesh, mesh.faces.get(face.id)!);
            return own ? sketchCap(mesh, own, plan.distance, sheared ? shear : null) : { committed: false, validated: false };
        }

        case 'grow': {
            // Outward push on a solid — `extrudeFace` re-walls into a
            // closed shell (no open bottom loop on a solid source).
            // ADR-095 amendment 2026-09-26 (rulings, same day): an outward push moves the face in place, as the
            // inward push does: square, the walls stretch; slanted, they lean. No new segment, no crease.
            // `offsetSurface` moves the face along its normal (the walls stretch), then the loop takes
            // the shear. A face it cannot move (holes, a sub-region, …) or a neighbor that would bend
            // falls back to the segment below, fused into the solid where it lays a wall on one beside it (rule 36c).
            // A corner another solid shares: that solid takes corners of its own first, so the move leaves
            // it where it stands (the push's join merges the two where they then meet).
            const touching = solidsSharingCorners(mesh, face);
            const joined = touching.length > 0 ? mesh.toJSON() : null;
            const pushed = joined ? separateSolids(mesh, face, touching) : face;
            if (!pushed) { mesh.fromJSON(joined!); return { committed: false, validated: false }; }
            const inPlace = !straight && canMoveFaceInPlace(pushed);
            // A ruled face beside it the move would twist off paper, or move
            // out from under its holes: the segment below instead.
            const standing = inPlace ? ruledStandingAround(mesh, mesh.getFaceVertices(pushed, 'outer')) : null;
            const beforeStanding = standing ? mesh.toJSON() : null;
            const stood = (): boolean => {
                if (!standing!.broken()) return true;
                mesh.fromJSON(beforeStanding!);
                return false;
            };
            // A slide that would leave a face around crossing or touching itself, or run a corner past
            // its arc, declines (`'carve-instead'`): the move in place below is the same move for a
            // straight pull, with no such check, so the segment is built instead (fuzz hunt bucket
            // d288001ffe, run 85: a box wall pulled onto a wedge's axis pinched the wedge's cap there).
            let slideDeclined = false;
            const past: { event?: PastEvent } = {};
            if (inPlace && isStraightPush(shear, plan.distance)) {
                const slid = slideFace(mesh, pushed, plan.distance, expectClosed, env, past);
                if (slid === 'refused' && joined) mesh.fromJSON(joined);
                if (slid === 'refused' || (slid === 'done' && (!standing || stood()))) return { committed: slid === 'done', validated: false };
                slideDeclined = slid === 'carve-instead';
            }
            // A straight pull moves the face along its normal: a flat wall that does not stand square to
            // the face would tilt about its far edge, giving up the solid behind it (fuzz hunt bucket
            // 6c970ea399, run 78). The segment below is built instead, as the inward move carves.
            const tilts = inPlace && !sheared && leansFromMove(mesh, pushed, planarFacesAround(mesh, mesh.getFaceVertices(pushed, 'outer')));
            if (inPlace && !tilts && !slideDeclined && slantFaceInPlace(mesh, pushed, plan.distance, shear, expectClosed) && (!standing || stood())) {
                return { committed: true, validated: false };
            }
            {
                const target = inPlace ? mesh.faces.get(pushed.id) : pushed; // a declined move restored the mesh from JSON
                if (!target) { if (joined) mesh.fromJSON(joined); return { committed: false, validated: false }; }
                // A closed band the slide declined: an extrude doubles its rims (isClosedBandLoop).
                if (isClosedBandLoop(mesh, target) && !flatFaceNormal(mesh, target)) {
                    if (joined) mesh.fromJSON(joined);
                    refuse(env, 'curved-pull-unsupported', sentences(say('curved-pull-unsupported#ends-not-square')));
                    return { committed: false, validated: false };
                }
                if (!sheared && fuseRingOfRoundWall(mesh, target, plan.distance, () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading'))) return { committed: true, validated: false };
                const made: { topFace?: Face } = {}, before = new Set(mesh.faces.keys());
                const base = mesh.getFaceVertices(target, 'outer')[0]?.position.clone();
                // Past the first event of its slide beside a leaning wall: the frustum the slide sweeps (`OffsetPastEvent`), fused on whole where an arm ends in a ridge or the solid has a curved face.
                const frustum = past.event?.frustum, atStart = frustum ? joined ?? mesh.toJSON() : null;
                const shape = frustum ? () => frustumSolid(frustum, plan.distance) : undefined;
                const grew = (r: FaceOffsetExecution, declined = false): FaceOffsetExecution => {
                    if (!r.committed || !frustum || (!declined && frustumCarveKeepsGoneFacesGone(frustum, mesh))) return r;
                    mesh.fromJSON(atStart!);
                    past.event!.refuse();
                    return { committed: false, validated: false };
                };
                if (frustum && frustumFusedWhole(mesh, frustum)) return grew({ committed: true, validated: false }, !fuseFrustum(mesh, target.id, frustum, plan.distance));
                if (frustum && !growFrustum(mesh, target, frustum)) return grew({ committed: true, validated: false }, true);
                const top = frustum ? [] : mesh.extrudeFace(target, extrudeDistanceAlongOutward(mesh, target, plan.distance), made);
                if (sheared) shearVertices(top, shear);
                const laid = grownFaceLaidOnFace(mesh, before);
                if (laid) {
                    // Laid on its neighbor only as rule 20 or a curved-rail wall reads it: where the fuse
                    // declines, the grown prism stands for the validator to judge, as before it read them.
                    const grown = grownFaceLaidOnFace(mesh, before, true) ? null : { json: mesh.toJSON(), top: made.topFace?.id };
                    const keepGrown = (): FaceOffsetExecution => {
                        mesh.fromJSON(grown!.json);
                        return grew({ committed: true, validated: false, top: (grown!.top && mesh.faces.get(grown!.top)) || null, fuseDeclined: declined.detail });
                    };
                    // A curved face's segment: the volume its top sweeps back to where it stood (no prism is built on it).
                    const swept = !sheared && base && top[0] && made.topFace && !flatFaceNormal(mesh, made.topFace)
                        ? sweptFreeform(mesh, made.topFace, top[0].position.clone().sub(base)) : null;
                    if (opts.startState) restoreStart(mesh, opts.startState);
                    const declined: { detail?: string } = {};
                    if (opts.startState && !sheared && fuseGrownPrism(mesh, target.id, plan.distance, shape)) return grew({ committed: true, validated: false });
                    // The exact fuse builds the straight prism: beside a leaning wall it would leave spikes of the wall.
                    if (frustum) return grown ? keepGrown() : grew({ committed: true, validated: false, top: null }, true);
                    if (grown && (!opts.startState || sheared || RAIL_SWEEP_HELD || railSweepOrNull() === null)) return keepGrown();
                    // The exact fuse not loaded yet: say so, never a different refusal than the loaded fuse gives (hands-on test F1, NIST CTC 01).
                    if (opts.startState && !sheared && !RAIL_SWEEP_HELD && railSweepOrNull() === null) {
                        refuse(env, 'loading', sentences(say('loading#rail-sweep')), /* internal */ 'the exact fuse has not loaded');
                        return { committed: false, validated: false };
                    }
                    const railSweep = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
                    if (opts.startState && !sheared && fuseGrownPrismExactly(mesh, target.id, plan.distance, railSweep, declined, swept)) {
                        return { committed: true, validated: false };
                    }
                    if (grown) return keepGrown();
                    // The fuse was tried and its exact union declined: a typed gap (decision: no facets), not a broken result.
                    if (declined.detail !== undefined) {
                        refuse(
                            env,
                            'meets-wall', sentences(say('meets-wall#fuse', { beside: 'wall' })),
                            `(${laid}; ${declined.detail})`,
                        );
                    }
                    else { const why = laidRefusal(mesh, target.id); refuse(env, why.code, why.message, `(${laid})`); }
                    return { committed: false, validated: false };
                }
                return grew({ committed: true, validated: false, top: made.topFace ?? null });
            }
        }

        case 'translate': {
            // Inward shorten within the wall — vertex translate
            // (ΔF = 0). `offsetSurface` runs the full post-translation
            // `validateMesh` (with `expectClosed`) and rolls back +
            // throws on failure, so a clean return IS the validated
            // postcondition. On any fallback (coplanar-twin sub-region,
            // post-validation, exotic), defer to the composer pocket —
            // exactly as the legacy inward path did (re-validated by the
            // caller, since the composer ran).
            // A slanting translate may have to fall back (below): keep
            // the pre-translate state to return to.
            // A ruled face beside it the move would twist off paper, or
            // move out from under its holes: the face is carved instead.
            const standing = ruledStandingAround(mesh, mesh.getFaceVertices(face, 'outer'));
            const beforeStanding = standing ? mesh.toJSON() : null;
            const keptPaper = (done: FaceOffsetExecution): FaceOffsetExecution => {
                if (!beforeStanding || !done.committed || !standing!.broken()) return done;
                mesh.fromJSON(beforeStanding);
                const restored = mesh.faces.get(face.id);
                if (!restored) return { committed: false, validated: false };
                if (!carvePocketIntoSolid(mesh, restored, plan.distance, shear, env)) return { committed: false, validated: false };
                // The carve keeps such a face paper by cutting it where the
                // face's new plane crosses it. A push a hair over the weld
                // cuts it that close to the edge it stood on, and the cut
                // edge is joined onto that edge (the Boolean's sheet carry,
                // `SheetImprint`), bending the face out of its plane, or, a
                // few welds over, pulling its end onto the edge's corner, an
                // edge of no length (rule 40): then no result keeps it
                // paper, and the push is refused.
                if (!standing!.offPaper() && checkZeroLengthLines(mesh).length === 0) return { committed: true, validated: false, top: null };
                mesh.fromJSON(beforeStanding);
                refuse(env, 'removes-solid', sentences(say('removes-solid')), /* internal */ `(distance ${plan.distance}: a flat face beside it would be left bent out of its plane)`);
                return { committed: false, validated: false };
            };
            if (canMoveFaceInPlace(face) && isStraightPush(shear, plan.distance)) {
                const past: { event?: PastEvent } = {};
                const slid = slideFace(mesh, face, plan.distance, expectClosed, env, past);
                // Past where a corner runs round a curved edge, or past the slide's first event: the face is carved.
                if (slid === 'carve-instead') return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env, past.event) || past.event?.sliced === true, validated: false, top: null };
                if (slid !== 'unavailable') return keptPaper({ committed: slid === 'done', validated: false });
            }
            // A flat face meeting this one at a corner only is no wall: the move must not tilt it.
            const cornerOnly = cornerOnlyPlanes(mesh, face);
            const wasPlanar = planarFacesAround(mesh, mesh.getFaceVertices(face, 'outer'));
            // Nor may a flat wall that does not stand square to the face
            // (fuzz hunt bucket d288001ffe, run 57): the move is along the
            // face's normal, so it tilts such a wall, within the validator's
            // flatness band, and the kernel's volume and the drawn surface part.
            const tilts = !sheared && leansFromMove(mesh, face, wasPlanar);
            const held = tilts ? planesAround(mesh, face, wasPlanar) : null;
            const beforeTranslate = sheared || tilts || cornerOnly.length > 0 ? mesh.toJSON() : null;
            const carveInstead = (): FaceOffsetExecution => {
                mesh.fromJSON(beforeTranslate!);
                const restored = mesh.faces.get(face.id);
                if (!restored) return { committed: false, validated: false };
                return { committed: carvePocketIntoSolid(mesh, restored, plan.distance, shear, env), validated: false, top: null };
            };
            try {
                offsetSurface(mesh, face, plan.distance, {
                    expectClosed,
                    // validator-enforcement lane — activate rules 9 +
                    // 10 inside the executor's single authoritative
                    // postcondition. '+1' (not get active operand sign):
                    // def meshes are always positively wound per the
                    // orientation-guard convention — see the
                    // componentSign note in
                    // normalize extrusion orientation.
                    componentSign: '+1',
                });
            } catch (err) {
                if (!isOffsetSurgeryFallback(err)) throw err;
                // No solid behind a face of an open sheet to carve.
                if (plan.distance < 0 && face.surface.kind === 'planar' && onOpenSheet(mesh, face)) {
                    return executeOffsetPlan(mesh, face, { kind: 'grow', distance: plan.distance }, expectClosed, shear, opts, env);
                }
                return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env), validated: false, top: null };
            }
            if (!sheared) {
                const bent = cornerOnlyFaceTilted(mesh, cornerOnly) || (tilts && (moveBendsNeighbor(mesh, mesh.getFaceVertices(face, 'outer'), wasPlanar) || turnedOffPlane(mesh, held!)));
                return bent ? carveInstead() : keptPaper({ committed: true, validated: true });
            }
            {
                // The face of a solid slants: its neighbors shear with
                // it. A neighbor that would leave its plane (one not
                // meeting the face along a parallel edge — a gable beside
                // a roof slope) sends the offset to the composer pocket
                // instead, slanted the same way: the fallback the normal
                // translate already takes when it cannot move the face.
                const moved = mesh.getFaceVertices(face, 'outer');
                shearVertices(moved, shear);
                if (!moveBendsNeighbor(mesh, moved, wasPlanar) && !cornerOnlyFaceTilted(mesh, cornerOnly)) return keptPaper({ committed: true, validated: false });
                return carveInstead();
            }
        }

        case 'composer-carve': {
            // A cylinder or cone wall pushed in slides to a smaller radius, the caps holding their planes, as its outward
            // push grows it (`grow` above); a holed flat face slides while its holes' walls reach, as it does outward.
            const pulledTip = plan.distance > 0 && isShiftableFreeform(face); // a cone's tip round its whole axis, pulled out: slid as far as it reaches, else not built yet
            const reaches = () => (face.innerLoops.length > 0 && flatFaceNormal(mesh, face)
                ? planeMoveReaches(planFaceExtend(mesh, face), plan.distance)
                : face.innerLoops.length === 0 && !flatFaceNormal(mesh, face));
            if (!sheared && canMoveFaceInPlace(face) && reaches()) {
                const slid = slideFace(mesh, face, plan.distance, expectClosed, pulledTip ? { ...env, notify: undefined } : env);
                if (slid === 'done' || (slid === 'refused' && !pulledTip)) return { committed: slid === 'done', validated: false };
            }
            if (pulledTip && !seamedFace(mesh, face)) {
                refuse(env, 'curved-pull-unsupported', sentences(say('curved-pull-unsupported#cone-tip')));
                return { committed: false, validated: false };
            }
            const round = sheared || !canMoveFaceInPlace(face) ? null : pushRoundEndPast(mesh, face, plan.distance, expectClosed, env, planFaceExtend)
                ?? (face.innerLoops.length > 0 ? pushBesideRoundWallPast(mesh, face, plan.distance, env) : null);
            if (round) return { committed: round === 'done', validated: false };
            // A holed flat face past the first event of its slide beside a leaning wall: the straight prism is not what the slide sweeps.
            const holed = sheared || !canMoveFaceInPlace(face) || face.innerLoops.length === 0 ? null : pushHoledFacePast(mesh, face, planFaceExtend(mesh, face), plan.distance, env);
            if (holed !== null) return { committed: holed, validated: false, top: null }; // else curved / holed / exotic inward: composer pocket, either sign. NOT the Q2-rejectable wall-cross.
            return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env), validated: false, top: null };
        }
        case 'disc-reoffset': {
            // ADR-026 4c-7 — a bump's cap pushed back toward its base:
            // its offset changes in place.
            const bump = developedArcImplOrNull()?.bump;
            if (!bump) return { committed: false, validated: false };
            try {
                bump.reoffsetCap(mesh, face, plan.distance);
                return { committed: true, validated: false };
            } catch (err) {
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 
                    'cannot-build', sentences(say('cannot-build#sub-region', { what: 'circle' })),
                    err instanceof Error ? err.message : String(err),
                );
                return { committed: false, validated: false };
            }
        }

        case 'through-cut': {
            // Planar straight inward past the opposing wall. ADR-014
            // Q2: a `−1` void refuses an offset through its far wall.
            if (opts.operandSign() === '-1') {
                refuse(env, 'through-void-wall', sentences(say('through-void-wall', { through: 'opposite' })), /* internal */ 'A void\'s walls follow its authored size.');
                return { committed: false, validated: false };
            }
            if (face.surface.kind === 'tangent-developable') {
                // A Tangent Developable slab's top pushed to or past its
                // base: the slab goes, as a box does. The composer would
                // carve the strip's surface into facets, so anything
                // short of the whole slab is refused.
                if (removeSlabPushedThrough(mesh, face)) return { committed: true, validated: false, top: null };
                refuse(env, 'through-unsupported', sentences(say('through-unsupported')), /* internal */ '(a Tangent Developable top is carved only as a whole slab)');
                return { committed: false, validated: false };
            }
            // Beside a leaning wall the prism would leave spikes of it: the slide, or the frustum it sweeps on past its first event.
            const past: { event?: PastEvent } = {};
            const leans = !straight && !sheared && canMoveFaceInPlace(face) && flatFaceNormal(mesh, face) && !wallsStandSquare(mesh, face, true);
            const slid = leans ? slideFace(mesh, face, plan.distance, expectClosed, env, past) : null;
            if (slid === 'done' || slid === 'refused') return { committed: slid === 'done', validated: false };
            return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env, past.event) || past.event?.sliced === true, validated: false, top: null };
        }

        case 'disc-through-cut': {
            // ADR-026 4c-8 — a circle on a curved wall pushed through:
            // drilled straight along its center normal. ADR-014 Q2 as
            // for the planar through-cut: a `−1` void refuses it.
            if (opts.operandSign() === '-1') {
                refuse(env, 
                    'through-void-wall', sentences(say('through-void-wall', { through: 'opposite' })),
                    /* internal */ 'A void\'s walls follow its authored size.',
                );
                return { committed: false, validated: false };
            }
            try {
                // ADR-026 §G slice 4 — on a rail
                // wall (a cylinder, a cone, a `trimmed-rail` face) the
                // drill is carved by the BSP Boolean with the re-fit
                // on, so the wall stays one face on its surface. A
                // build without the BSP drills a plain wall with the
                // compositor, faceted, as before.
                const onTrimmedRail = face.surface.kind === 'host-patch'
                    && mesh.faces.get(face.surface.hostFaceId)?.surface.kind === 'trimmed-rail';
                if (onTrimmedRail || (!RAIL_SWEEP_HELD && onCurvedRailWall(mesh, face))) {
                    if (RAIL_SWEEP_HELD) {
                        refuse(env, 'not-in-build', sentences(say('not-in-build#drill', { wall: 'trimmed' })), /* internal */ 'the Boolean drill is held out of this build');
                        return { committed: false, validated: false };
                    }
                    const drill = railSweepOrNull();
                    if (!drill) {
                        refuse(env, 'loading', sentences(say('loading#rail-sweep')), /* internal */ 'the BSP chunk has not landed');
                        return { committed: false, validated: false };
                    }
                    drill.drillDiscOnTrimmedRail(mesh, face);
                    return { committed: true, validated: false, top: null };
                }
                const { carved } = carveDevelopedDiscThroughHost(mesh, face);
                if (!carved) {
                    refuse(env, 
                        'loading', sentences(say('loading#composer')),
                        /* internal */ '(polyhedral bridge not ready)',
                    );
                    return { committed: false, validated: false };
                }
                return { committed: true, validated: false, top: null };
            } catch (err) {
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 
                    'cannot-build',
                    err instanceof Error && err.name === 'DevelopedTrimRejection'
                        ? err.message
                        : sentences(say('cannot-build#through-cut')),
                    err instanceof Error ? err.message : String(err),
                );
                return { committed: false, validated: false };
            }
        }

        case 'rail-offset': {
            // ADR-026 §G slice 2 — a curved wall a Boolean trimmed,
            // pushed along its own surface's normals.
            const rail = trimmedRailImplOrNull()?.offset;
            if (!rail) return { committed: false, validated: false };
            const tangledBefore = finelyTangledAround(mesh, mesh.getFaceVertices(face, 'outer'));
            const unmoved = mesh.toJSON();
            try {
                rail.offset(mesh, face, plan.distance);
                // A flat face beside the wall left crossing itself under rule 8g's band, its corner slid a
                // fraction of a micron past the line it slides on (fuzz hunt bucket d288001ffe, run 73):
                // a sliver as narrow folded out to a corner is joined; any other, the outline would change.
                joinFoldedCorners(mesh, mesh.getFaceVertices(face, 'outer'));
                if ([...finelyTangledAround(mesh, mesh.getFaceVertices(face, 'outer'))].some((id) => !tangledBefore.has(id))) {
                    mesh.fromJSON(unmoved);
                    throw outlineWouldChange();
                }
                return { committed: true, validated: false };
            } catch (err) {
                if (opts.startState) restoreStart(mesh, opts.startState);
                // ADR-106 Phase 5 — an outline the direct op found it could
                // not carry: the Boolean sweep re-derives it.
                const again = mesh.faces.get(face.id);
                const swept = again && err instanceof Error && err.name === 'TrimmedRailOffsetRejection'
                    && /^boundary-/.test((err as Error & { reason?: string }).reason ?? '')
                    && opts.operandSign() !== '-1' && !RAIL_SWEEP_HELD
                    ? railSweepOrNull()?.sweepTrimmedRailFace(mesh, again, plan.distance) : undefined;
                if (swept?.ok) {
                    mesh.fromJSON(swept.mesh.toJSON());
                    return { committed: true, validated: false, top: null };
                }
                refuse(env, 
                    'cannot-build',
                    err instanceof Error && err.name === 'TrimmedRailOffsetRejection'
                        ? err.message
                        : sentences(say('cannot-build#rail-offset')),
                    err instanceof Error ? err.message : String(err),
                );
                return { committed: false, validated: false };
            }
        }

        case 'patch-push': {
            // A loose freeform sheet pushed into a slab (`freeformSheetSlab`): the mesh is as it
            // was when the slab is refused.
            if (plan.sheet && plan.by) {
                try {
                    return { committed: true, validated: false, top: freeformSheetSlab(mesh, face, plan.by) };
                } catch (err) {
                    if (!(err instanceof FreeformShiftRejection)) throw err;
                    refuseSaid(env, 'cannot-build', { message: sentences(say('cannot-build#patch-push')), detail: sentences(err.said) });
                    return { committed: false, validated: false };
                }
            }
            // A sphere or torus piece pushed on
            // its own: the same piece of the offset surface, walled.
            const runsThrough = (beside: 'through' | 'face', why: string): FaceOffsetExecution => {
                refuse(env, 'meets-wall', sentences(say('meets-wall#fuse', { beside })), `(${why})`);
                return { committed: false, validated: false };
            };
            if (plan.by && opts.startState && sweepsOverItself(mesh, face, plan.by)) return runsThrough('through', /* internal */ `face ${face.id} runs into itself along the shift`);
            try {
                const before = new Set(mesh.faces.keys());
                const { face: moved, alone } = pushPatch(mesh, face, plan.distance, plan.by);
                // A rigid shift (decision) walls each edge along the shift. Where the face
                // beside an edge lies along the shift too, that wall lies in its plane, on it or
                // folded against it (ABC 0007-00076768: a flange's curved end pushed out along its
                // side): the face beside must give way, so the volume the face sweeps is joined to
                // the solid instead, as the grow fallback joins its prism.
                const laid = plan.by && opts.startState ? grownFaceLaidOnFace(mesh, before) : null;
                // Where the moved face or a wall runs through the rest of the solid (a thread's
                // flank pushed along its axis past the next turn, or out through the part's end
                // plane: ABC 00067941, 0007-00072291), the shell bounds no one volume; the volume
                // the face sweeps is joined to the solid instead, as for a laid wall.
                const crossing = plan.by && opts.startState && !laid ? shiftedFaceCrossing(mesh, before, moved) : null;
                if (laid || crossing) {
                    const sweep = sweptFreeform(mesh, moved, plan.by!);
                    // As the grow fallback: laid on it only as rule 20 or a curved-rail wall reads it, a declined join keeps the shift.
                    const shifted = crossing || grownFaceLaidOnFace(mesh, before, true) ? null : { json: mesh.toJSON(), top: moved.id };
                    restoreStart(mesh, opts.startState);
                    const declined: { detail?: string } = alone ? { detail: /* internal */ 'the part that folds back has too many edges to join' } : {};
                    const railSweep = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
                    if (!alone && joinSweptFreeform(mesh, face.id, plan.distance, sweep, railSweep, declined)) return { committed: true, validated: false };
                    if (shifted) {
                        mesh.fromJSON(shifted.json);
                        return { committed: true, validated: false, top: mesh.faces.get(shifted.top) ?? null };
                    }
                    return runsThrough(crossing ? 'through' : 'face', `${laid ?? crossing}; ${declined.detail ?? 'the exact Boolean has not loaded'}`);
                }
                return { committed: true, validated: false, top: moved };
            } catch (err) {
                if (!(err instanceof PatchPushRejection)) throw err;
                if (opts.startState) restoreStart(mesh, opts.startState);
                // A patch on a cylinder whose shift folds (a rod's wall past a half turn), pushed out:
                // the region between it and its image at the larger radius is joined on (ABC 00066670).
                const again = plan.distance > 0 ? mesh.faces.get(face.id) : undefined;
                const grown = again ? cylinderWallSweep(mesh, again, plan.distance) : null;
                const railSweep = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
                if (grown && fuseSweptFreeform(mesh, grown, railSweep)) return { committed: true, validated: false };
                refuseSaid(env, 'cannot-build', { message: sentences(say('cannot-build#patch-push')), detail: sentences(err.said) });
                return { committed: false, validated: false };
            }
        }

        case 'rail-sweep': {
            // ADR-026 §G slice 4 — past where the wall's outline keeps
            // its shape: a Boolean with the swept shell re-derives it.
            // ADR-014 Q2 as for the other through-style commits: a `−1`
            // void is resized, not swept.
            if (opts.operandSign() === '-1') {
                refuse(
                    env,
                    'through-void-wall',
                    sentences(say('through-void-wall', { through: 'outline' })),
                    /* internal */ 'A void\'s walls follow its authored size.',
                );
                return { committed: false, validated: false };
            }
            if (RAIL_SWEEP_HELD) {
                refuse(env, 
                    'not-in-build', sentences(say('not-in-build#rail-sweep')),
                    /* internal */ 'the Boolean sweep is held out of this build',
                );
                return { committed: false, validated: false };
            }
            const sweep = railSweepOrNull();
            if (!sweep) {
                refuse(env, 
                    'loading',
                    sentences(say('loading#rail-sweep')),
                    /* internal */ 'the BSP chunk has not landed',
                );
                return { committed: false, validated: false };
            }
            const result = sweep.sweepTrimmedRailFace(mesh, face, plan.distance);
            if (!result.ok) {
                const piece = pushRoundPiecePast(mesh, face, plan.distance, env, false); // a slot's round end, past the part's edge
                if (piece) return { committed: piece === 'done', validated: false };
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 'cannot-build', sentences(say('cannot-build#rail-sweep')), `${result.reason}: ${result.detail}`);
                return { committed: false, validated: false };
            }
            mesh.fromJSON(result.mesh.toJSON());
            return { committed: true, validated: false, top: null };
        }

        case 'sub-region-bump': {
            const hostFace = mesh.faces.get(plan.hostFaceId);
            const innerHe = mesh.halfEdges.get(plan.innerLoopHalfEdgeId);
            if (!hostFace || !innerHe) return { committed: false, validated: false };
            try {
                const { translatedFace } = extrudeFaceSubRegionBump(mesh, hostFace, innerHe, plan.distance);
                return { committed: true, validated: false, top: translatedFace };
            } catch (err) {
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 
                    'cannot-build', sentences(say('cannot-build#sub-region', { what: 'inset' })),
                    err instanceof Error ? err.message : String(err),
                );
                return { committed: false, validated: false };
            }
        }
    }
}

/** Past its slide's reach a cylinder wall is cut or fused by its offset ring (`pushCylinderWallPastReach`), as a flat face is carved or grown; else `said`. */
function pastSlideReach(mesh: HalfEdgeMesh, face: Face, distance: number, said: OffsetSaid, env: OffsetNoticeEnv): 'done' | 'refused' {
    const pushed = pushCylinderWallPastReach(mesh, face, distance, () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading'), (c, m, d) => refuse(env, c, m, d));
    if (pushed === 'unused') {
        const line = closedBandLineLimit(mesh, face, distance), limit = line ?? closedBandAxisLimit(mesh, face, distance);
        refuseSaid(env, 'too-far', limit === null ? said : offsetSaid(line === null ? 'offset/hole-past-axis' : 'offset/past-line', { limit: Math.abs(limit) }, env.formatDistance), limit === null ? undefined : [limit]);
    }
    return pushed === true ? 'done' : 'refused';
}

/**
 * Plan 101 Q8 (decisions 2026-10-02) — slide `face` by `distance`
 * along its normal, every face beside it keeping its plane (extended
 * or trimmed to meet it).
 *
 *  - `'done'`: the face moved; the mesh is valid.
 *  - `'refused'`: past the first edge that would vanish beside a wall
 *    that leans off the face, or a closed band's reach
 *    (`closedBandReach`). Said beside the prompt; untouched.
 *  - `'unavailable'`: the solve has no plan for this face (another
 *    kind of curved face beside it, a coplanar neighbor, a corner
 *    that would split) or its result is not a valid solid. The mesh
 *    is untouched and the caller takes the rigid move.
 *  - `'carve-instead'`: past where a corner sliding round a curved wall
 *    reaches the far end of the arc it bounds (`withArcSweepLimits`),
 *    where sliding on would fold the faces on that arc over themselves; or past
 *    the first event of a flat face whose walls stand square to it (`wallsStandSquare`),
 *    where the slide is the prism it sweeps, or lean, where `past.event` is then the frustum
 *    it sweeps on past it. Untouched, nothing said: the caller carves or extrudes instead.
 */
function slideFace(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    expectClosed: boolean,
    env: OffsetNoticeEnv,
    past?: { event?: PastEvent },
): 'done' | 'refused' | 'unavailable' | 'carve-instead' {
    const plan = planFaceExtend(mesh, face);
    if (!plan) return pushBandWithoutSlide(mesh, face, distance, env);
    const limit = planeMoveLimitAt(plan, distance);
    const out = !!limit?.arcRunsOut;
    const round = limit ? (out ? null : pushRoundEndPast(mesh, face, distance, expectClosed, env, planFaceExtend) ?? pushTurnedEndPast(mesh, face, distance, env)) ?? pushBesideRoundWallPast(mesh, face, distance, env) ?? pushRoundPiecePast(mesh, face, distance, env, out) : null;
    if (round) return round;
    if (out) return sliceBeneath(mesh, face, distance) ? 'done' : 'carve-instead'; // a prism would leave the round wall standing past the face
    if (limit?.curvedEdge) { // a straight edge collapses beside a curved path: a whole cylinder wall is cut or fused by its offset ring (ABC 00060586), any other face as where its slide is not valid, below
        const pushed = pushCylinderWallPastReach(mesh, face, distance, () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading'), (c, m, d) => refuse(env, c, m, d));
        if (pushed !== 'unused') return pushed ? 'done' : 'refused';
    } else if (limit) {
        const holed = pushHoledFacePast(mesh, face, plan, distance, env);
        if (holed !== null) return holed ? 'done' : 'refused';
        if (flatFaceNormal(mesh, face) && wallsStandSquare(mesh, face)) return 'carve-instead'; // the prism the slide sweeps goes on
        const said = moveRefusal(new PlaneResolveRejection(limit.reason, OUT_OF_RANGE), env.formatDistance, limit.t);
        // Beside a leaning wall: the frustum the slide sweeps on past the event is carved or grown (`OffsetPastEvent`).
        const event = past && flatFaceNormal(mesh, face) ? slidePastEvent(mesh, face, plan, distance, env, said) : null;
        if (event === 'refused') return 'refused';
        if (event) { past!.event = event; return 'carve-instead'; }
        if (sliceBeneath(mesh, face, distance) || pullRoundPast(mesh, face, distance)) return 'done';
        return pastSlideReach(mesh, face, distance, said, env);
    }
    // Past where a flat face's outline runs into itself beside a leaning wall: it goes on in parts, or no further.
    const leans = !!past && !wallsStandSquare(mesh, face), at = leans ? outlineMeetsItselfAt(mesh, face, plan, distance) : null;
    const outlineParts = (crosses = false): 'refused' | 'carve-instead' | null => {
        if (at === null && !(crosses && leans && flatFaceNormal(mesh, face))) return null;
        const said = moveRefusal(new PlaneResolveRejection('walls-meet', OUT_OF_RANGE), env.formatDistance, at);
        const event = slidePastEvent(mesh, face, plan, distance, env, said);
        if (event === null && at === null) return null;
        if (event === null) refuseSaid(env, 'too-far', said);
        if (event === null || event === 'refused') return 'refused';
        past!.event = event;
        return 'carve-instead';
    };
    let valid = false;
    // A face around already crossing itself under the band is the model's, not this slide's.
    const crossedBefore = finelyCrossingAround(mesh, mesh.getFaceVertices(face, 'outer'));
    const touchedBefore = selfTouchingAround(mesh, mesh.getFaceVertices(face, 'outer'));
    // Its two ends may both be sound where the outline ran through itself in between: two slots that pass one another.
    if (!limit && (at === null || Math.abs(at) >= Math.abs(distance) * (1 - APPROXIMATION_REL))) {
        const check = openEditCheck(mesh);
        applyPlaneMove(plan, distance);
        valid = check.validate('+1', expectClosed ? { expectClosed: true } : undefined).length === 0;
        if (!valid) applyPlaneMove(plan, 0);
    }
    if (!valid) {
        const beside = limit ? null : (face.innerLoops.length > 0 ? pushTurnedEndPast(mesh, face, distance, env) : null) ?? pushBesideRoundWallPast(mesh, face, distance, env) ?? pushRoundPiecePast(mesh, face, distance, env, false), holed = limit || beside ? null : pushHoledFacePast(mesh, face, plan, distance, env); // its outline run into a hole
        if (holed !== null) return holed ? 'done' : 'refused';
        const parted = limit ? null : beside ?? outlineParts(); // a cut wall holds its surface only as far as it goes, and cannot slide on
        if (parted) return parted;
        // A closed band has no carve to fall back on: past its reach it is cut or joined as a whole cylinder, or the ring it shrinks by (`closedBandPastReach`), else too far.
        const reach = closedBandReach(mesh, face, plan, distance, expectClosed);
        if (reach === 0) return (limit ? null : outlineParts(true)) ?? 'unavailable';
        return pastSlideReach(mesh, face, distance, moveRefusal(new PlaneResolveRejection('walls-meet', OUT_OF_RANGE), env.formatDistance, reach), env);
    }
    // A corner slid round an arc can swing a flat cap's straight seam
    // through the cap's other arc (rule 8g does not read a flat `ruled`
    // cap's loop): the faces on that arc would cross themselves, as past
    // `arcRunsOut`, so the face is carved instead. So too where the face
    // slid exactly onto a notch's wall: the side beside it then runs back
    // along itself, a bridge of no width no rule reads (fuzz hunt bucket
    // d288001ffe, run 45); carved, the solid parts in two there. So too
    // a micron short of a notch's far wall (same bucket, seed-57 rerun):
    // the carve's Boolean welds the micron.
    const corners = mesh.getFaceVertices(face, 'outer');
    if (flatFaceCrossingAround(mesh, corners) || [...facesAround(corners)].some((f) => faceFoldsBack(mesh, f) !== null)
        || [...finelyCrossingAround(mesh, corners)].some((id) => !crossedBefore.has(id))
        || [...selfTouchingAround(mesh, corners)].some((id) => !touchedBefore.has(id))) {
        applyPlaneMove(plan, 0);
        return outlineParts(true) ?? 'carve-instead'; // beside a leaning wall, what the slide sweeps: a prism would leave a ledge
    }
    reindexPlaneMove(mesh, plan);
    return 'done';
}

/**
 * ADR-095 amendment 2026-09-26 — move a solid's face IN PLACE, square
 * or slanted: `distance` along its normal (`offsetSurface`, the walls
 * stretch), then `shear` in its plane (the walls lean). Returns `false`, with the
 * mesh exactly as it was, when the face cannot be moved that way or a
 * neighboring face would leave its plane; the caller then takes its
 * fallback.
 */
function slantFaceInPlace(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    shear: Vector3,
    expectClosed: boolean,
): boolean {
    const before = mesh.toJSON();
    const wasPlanar = planarFacesAround(mesh, mesh.getFaceVertices(face, 'outer'));
    try {
        offsetSurface(mesh, face, distance, { expectClosed, componentSign: '+1' });
    } catch (err) {
        if (!isOffsetSurgeryFallback(err)) throw err;
        mesh.fromJSON(before);
        return false;
    }
    const moved = mesh.getFaceVertices(face, 'outer');
    if (shear.lengthSq() > 0) shearVertices(moved, shear);
    if (moveBendsNeighbor(mesh, moved, wasPlanar)) {
        mesh.fromJSON(before);
        return false;
    }
    return true;
}

// ─── Push of one face (ADR-078) ──────────────────────────────────────

/**
 * The void policy and the restore point of a face offset.
 * @internal
 */
export interface FaceOffsetPolicy {
    /**
     * The edited Context's sign, read only where ADR-014 Q2 applies: a
     * `−1` void refuses a push through its far wall or one that changes
     * its wall's outline (resize the void instead).
     */
    operandSign: () => '+1' | '-1';
    /** The mesh before the offset, put back when an executor fails part way. */
    startState?: unknown;
    /** What a square push does beside a face that leans off it; left out, a whole face's sides follow, but go straight beside one within a degree of level, as a part's do. */
    sides?: 'straight' | 'follow';
}

/**
 * What {@link executeOffsetPlan} did.
 *
 *  - `committed` — the mesh was changed (`false`: refused, said why).
 *  - `validated` — the executor already ran the full `validateMesh`
 *    postcondition (the `translate` path, inside `offsetSurface`).
 *  - `top` — the face that stands for the operand afterwards (selection
 *    contract S1): absent when the face moved in place and keeps its id;
 *    the face the executor made; `null` when none is known.
 * @internal
 */
export interface FaceOffsetExecution {
    committed: boolean;
    validated: boolean;
    top?: Face | null; /** Why the exact fuse declined, where the grown prism stands in its place: what an invalid result is told by. */ fuseDeclined?: string;
}
