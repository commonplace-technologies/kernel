/**
 * The Push of one face, executed (split out of `OffsetCore.ts`): {@link executeOffsetPlan} runs the plan `planOffset` chose —
 * extrude, slide, slant, carve a pocket — and the face-move helpers the
 * tool's preview also reads.
 */
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell, closeBottomFromNullFaceLoop, reverseFaceWindingByComponent } from '../half-edge/CuboidBuilder';
import { extrudeFaceNormal } from '../half-edge/CurvedSurfaceBuilders';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { flatFaceNormal, isClosedBandLoop } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { closedBandReach } from '../half-edge/ClosedBandReach';
import { moveRefusal } from '../half-edge/OffsetRefusalText';
import { isIntrinsicDiscFace, isIntrinsicPatchFace } from '../half-edge/HostPatchCore';
import { validateMesh } from '../half-edge/MeshValidator';
import { cutterSpanInAir, densifiedOuterBoundary, isRefittableRailWall, offsetFaceNormal, type OffsetPlan } from '../half-edge/OffsetPlan';
import { isOffsetSurgeryFallback, offsetSurface, removeSlabPushedThrough, type FaceTranslation } from '../half-edge/OffsetSurface';
import { PatchPushRejection, pushPatch } from '../half-edge/PatchPush';
import { PlaneResolveRejection, applyPlaneMove, isPlaneResolveRejection, planPlaneMove, planeMoveLimitAt, planeMoveReaches, reindexPlaneMove, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { composePolyhedralSyncIfReady, liveComposerReady } from '../half-edge/LiveComposer';
import { closedShellsBeside, collectShellFaces } from '../half-edge/ShellParts';
import { detectSubRegionDispatch } from '../half-edge/SubRegionDispatch';
import { wallAboveOutline } from '../half-edge/SubRegionReach';
import { carveDevelopedDiscThroughHost, cutterFrame, extrudeFaceSubRegionBump, healInscribedFace } from '../half-edge/SubRegionExtrude';
import { trimmedRailImplOrNull } from '../half-edge/TrimmedRailCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { sweepDirection, sweptFaceCutter } from '../half-edge/SweptFaceCutter';
import { carveCurvedFaceExactly, carveFlatFaceExactly, refusedFoldedCarve, hasCurvedFace, hasCurvedOutline, pushCylinderWallPastReach, seamedFace } from '../half-edge/ExactCarve';
import { islandOutlines, moatAroundIslands, nothingBehind } from '../half-edge/IslandMoat';
import { carveOnOpenSheetGrows, onOpenSheet } from '../half-edge/ShellParts';
import { fuseGrownPrism, fuseGrownPrismExactly, fuseSweptFreeform, grownFaceLaidOnFace, sweptFreeform, laidRefusal } from '../half-edge/GrownFaceOverlap';
import { isShiftableFreeform } from '../half-edge/FreeformShift';
import { facesAround, ruledStandingAround } from './RuledStanding';
import { type OffsetNoticeEnv, refuse, restoreStart, type OffsetSaid, refuseSaid } from './OffsetStepEnv';

/**
 * Translate every vertex in `vertices` by `shear` (ADR-095 amendment 2026-09-26).
 * @internal
 */
export function shearVertices(vertices: readonly Vertex[], shear: Vector3): void {
    for (const v of vertices) v.position.add(shear);
}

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

/** The refusal of a push no result of which keeps a flat face beside it paper (see `keptPaper`). */
const BENDS_PAPER = 'That push is too small to make cleanly: it would bend a flat face beside this one out of its plane. Try a larger distance.';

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
        if (mesh.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity)) ids.add(f.id);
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
        if (wasPlanar.has(f.id) && !mesh.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity)) return true;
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
 * Whether `face` is, or is drawn on (a `host-patch`
 * on), a wall the BSP Boolean's re-fit keeps on its surface
 * (`isRefittableRailWall`). A cut through one is carved by it.
 * @internal
 */
