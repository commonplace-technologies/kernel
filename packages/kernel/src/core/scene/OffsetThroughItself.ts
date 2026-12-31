/**
 * A push whose new walls run through its own solid (#860). Pushing a face
 * moves it and stands walls on its edges; where the slab it sweeps runs
 * into another part of the same solid (a face tilted over the solid's own
 * side), those walls pass through that side, and the shell crossed
 * itself, unnoticed: the faces share no edge, so only rule 45 sees them.
 *
 * Such a push is read again as what it means: the solid at the start
 * joined with the slab the face sweeps (an outward push), or cut by it
 * (an inward one), by the exact Boolean. The slab is the face's own copy
 * pushed alone, the same verb on a face that bounds nothing; of a face
 * that slid between faces that lean, what it swept between them. A Boolean
 * that declines leaves the push refused, as an invalid result is: a
 * shell through itself is never committed.
 *
 * Read only where the push swept (`facesThePushSwept`), and only when the
 * shell did not cross there before it (a mesh read from a file that
 * already ran through itself is pushed as it was). An open sheet pushed
 * through its own faces is cut the same way, less the faces it does not
 * have (`sheetThroughItself`).
 *
 * @module
 */
import { type Box3, Vector3 } from '../math/linear';
import { shellClassifier } from '../half-edge/ExactSolidClassify';
import { offsetFaceNormal } from '../half-edge/OffsetFaceBoundary';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { turnedEndSweep } from '../half-edge/ClosedBandPastReach';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { facesNearPush, facesThePushSwept, putSolidsBack, sheetFacesThePushSwept } from '../half-edge/PushJoinsSolids';
import { facesMeetImplOrNull, type FacesFilled, type FacesMeetImpl, type FacesMet } from '../half-edge/FacesMeetCore';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { faceIdsNamedInMesh, giveFaceIds } from '../half-edge/FaceIdKeep';
import { invalidResultRefusal } from '../half-edge/OffsetSelfCrossing';
import { pushCylinderWallPastReach, type CarverOrLoading, type ExactCarver } from '../half-edge/ExactCarve';
import type { FaceOffsetApplied, FaceOffsetInput } from './OffsetCore';
import { meshAtStart, restoreStart, type OffsetNoticeEnv } from './OffsetStepEnv';
import { sweptBesideRoundWall } from './BesideRoundWall';
import { wallsStandSquare } from './OffsetFaceWalls';
import { frustumSolid, slideFrustum } from './OffsetPastEvent';
import { planFaceExtend } from './OffsetPlanExecution';
import { movedAsOne, sweptOverFace } from './SweptOverFaces';
import { TOLERANCES } from '../math/KernelTolerances';
import { say, sentences } from '../messages/say';
import { commitImprintImplOrNull } from '../half-edge/CommitImprintCore';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { deleteFacesAndLeftovers } from '../half-edge/SheetCaps';
import { freeformSlab, pushCappedSheet } from './CappedSheetSlab';

/**
 * The most triangles the faces a push crossed may be read in, and of those
 * the most in reach of the push, for the push to be rebuilt by a Boolean;
 * past both the push is refused (#939).
 */
const REBUILD_MAX_TRIANGLES = 20_000;
const REBUILD_MAX_REACHED = 1000;

/**
 * What {@link pushThroughItself} did.
 * @internal
 */
export type ThroughItself =
    | { kind: 'clear' }
    | { kind: 'rebuilt'; top: FaceOffsetApplied['top'] }
    | { kind: 'refused'; code: string; message: string; detail: string }
    | { kind: 'loading' };

/**
 * After the push of `input.faceId` (the mesh as the push left it, the face
 * now `topId`, `startBox` its box before): `clear` when no wall runs
 * through its own solid; else the mesh is rebuilt from the start as the
 * solid joined with or cut by the slab (`rebuilt`), or restored to the
 * start (`refused`, `loading`). `apply` is the push itself, run on the
 * face's lone copy for its slab. `laid`, where the push left faces on each
 * other (a slot closed exactly), says so: never `clear` then.
 * @internal
 */