export function onCurvedRailWall(mesh: HalfEdgeMesh, face: Face): boolean {
    const wall = face.surface.kind === 'host-patch' ? mesh.faces.get(face.surface.hostFaceId) : face;
    return !!wall && isRefittableRailWall(wall);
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
    switch (plan.kind) {
        case 'reject':
            refuse(env, 'offset.rejected', plan.reason);
            return { committed: false, validated: false };

        case 'sketch-cap': {
            // 2D sketch — extrude in the dragged direction and backfill
            // the bottom cap from the boundary loop the kernel leaves
            // behind. Capture one outer-edge twin BEFORE
            // `extrudeFace` deletes the source face. Both directions.
            const baseOuterHE = face.outerLoop;
            if (!baseOuterHE || !baseOuterHE.twin) return { committed: false, validated: false };
            const baseOuterTwin = baseOuterHE.twin;
            const baseHoleTwins = face.innerLoops.map((h) => h.twin).filter((h): h is HalfEdge => !!h);
            // The base is the sketch's own surface where it is carried
            // by value (a Tangent Developable strip), not one rebuilt
            // from the loop.
            const baseSurface = face.surface;
            const made: { topFace?: Face } = {};
            const top = mesh.extrudeFace(face, extrudeDistanceAlongOutward(mesh, face, plan.distance), made);
            if (sheared) shearVertices(top, shear);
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
            if (plan.distance < 0) {
                reverseFaceWindingByComponent(collectShellFaces(baseOuterTwin));
            }
            return { committed: true, validated: false, top: made.topFace ?? null };
        }

        case 'grow': {
            // Outward push on a solid — `extrudeFace` re-walls into a
            // closed shell (no open bottom loop on a solid source).
            // ADR-095 amendment 2026-09-26 (rulings, same day): an
            // outward push moves the face in place — square, the walls
            // stretch; slanted, they lean — as the inward push does. No
            // new segment, no crease.
            // `offsetSurface` moves the face along its normal (the walls stretch), then the loop takes
            // the shear. A face it cannot move (holes, a sub-region, …) or a neighbor that would bend
            // falls back to the segment below, fused into the solid where it lays a wall on one beside it (rule 36c).
            const inPlace = canMoveFaceInPlace(face);
            // A ruled face beside it the move would twist off paper, or move
            // out from under its holes: the segment below instead.
            const standing = inPlace ? ruledStandingAround(mesh, mesh.getFaceVertices(face, 'outer')) : null;
            const beforeStanding = standing ? mesh.toJSON() : null;
            const stood = (): boolean => {
                if (!standing!.broken()) return true;
                mesh.fromJSON(beforeStanding!);
                return false;
            };
            if (inPlace && isStraightPush(shear, plan.distance)) {
                const slid = slideFace(mesh, face, plan.distance, expectClosed, env);
                if (slid === 'refused' || (slid === 'done' && (!standing || stood()))) return { committed: slid === 'done', validated: false };
            }
            if (inPlace && slantFaceInPlace(mesh, face, plan.distance, shear, expectClosed) && (!standing || stood())) {
                return { committed: true, validated: false };
            }
            {
                const target = inPlace ? mesh.faces.get(face.id) : face; // a declined move restored the mesh from JSON
                if (!target) return { committed: false, validated: false };
                // A closed band the slide declined: an extrude doubles its rims (isClosedBandLoop).
                if (isClosedBandLoop(mesh, target) && !flatFaceNormal(mesh, target)) {
                    refuse(env, 'offset.curved-push-unsupported', 'This curved wall cannot be pulled out where its ends are not square to it. Try pushing it in.');
                    return { committed: false, validated: false };
                }
                const made: { topFace?: Face } = {}, before = new Set(mesh.faces.keys());
                const base = mesh.getFaceVertices(target, 'outer')[0]?.position.clone();
                const top = mesh.extrudeFace(target, extrudeDistanceAlongOutward(mesh, target, plan.distance), made);
                if (sheared) shearVertices(top, shear);
                const laid = grownFaceLaidOnFace(mesh, before);
                if (laid) {
                    // Laid on its neighbor only as rule 20 or a curved-rail wall reads it: where the fuse
                    // declines, the grown prism stands for the validator to judge, as before it read them.
                    const grown = grownFaceLaidOnFace(mesh, before, true) ? null : { json: mesh.toJSON(), top: made.topFace?.id };
                    const keepGrown = (): FaceOffsetExecution => {
                        mesh.fromJSON(grown!.json);
                        return { committed: true, validated: false, top: (grown!.top && mesh.faces.get(grown!.top)) || null };
                    };
                    // A curved face's segment: the volume its top sweeps back to where it stood (no prism is built on it).
                    const swept = !sheared && base && top[0] && made.topFace && !flatFaceNormal(mesh, made.topFace)
                        ? sweptFreeform(mesh, made.topFace, top[0].position.clone().sub(base)) : null;
                    if (opts.startState) restoreStart(mesh, opts.startState);
                    const declined: { detail?: string } = {};
                    if (opts.startState && !sheared && fuseGrownPrism(mesh, target.id, plan.distance)) return { committed: true, validated: false };
                    if (grown && (!opts.startState || sheared || RAIL_SWEEP_HELD || railSweepOrNull() === null)) return keepGrown();
                    // The exact fuse not loaded yet: say so, never a different refusal than the loaded fuse gives (hands-on test F1, NIST CTC 01).
                    if (opts.startState && !sheared && !RAIL_SWEEP_HELD && railSweepOrNull() === null) {
                        refuse(env, 'offset.rail-sweep-loading', 'That push is still loading. Try the offset again in a moment.', 'the exact fuse has not loaded');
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
                            'offset.fuse-not-exact',
                            'That push would lay a wall on the wall beside it, and joining the two exactly is not supported on this part yet. Try a shorter distance.',
                            `(${laid}; ${declined.detail})`,
                        );
                    }
                    else { const why = laidRefusal(mesh, target.id); refuse(env, why.code, why.message, `(${laid})`); }
                    return { committed: false, validated: false };
                }
                return { committed: true, validated: false, top: made.topFace ?? null };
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
                // `SheetImprint`), bending the face out of its plane: then no
                // result keeps it paper, and the push is refused.
                if (!standing!.offPaper()) return { committed: true, validated: false, top: null };
                mesh.fromJSON(beforeStanding);
                refuse(env, 'offset.carve-not-exact', BENDS_PAPER, `(distance ${plan.distance}: a flat face beside it would be left bent out of its plane)`);
                return { committed: false, validated: false };
            };
            if (canMoveFaceInPlace(face) && isStraightPush(shear, plan.distance)) {
                const slid = slideFace(mesh, face, plan.distance, expectClosed, env);
                // Past where a corner runs round a curved edge: the face is carved.
                if (slid === 'arc-runs-out') return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env), validated: false, top: null };
                if (slid !== 'unavailable') return keptPaper({ committed: slid === 'done', validated: false });
            }
            const beforeTranslate = sheared ? mesh.toJSON() : null;
            const wasPlanar = sheared ? planarFacesAround(mesh, mesh.getFaceVertices(face, 'outer')) : new Set<string>();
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
            if (!sheared) return keptPaper({ committed: true, validated: true });
            {
                // The face of a solid slants: its neighbors shear with
                // it. A neighbor that would leave its plane (one not
                // meeting the face along a parallel edge — a gable beside
                // a roof slope) sends the offset to the composer pocket
                // instead, slanted the same way: the fallback the normal
                // translate already takes when it cannot move the face.
                const moved = mesh.getFaceVertices(face, 'outer');
                shearVertices(moved, shear);
                if (!moveBendsNeighbor(mesh, moved, wasPlanar)) return keptPaper({ committed: true, validated: false });
                mesh.fromJSON(beforeTranslate!);
                const restored = mesh.faces.get(face.id);
                if (!restored) return { committed: false, validated: false };
                return { committed: carvePocketIntoSolid(mesh, restored, plan.distance, shear, env), validated: false, top: null };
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
                refuse(env, 'offset.curved-push-unsupported', 'The tip of a cone cannot be pulled out that far on its own. Push it in, or select the whole solid to offset all of it.');
                return { committed: false, validated: false };
            }
            // Curved / holed / exotic inward — composer pocket, either
            // sign. NOT the Q2-rejectable wall-cross.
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
                    'offset.sub-region-failed',
                    'That circle could not be pushed back. Try a smaller distance.',
                    err instanceof Error ? err.message : String(err),
                );
                return { committed: false, validated: false };
            }
        }

        case 'through-cut':
            // Planar straight inward past the opposing wall. ADR-014
            // Q2: a `−1` void refuses an offset through its far wall.
            if (opts.operandSign() === '-1') {
                refuse(env, 
                    'offset.void-through-wall',
                    'Offsetting through a void\'s opposite wall is not supported. Resize the void instead.',
                    'A void\'s walls follow its authored size.',
                );
                return { committed: false, validated: false };
            }
            if (face.surface.kind === 'tangent-developable') {
                // A Tangent Developable slab's top pushed to or past its
                // base: the slab goes, as a box does. The composer would
                // carve the strip's surface into facets, so anything
                // short of the whole slab is refused.
                if (removeSlabPushedThrough(mesh, face)) return { committed: true, validated: false, top: null };
                refuse(env, 
                    'offset.strip-through-unsupported',
                    'This curved face cannot be pushed through what it stands on. Try a distance less than the thickness.',
                    '(a Tangent Developable top is carved only as a whole slab)',
                );
                return { committed: false, validated: false };
            }
            return { committed: carvePocketIntoSolid(mesh, face, plan.distance, shear, env), validated: false, top: null };

        case 'disc-through-cut': {
            // ADR-026 4c-8 — a circle on a curved wall pushed through:
            // drilled straight along its center normal. ADR-014 Q2 as
            // for the planar through-cut: a `−1` void refuses it.
            if (opts.operandSign() === '-1') {
                refuse(env, 
                    'offset.void-through-wall',
                    'Offsetting through a void\'s opposite wall is not supported. Resize the void instead.',
                    'A void\'s walls follow its authored size.',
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
                        refuse(env, 'offset.rail-drill-unavailable', 'That circle cannot be pushed through a trimmed curved wall in this build.', 'the Boolean drill is held out of this build');
                        return { committed: false, validated: false };
                    }
                    const drill = railSweepOrNull();
                    if (!drill) {
                        refuse(env, 'offset.rail-sweep-loading', 'That push is still loading. Try the offset again in a moment.', 'the BSP chunk has not landed');
                        return { committed: false, validated: false };
                    }
                    drill.drillDiscOnTrimmedRail(mesh, face);
                    return { committed: true, validated: false, top: null };
                }
                const { carved } = carveDevelopedDiscThroughHost(mesh, face);
                if (!carved) {
                    refuse(env, 
                        'offset.composer-loading',
                        'The solid engine is still loading. Try the offset again in a moment.',
                        '(polyhedral bridge not ready)',
                    );
                    return { committed: false, validated: false };
                }
                return { committed: true, validated: false, top: null };
            } catch (err) {
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 
                    'offset.through-cut-failed',
                    err instanceof Error && err.name === 'DevelopedTrimRejection'
                        ? err.message
                        : 'That circle could not be cut through the wall.',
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
            try {
                rail.offset(mesh, face, plan.distance);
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
                    'offset.rail-offset-failed',
                    err instanceof Error && err.name === 'TrimmedRailOffsetRejection'
                        ? err.message
                        : 'That curved face could not be offset. Try a smaller distance.',
                    err instanceof Error ? err.message : String(err),
                );
                return { committed: false, validated: false };
            }
        }

        case 'patch-push': {
            // A sphere or torus piece pushed on
            // its own: the same piece of the offset surface, walled.
            try {
                const before = new Set(mesh.faces.keys());
                const { face: moved } = pushPatch(mesh, face, plan.distance, plan.by);
                // A rigid shift (decision) walls each edge along the shift. Where the face
                // beside an edge lies along the shift too, that wall lies in its plane, on it or
                // folded against it (ABC 0007-00076768: a flange's curved end pushed out along its
                // side): the face beside must give way, so the volume the face sweeps is joined to
                // the solid instead, as the grow fallback joins its prism.
                const laid = plan.by && opts.startState ? grownFaceLaidOnFace(mesh, before) : null;
                if (laid) {
                    const sweep = sweptFreeform(mesh, moved, plan.by!);
                    // As the grow fallback: laid on it only as rule 20 or a curved-rail wall reads it, a declined join keeps the shift.
                    const shifted = grownFaceLaidOnFace(mesh, before, true) ? null : { json: mesh.toJSON(), top: moved.id };
                    restoreStart(mesh, opts.startState);
                    const declined: { detail?: string } = {};
                    const railSweep = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
                    if (fuseSweptFreeform(mesh, sweep, railSweep, declined)) return { committed: true, validated: false };
                    if (shifted) {
                        mesh.fromJSON(shifted.json);
                        return { committed: true, validated: false, top: mesh.faces.get(shifted.top) ?? null };
                    }
                    refuse(
                        env,
                        'offset.fuse-not-exact',
                        'That push would lay a wall on the face beside it, and joining the two exactly is not supported on this part yet. Try a shorter distance.',
                        `(${laid}; ${declined.detail ?? 'the exact Boolean has not loaded'})`,
                    );
                    return { committed: false, validated: false };
                }
                return { committed: true, validated: false, top: moved };
            } catch (err) {
                if (!(err instanceof PatchPushRejection)) throw err;
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 'offset.patch-push-refused', `That curved face cannot be pushed there: ${err.message}`, err.message);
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
                    'offset.void-through-wall',
                    'That push changes the outline of a void\'s wall, which is not supported. Resize the void instead.',
                    'A void\'s walls follow its authored size.',
                );
                return { committed: false, validated: false };
            }
            if (RAIL_SWEEP_HELD) {
                refuse(env, 
                    'offset.rail-sweep-unavailable',
                    'That curved face cannot be offset that far in this build. Try a smaller distance.',
                    'the Boolean sweep is held out of this build',
                );
                return { committed: false, validated: false };
            }
            const sweep = railSweepOrNull();
            if (!sweep) {
                refuse(env, 
                    'offset.rail-sweep-loading',
                    'That push is still loading. Try the offset again in a moment.',
                    'the BSP chunk has not landed',
                );
                return { committed: false, validated: false };
            }
            const result = sweep.sweepTrimmedRailFace(mesh, face, plan.distance);
            if (!result.ok) {
                if (opts.startState) restoreStart(mesh, opts.startState);
                refuse(env, 
                    'offset.rail-sweep-failed',
                    'That curved face could not be offset that far. Try a smaller distance.',
                    `${result.reason}: ${result.detail}`,
                );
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
                    'offset.sub-region-failed',
                    'That inset could not be pushed. Try a smaller distance.',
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
    if (pushed === 'unused') refuseSaid(env, 'offset.face-too-far', said);
    return pushed === true ? 'done' : 'refused';
}