export function pushThroughItself(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    topId: string,
    startBox: Box3,
    carver: () => CarverOrLoading,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
    laid?: string,
): ThroughItself {
    const meet = facesMeetImplOrNull();
    if (meet && !laid && !mesh.faces.has(topId)) return joinedThroughItself(mesh, input, startBox, meet);
    const swept = facesThePushSwept(mesh, topId, startBox);
    if (laid && !(meet && swept)) return invalidPush(mesh, input, laid);
    if (!meet) return { kind: 'clear' };
    if (!swept) return sheetThroughItself(mesh, input, topId, startBox, meet, carver, apply);
    const met: FacesMet = new Map(), fills: FacesFilled = new Map();
    const crossings = [...meet.checkFacesMeet(mesh, { faces: swept, met, fills }), ...(laid ? [laid] : [])];
    const beside = facesBeside(mesh, topId);
    if (crossings.length === 0) {
        const over = sweptOverFace(mesh, meet, topId, input.distance, startBox, swept, beside, fills);
        if (!over) return { kind: 'clear' };
        crossings.push(`Face ${topId}: pushed over face ${over} of its own solid`);
    }
    const shifted = movedAsOne(mesh, topId, input.distance, startBox);
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    // Faces that crossed before the push: not this push's doing.
    const before = new Set([...swept].filter((id) => mesh.faces.has(id)));
    if (meet.checkFacesMeet(mesh, { faces: before }).length > 0) {
        if (laid) return invalidPush(mesh, input, laid);
        restoreStart(mesh, after);
        return { kind: 'clear' };
    }
    const refused = () => invalidPush(mesh, input, crossings[0], crossings);
    // An outward push whose union with the slab the exact Boolean declines: the refusal
    // the freeform shift gives for the same decline (ABC 00067941, a thread's flank face
    // pushed out through the next turn), not an invalid result.
    const notJoined = (why?: string): ThroughItself => input.distance > 0 && !laid
        ? {
            kind: 'refused', code: 'meets-wall', message: sentences(say('meets-wall#fuse', { beside: 'through' })),
            detail: `(${crossings[0]}${why ? `; ${why}` : ''})`,
        }
        : refused();
    // Faces read that finely (a thread's flanks) make a union the exact
    // Boolean works at for many minutes and then declines (#939): declined
    // at once, as it would be. Not a push that reaches a little of them: a thread's
    // own end pushed on past its flanks (ABC 0007 00075830) is joined in seconds.
    const sum = (of: 'read' | 'reached') => [...met.values()].reduce((a, m) => a + m[of], 0);
    if (sum('read') > REBUILD_MAX_TRIANGLES && sum('reached') > REBUILD_MAX_REACHED) return notJoined();
    const drill = carver();
    if (drill === 'loading') return { kind: 'loading' };
    const split = findSolidShells(mesh);
    const shell = split.solids.find((s) => s.has(input.faceId));
    const face = mesh.faces.get(input.faceId);
    // A round wall slid about its axis (a hole widened into a step's floor, ABC 00069162): cut or joined as past its slide's reach.
    if (drill && shell && face && !shifted) {
        const solid = solidPartOf(mesh, [shell]);
        const wall = solid.faces.get(input.faceId);
        if (wall && pushCylinderWallPastReach(solid, wall, input.distance, () => drill, () => undefined) === true && !meet.crossesAnew(solid, () => mesh)) {
            putSolidsBack(mesh, split, split.solids.filter((s) => s !== shell), solid);
            return { kind: 'rebuilt', top: mesh.faces.get(input.faceId) };
        }
    }
    // Slid, no wall of its own beside it: what it swept runs between the faces beside it, which may lean.
    const slid = !!face && beside.every((id) => mesh.faces.has(id)) && !wallsStandSquare(mesh, face, true);
    if (!drill || !shell || !face) return refused();
    const solid = solidPartOf(mesh, [shell]);
    // Over holes the solid fills already (a post stands in each), or leaves empty for a cut, the slab runs straight on: their walls would lie in the posts' own.
    const slab = slid ? leaningSlab(mesh, face, input.distance, drill) : slabOf(mesh, input, apply, holesAnswered(solid, input) ? 'outer' : 'all');
    if (!slab) return refused();
    const refusal = input.distance > 0 ? drill.fuseSolidExactly(solid, slab.mesh) : drill.carveCutterExactly(solid, slab.mesh);
    if (refusal) return notJoined(refusal.detail);
    if (meet.crossesAnew(solid, () => mesh)) return refused();
    // The slab's far cap stands for the pushed face: its id and its color.
    const top = solid.faces.get(slab.topId);
    if (top) {
        if (face.color !== undefined) top.color = face.color;
        if (slab.topId !== input.faceId) giveFaceIds(solid, new Map([[top, input.faceId]]), faceIdsNamedInMesh(solid));
    }
    putSolidsBack(mesh, split, split.solids.filter((s) => s !== shell), solid);
    return { kind: 'rebuilt', top: mesh.faces.get(input.faceId) };
}

/**
 * A push that joined its slab to the solid already, the pushed face's id gone with it: refused where the join left faces
 * passing through each other. The slab's side stands within the file's own error of the face beside it (ABC 0007 00072680:
 * a face 2 microns off its plane), too close to say on which side of it, and joining it again would say the same.
 */
function joinedThroughItself(mesh: HalfEdgeMesh, input: FaceOffsetInput, startBox: Box3, meet: FacesMeetImpl): ThroughItself {
    const crossings = meet.checkFacesMeet(mesh, { faces: facesNearPush(mesh, startBox, input.distance) });
    if (crossings.length === 0) return { kind: 'clear' };
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    // Faces that crossed before the push: not this push's doing.
    if (meet.checkFacesMeet(mesh, { faces: facesNearPush(mesh, startBox, input.distance) }).length === 0) {
        return { kind: 'refused', code: 'meets-wall', message: sentences(say('meets-wall#fuse', { beside: 'face' })), detail: `(${crossings[0]})` };
    }
    restoreStart(mesh, after);
    return { kind: 'clear' };
}

/** The mesh at its start again, and the push refused for the invalid result `errors` tell of. */
function invalidPush(mesh: HalfEdgeMesh, input: FaceOffsetInput, first: string, errors: readonly string[] = [first]): ThroughItself {
    restoreStart(mesh, input.startState);
    const why = invalidResultRefusal(mesh, input.faceId, errors);
    return { kind: 'refused', code: why.code, message: why.message, detail: `(${first})` };
}

/**
 * A push on an open sheet whose new walls run through the sheet's own
 * faces (an open box's end pushed in past a floor that leans up from it,
 * tool soak seed 29, 2026-12-24): the sheet has no inside for a Boolean
 * to cut the slab from. It is cut as a closed solid is, less the faces
 * the sheet does not have: the sheet's faces are cut where the walls
 * cross them, and what lies past them is removed ({@link cutPastSheet}).
 * Where that leaves no such part, or a sheet still through itself, the
 * push is refused, the mesh as it was, with the code of a push that runs
 * into another face (`reaches-far-wall`). A sheet that already ran
 * through itself there is pushed as it was.
 */