/**
 * Plan 101 Q8 (decisions 2026-10-02) — slide `face` by `distance`
 * along its normal, every face beside it keeping its plane (extended
 * or trimmed to meet it).
 *
 *  - `'done'`: the face moved; the mesh is valid.
 *  - `'refused'`: past the first edge that would vanish, or a closed
 *    band's reach (`closedBandReach`). Said beside the prompt; untouched.
 *  - `'unavailable'`: the solve has no plan for this face (another
 *    kind of curved face beside it, a coplanar neighbor, a corner
 *    that would split) or its result is not a valid solid. The mesh
 *    is untouched and the caller takes the rigid move.
 *  - `'arc-runs-out'`: past where a corner sliding round a curved wall
 *    reaches the far end of the arc it bounds (`withArcSweepLimits`);
 *    sliding on would fold the faces on that arc over themselves.
 *    Untouched, nothing said: the caller carves or extrudes instead.
 */
function slideFace(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    expectClosed: boolean,
    env: OffsetNoticeEnv,
): 'done' | 'refused' | 'unavailable' | 'arc-runs-out' {
    const plan = planFaceExtend(mesh, face);
    if (!plan) return 'unavailable';
    const limit = planeMoveLimitAt(plan, distance);
    if (limit?.arcRunsOut) return 'arc-runs-out';
    if (limit) return pastSlideReach(mesh, face, distance, moveRefusal(new PlaneResolveRejection(limit.reason, 'out of range.'), env.formatDistance, limit.t), env);
    const check = openEditCheck(mesh);
    applyPlaneMove(plan, distance);
    const errors = check.validate('+1', expectClosed ? { expectClosed: true } : undefined);
    if (errors.length > 0) {
        applyPlaneMove(plan, 0);
        // A closed band has no carve to fall back on: past its reach it is cut or joined as a whole cylinder (`closedBandPastReach`), else too far.
        const reach = closedBandReach(mesh, face, plan, distance, expectClosed);
        if (reach === 0) return 'unavailable';
        return pastSlideReach(mesh, face, distance, moveRefusal(new PlaneResolveRejection('walls-meet', 'out of range.'), env.formatDistance, reach), env);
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

/**
 * Bug-bash — offset-into-solid via the polyhedral composer.
 *
 * ADR-078 fast-follow: `distance` is now an explicit parameter (the
 * `OffsetPlan`'s signed distance) rather than read from the tool's live
 * distance, so a scripted or headless offset (the Offset verb) carves at
 * the depth it asks for. Refusals go to `env.notify`.
 * @internal
 */
export function carvePocketIntoSolid(
    host: HalfEdgeMesh,
    face: Face,
    distance: number,
    shear: Vector3,
    env: OffsetNoticeEnv,
): boolean {
    // The cutter's outline is the face's DENSIFIED outer boundary, not
    // its corners: a corner outline chords every arc (the pocket would
    // not match the curved preview) and does not exist at all for a
    // monogon / digon face. Same winding as the outer loop, so
    // `addPolygonPrismShell`'s Newell normal is the face's outward
    // normal and the signed `distance` keeps its meaning.
    const corners: Vector3[] = densifiedOuterBoundary(host, face);
    if (corners.length < 3) {
        refuse(env, 'offset.degenerate-face', 'That face has too few corners to offset.', `(pocket carve needs ≥ 3 boundary points; got ${corners.length})`);
        return false;
    }

    // The cutter's far cap never lies in the plane of a host face: a push that ends on a far
    // wall comes out past it (`cutterSpanInAir`). Flush, it left that wall in place — a pocket
    // with a zero-thickness floor instead of a hole.
    //
    // An inscribed face (a window drawn on a wall) is cut with the whole cutter in general
    // position: the face is healed out of its host, so no cutter wall runs along a host edge, and
    // the cutter starts a margin outside the face (flush, it left the window behind as a zero-volume
    // shell off-axis). A whole face of a solid keeps the flush start: its cutter's walls lie in the
    // solid's walls. Both moves follow the sweep, slant included; the heal is undone if the carve fails.
    const nn = sweepDirection(corners);
    const reach = Math.abs(distance);
    const span = { lift: 0, depth: reach };
    const flat = !!flatFaceNormal(host, face);
    if (!flat && distance < 0 && onOpenSheet(host, face)) {
        // No solid behind a curved face of an open sheet to carve, and its grown segment is not built (`carveOnOpenSheetGrows`):
        // the Boolean ran on the sheet and refused for an unbalanced seam (ABC 0007 00073035).
        refuse(env, 'offset.curved-push-unsupported', 'That curved face is on an open surface, so there is no solid behind it to push into. Pushing in a curved face of an open surface is not supported yet.');
        return false;
    }
    const said = (c: string, m: string, d: string) => refuse(env, c, m, d);
    // A curved wall whose only cutter folds is refused before the cutter's span is measured.
    if (!flat && nn.lengthSq() > 0 && refusedFoldedCarve(host, face, nn, said)) return false;
    const exactFlat = flat && hasCurvedFace(host); // R1: carved exactly or refused, flush (no heal)
    const islands = flat && !exactFlat && distance < 0 ? islandOutlines(host, face) : []; // a pin in the face keeps its ground
    // R1 (`ExactCarve.ts`): curved faces kept; a curved outline on a flat solid carved flush, else composed; rail-wall windows re-fit (E2).
    const carver = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
    const flatOutline = flat && !exactFlat && distance < 0 && nn.lengthSq() > 0 && hasCurvedOutline(host, face)
        ? carveFlatFaceExactly(host, face, -cutterSpanInAir(host, face, nn, distance).depth, shear.lengthSq() > 0, carver, said)
        : 'unused';
    if (flatOutline !== 'unused') return flatOutline;
    let outline = corners;
    let beforeHeal: ReturnType<HalfEdgeMesh['toJSON']> | null = null;
    if (distance < 0 && nn.lengthSq() > 0) {
        const inAir = cutterSpanInAir(host, face, nn, distance);
        span.depth = inAir.depth;
        const window = !exactFlat && liveComposerReady() ? detectSubRegionDispatch(host, face) : null;
        if (window) {
            const snapshot = host.toJSON();
            if (healInscribedFace(host, face)) {
                // On a curved wall the cutter also starts above the wall
                // over the window (a cylinder bulges between a window's
                // corners): a cap of it left under the cutter's start
                // would come back as a loose sliver.
                const above = wallAboveOutline(host, window.hostFace, corners, nn);
                span.lift = inAir.lift + above;
                if (above > 0) {
                    // Its outline is not flat either: the cutter is the
                    // straight prism on the outline's shadow in the plane
                    // of its lowest point, so both its caps are flat.
                    const base = Math.min(...corners.map((c) => c.dot(nn)));
                    outline = corners.map((c) => c.clone().addScaledVector(nn, base - c.dot(nn)));
                }
                beforeHeal = snapshot;
            }
        }
    }
    const slantPerUnit = shear.clone().divideScalar(reach);
    const start = outline.map((c) => c.clone().addScaledVector(nn, span.lift).addScaledVector(slantPerUnit, -span.lift));
    const sweep = span.lift + span.depth;

    if (!flat && !(face.surface.kind === 'host-patch' && onCurvedRailWall(host, face))) {
        const carved = carveCurvedFaceExactly(host, face, nn, Math.sign(distance) * sweep, !beforeHeal && shear.lengthSq() === 0, carver, said);
        if (!carved && beforeHeal) host.fromJSON(beforeHeal);
        return carved;
    }
    const exact = exactFlat ? carveFlatFaceExactly(host, face, Math.sign(distance) * sweep, shear.lengthSq() > 0, carver, said) : 'unused';
    if (exact !== 'unused') return exact;
    let [sweptMesh, plain] = [new HalfEdgeMesh(), null as HalfEdgeMesh | null]; // a curved face sweeps as its own surface
    try {
        sweptMesh = sweptFaceCutter(host, face, nn, Math.sign(distance) * sweep, span.lift, shear) ?? sweptMesh;
        if (sweptMesh.faces.size === 0) addPolygonPrismShell(sweptMesh, start, Math.sign(distance) * sweep);
        // ADR-095 amendment 2026-09-26 — a slanted carve: the prism's far cap (every vertex off the
        // start plane) moves by the shear, so the cutter is the oblique prism the preview showed.
        if (shear.lengthSq() > 0) {
            const far = [...sweptMesh.vertices.values()].filter((v) =>
                Math.abs(v.position.clone().sub(start[0]).dot(nn)) > sweep / 2);
            // An unmoved cutter takes the shear itself, bit for bit.
            shearVertices(far, sweep === reach ? shear : slantPerUnit.clone().multiplyScalar(sweep));
        }
        if (islands.length > 0) {
            const moat = { nn, sign: Math.sign(distance), length: sweep, lift: span.lift, slantPerUnit };
            [plain, sweptMesh] = [sweptMesh, moatAroundIslands(sweptMesh, islands, moat, cutterFrame(start))];
        }
    } catch (err) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'offset.sweep-failed',
            'The offset volume could not be built. Try a different distance.',
            err instanceof Error ? err.message : String(err),
        );
        return false;
    }

    // A window drawn on a rail wall (a cylinder, a cone, a `trimmed-rail`
    // face) is carved by the BSP Boolean with the re-fit on, so the wall stays on its surface.
    // The wall itself pushed in stays with the compositor.
    if (face.surface.kind === 'host-patch' && onCurvedRailWall(host, face)) {
        if (RAIL_SWEEP_HELD) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'offset.rail-drill-unavailable',
                'That window cannot be pushed through a curved wall in this build.',
                'the Boolean carve is held out of this build',
            );
            return false;
        }
        const drill = railSweepOrNull();
        if (!drill) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'offset.rail-sweep-loading',
                'That push is still loading. Try the offset again in a moment.',
                'the BSP chunk has not landed',
            );
            return false;
        }
        try {
            drill.carveCutterRefitted(host, sweptMesh);
        } catch (err) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'offset.composer-failed',
                'The offset could not be cut into the solid. Try again, or use a different distance.',
                err instanceof Error ? err.message : String(err),
            );
            return false;
        }
        return true;
    }

    const solid = closedShellsBeside(host, face); // The composer takes closed shells only; open geometry rides beside them (ADR-110 D7).
    let result;
    try {
        // Composed in the cutter's own frame: its caps and walls, and the host faces they lie in, keep their planes through the composer's
        // float32 rounding wherever the solid sits. Shells that run through each other where it cuts (a soup's parts) are united if that is invalid.
        result = composePolyhedralSyncIfReady(solid.shells, sweptMesh, undefined, cutterFrame(start));
        if (result?.overlappingShells && validateMesh(result.mesh, '+1', { expectClosed: true }).length > 0) {
            result = composePolyhedralSyncIfReady(solid.shells, sweptMesh, undefined, cutterFrame(start), true);
        }
        const trial = plain ? composePolyhedralSyncIfReady(solid.shells, plain, undefined, cutterFrame(start))?.mesh : result?.mesh;
        if (distance < 0 && trial && nothingBehind(trial, corners[0], nn)) { // plan 101 Q8: nothing, or only what stands on the face, left
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(
                env,
                'offset.face-too-far',
                `Too far: that push would ${plain ? 'go through the' : 'remove the whole'} solid.`,
                `Offset: the solid behind the face is thinner than the push, so ${plain ? 'only what stands on the face' : 'nothing'} would be left.`,
            );
            return false;
        }
    } catch (err) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'offset.composer-failed',
            'The offset could not be cut into the solid. Try again, or use a different distance.',
            err instanceof Error ? err.message : String(err),
        );
        return false;
    }
    if (!result?.mesh) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'offset.composer-loading',
            'The solid engine is still loading. Try the offset again in a moment.',
            '(polyhedral bridge not ready)',
        );
        return false;
    }

    // Bug-bash — strip the `kind: 'interior'` tag from every face in the composed result.
    for (const f of result.mesh.faces.values()) if (f.kind === 'interior') f.kind = undefined;

    host.fromJSON(solid.carry(result.mesh).toJSON());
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
    top?: Face | null;
}