function sheetThroughItself(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    topId: string,
    startBox: Box3,
    meet: NonNullable<ReturnType<typeof facesMeetImplOrNull>>,
    carver: () => CarverOrLoading,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
): ThroughItself {
    const swept = sheetFacesThePushSwept(mesh, topId, startBox);
    if (!swept || meet.checkFacesMeet(mesh, { faces: swept }).length === 0) return { kind: 'clear' };
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    const before = new Set([...swept].filter((id) => mesh.faces.has(id)));
    if (meet.checkFacesMeet(mesh, { faces: before }).length > 0) {
        restoreStart(mesh, after);
        return { kind: 'clear' };
    }
    const startJSON = mesh.toJSON();
    const startFaces = new Set(mesh.faces.keys());
    const sweep = freeformSlab(mesh, input.faceId, input.distance);
    restoreStart(mesh, after);
    const shifted = sweep?.(mesh, topId) ?? null;
    if (cutPastSheet(mesh, startJSON, startFaces, meet)) return { kind: 'rebuilt', top: mesh.faces.get(topId) ?? mesh.faces.get(input.faceId) };
    restoreStart(mesh, input.startState);
    const drill = carver();
    if (drill === 'loading') return { kind: 'loading' };
    if (drill && pushCappedSheet(mesh, input.faceId, input.distance, drill, () => slabOf(mesh, input, apply) ?? shifted)) return { kind: 'rebuilt', top: mesh.faces.get(input.faceId) };
    restoreStart(mesh, input.startState);
    return {
        kind: 'refused', code: 'reaches-far-wall', message: sentences(say('reaches-far-wall')),
        detail: /* internal */ '(the push runs through a face of its own open sheet)',
    };
}

/**
 * The push left as the sheet's own faces cut where its walls cross them,
 * less what lies past them: the commit's imprint cuts the crossings, and
 * the part past them closes into shells of their own, wound inside out
 * (no solid winds that way): the part a closed solid's cut by the slab
 * leaves out. Those shells go, with the edges and corners only they used.
 * Only a shell the push made or cut is read (a face of it is not one the
 * sheet had at the start, `startFaces`; `startJSON` is that start).
 * `false` (the mesh in some state the caller restores) when the imprint
 * is not loaded, no such shell is left, or the result is not valid or
 * crosses itself where the start did not.
 */
function cutPastSheet(
    mesh: HalfEdgeMesh,
    startJSON: unknown,
    startFaces: ReadonlySet<string>,
    meet: NonNullable<ReturnType<typeof facesMeetImplOrNull>>,
): boolean {
    const impl = commitImprintImplOrNull();
    if (!impl) return false;
    impl.imprintCommitted(mesh, impl.subjectSince(mesh, startJSON));
    const inside = findSolidShells(mesh).solids.filter((shell) =>
        [...shell].some((id) => !startFaces.has(id))
        && computeSignedVolume(solidPartOf(mesh, [shell])) < 0);
    if (inside.length === 0) return false;
    deleteFacesAndLeftovers(mesh, new Set(inside.flatMap((shell) => [...shell])));
    return !meet.crossesAnew(mesh, () => meshAtStart(startJSON)) && validateMesh(mesh).length === 0;
}

/** The faces across the edges of `faceId`, holes' edges too. */
function facesBeside(mesh: HalfEdgeMesh, faceId: string): string[] {
    const face = mesh.faces.get(faceId);
    return face ? mesh.getFaceHalfEdges(face, 'all').flatMap((h) => (h.twin?.face && h.twin.face !== face ? [h.twin.face.id] : [])) : [];
}

/** Points read over a hole: this far in from its rim to its middle, and this far along the push. */
const INTO_A_HOLE = [0.02, 0.5, 1], ALONG_THE_PUSH = [0.02, 0.5, 0.98];

/** Whether, over every hole of the flat pushed face, `solid` is full as far as the push goes out, or empty as far as it goes in. */
function holesAnswered(solid: HalfEdgeMesh, input: FaceOffsetInput): boolean {
    const face = solid.faces.get(input.faceId!), normal = face?.surface.kind === 'planar' ? offsetFaceNormal(solid, face).normalize() : null;
    if (!face || !normal || face.innerLoops.length === 0) return false;
    const sideOf = shellClassifier(solid), side = input.distance > 0 ? 'in' : 'out';
    return face.innerLoops.every((_, i) => {
        const rim = solid.getFaceHalfEdges(face, i).flatMap((h) => sampleHalfEdgeUniform(h, 3, solid));
        const middle = rim.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(rim.length);
        return rim.every((p) => INTO_A_HOLE.every((into) => ALONG_THE_PUSH.every((along) => {
            const at = sideOf(p.clone().lerp(middle, into).addScaledVector(normal, along * input.distance));
            return at.kind === 'classified' && at.side === side;
        })));
    });
}

/**
 * What the slide of flat `face` by `distance` sweeps between faces that lean:
 * round an axis, between the cones beside it (`turnedEndSweep`); beside a round
 * wall that runs along an edge of it, round that wall (`sweptBesideRoundWall`); with
 * straight edges, the frustum of its outline (`slideFrustum`). `null` where neither is
 * built, or the face has a hole the frustum does not answer for.
 */
function leaningSlab(mesh: HalfEdgeMesh, face: Face, distance: number, drill: ExactCarver): { mesh: HalfEdgeMesh; topId: string } | null {
    const normal = flatFaceNormal(mesh, face)?.normalize(), at = mesh.getFaceVertices(face, 'outer')[0]?.position.clone();
    if (!normal || !at) return null;
    const turned = turnedEndSweep(mesh, face, distance);
    let solid: HalfEdgeMesh | null = null;
    if (turned) {
        if ('meetAt' in turned || !turned.less.every((part) => drill.carveCutterExactly(turned.whole, part) === null)) return null;
        solid = turned.whole;
    } else if (face.innerLoops.length === 0) {
        const round = sweptBesideRoundWall(mesh, face, distance);
        if (round && 'meetAt' in round) return null;
        const frustum = round ? null : slideFrustum(mesh, face, planFaceExtend(mesh, face), distance);
        solid = round?.solid ?? (frustum && frustumSolid(frustum, distance));
    }
    if (!solid) return null;
    const far = at.dot(normal) + distance, near = TOLERANCES.facePlanarity * Math.max(1, Math.abs(far));
    const top = [...solid.faces.values()].find((f) => flatFaceNormal(solid, f) && solid.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.dot(normal) - far) <= near));
    return top ? { mesh: solid, topId: top.id } : null;
}

/**
 * The slab the push of `input.faceId` sweeps: the face's lone copy (its
 * vertices duplicated, then everything else removed), pushed as `input`
 * says. `null` when the copy holds more than the face (another face or a
 * wire on its corners) or its push is refused (a curved face the push
 * cannot lay out as a slab on its own: (#915)). With `loops` `'outer'`, over its holes too.
 */
function slabOf(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
    loops: 'all' | 'outer' = 'all',
): { mesh: HalfEdgeMesh; topId: string } | null {
    const sheet = new (mesh.constructor as new () => HalfEdgeMesh)();
    sheet.fromJSON(mesh.toJSON());
    const face = sheet.faces.get(input.faceId)!;
    const map = sheet.duplicateEntitiesMapped(new Set(sheet.getFaceVertices(face, loops).map((v) => v.id)));
    const copyId = map.faces.get(input.faceId);
    sheet.deleteEntities(new Set([...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys()]));
    const copy = copyId ? sheet.faces.get(copyId) : undefined;
    if (!copy || sheet.faces.size !== 1) return null;
    for (const h of sheet.halfEdges.values()) if (h.face !== copy && h.twin?.face !== copy) return null;
    // The copy's edges are held exact: a read part's edge tolerance is capped by its
    // body's size (ADR-126 D2), which the lone face's is not, so the copy
    // would fail rule 35 for what the solid carries. The Boolean reads the
    // solid's own tolerances where the two meet.
    for (const h of sheet.halfEdges.values()) h.tol = undefined;
    const quiet: OffsetNoticeEnv = { notify: () => undefined, warn: () => undefined, formatDistance: String };
    const slab = (): { mesh: HalfEdgeMesh; topId: string } | null => {
        const r = apply(sheet, { ...input, faceId: copyId!, startState: snapshotForRestore(sheet) }, quiet);
        return r.applied && r.executed && r.top ? { mesh: sheet, topId: r.top.id } : null;
    };
    // A corner's is kept where the slab builds with it (a curve ends off the corner by as much), and dropped where not.
    const loose = [...sheet.vertices.values()].some((v) => v.tol !== undefined), kept = loose ? slab() : null;
    if (kept) return kept;
    for (const v of sheet.vertices.values()) v.tol = undefined;
    return slab();
}
