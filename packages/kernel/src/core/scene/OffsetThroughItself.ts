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
 * pushed alone, the same verb on a face that bounds nothing. A Boolean
 * that declines leaves the push refused, as an invalid result is: a
 * shell through itself is never committed.
 *
 * Read only where the push swept (`facesThePushSwept`), and only when the
 * shell did not cross there before it (a mesh read from a file that
 * already ran through itself is pushed as it was).
 *
 * @module
 */
import type { Box3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { facesThePushSwept, putSolidsBack, sheetFacesThePushSwept } from '../half-edge/PushJoinsSolids';
import { facesMeetImplOrNull } from '../half-edge/FacesMeetCore';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { faceIdsNamedInMesh, giveFaceIds } from '../half-edge/FaceIdKeep';
import { invalidResultRefusal } from '../half-edge/OffsetSelfCrossing';
import type { CarverOrLoading } from '../half-edge/ExactCarve';
import type { FaceOffsetApplied, FaceOffsetInput } from './OffsetCore';
import { restoreStart, type OffsetNoticeEnv } from './OffsetStepEnv';
import { say, sentences } from '../messages/say';

/**
 * The most triangles the faces a push crossed may be read in for the push
 * to be rebuilt by a Boolean; past it the push is refused (#939).
 */
const REBUILD_MAX_TRIANGLES = 20_000;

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
 * face's lone copy for its slab.
 * @internal
 */
export function pushThroughItself(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    topId: string,
    startBox: Box3,
    carver: () => CarverOrLoading,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
): ThroughItself {
    const meet = facesMeetImplOrNull();
    if (!meet) return { kind: 'clear' };
    const swept = facesThePushSwept(mesh, topId, startBox);
    if (!swept) return sheetThroughItself(mesh, input, topId, startBox, meet);
    const met = new Map<string, number>();
    const crossings = meet.checkFacesMeet(mesh, { faces: swept, met });
    if (crossings.length === 0) return { kind: 'clear' };
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    // Faces that crossed before the push: not this push's doing.
    const before = new Set([...swept].filter((id) => mesh.faces.has(id)));
    if (meet.checkFacesMeet(mesh, { faces: before }).length > 0) {
        restoreStart(mesh, after);
        return { kind: 'clear' };
    }
    const refused = (): ThroughItself => {
        const why = invalidResultRefusal(mesh, input.faceId, crossings);
        return { kind: 'refused', code: why.code, message: why.message, detail: `(${crossings[0]})` };
    };
    // An outward push whose union with the slab the exact Boolean declines: the refusal
    // the freeform shift gives for the same decline (ABC 00067941, a thread's flank face
    // pushed out through the next turn), not an invalid result.
    const notJoined = (why?: string): ThroughItself => input.distance > 0
        ? {
            kind: 'refused', code: 'meets-wall', message: sentences(say('meets-wall#fuse', { beside: 'through' })),
            detail: `(${crossings[0]}${why ? `; ${why}` : ''})`,
        }
        : refused();
    // Faces read that finely (a thread's flanks) make a union the exact
    // Boolean works at for many minutes and then declines (#939): declined
    // at once, as it would be.
    if ([...met.values()].reduce((a, b) => a + b, 0) > REBUILD_MAX_TRIANGLES) return notJoined();
    const drill = carver();
    if (drill === 'loading') return { kind: 'loading' };
    const split = findSolidShells(mesh);
    const shell = split.solids.find((s) => s.has(input.faceId));
    const face = mesh.faces.get(input.faceId);
    const slab = face && slabOf(mesh, input, apply);
    if (!drill || !shell || !face || !slab) return refused();
    const solid = solidPartOf(mesh, [shell]);
    const refusal = input.distance > 0 ? drill.fuseSolidExactly(solid, slab.mesh) : drill.carveCutterExactly(solid, slab.mesh);
    if (refusal) return notJoined(refusal.detail);
    if (meet.checkFacesMeet(solid).length > 0) return refused();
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
 * A push on an open sheet whose new walls run through the sheet's own
 * faces (an open box's end pushed in past its floor, tool soak seed 29,
 * 2026-12-24): the sheet has no inside for a Boolean to cut the slab from,
 * and the commit's imprint would close the part past the crossing into a
 * shell of its own, wound inside out. Refused, the mesh as it was, with
 * the code of a push that runs into another face (`reaches-far-wall`); a
 * sheet that already ran through itself there is pushed as it was. A
 * closed solid pushed the same way is cut by the slab (above).
 */
function sheetThroughItself(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    topId: string,
    startBox: Box3,
    meet: NonNullable<ReturnType<typeof facesMeetImplOrNull>>,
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
    return {
        kind: 'refused', code: 'reaches-far-wall', message: sentences(say('reaches-far-wall#open-surface')),
        detail: /* internal */ '(the push runs through a face of its own open sheet)',
    };
}

/**
 * The slab the push of `input.faceId` sweeps: the face's lone copy (its
 * vertices duplicated, then everything else removed), pushed as `input`
 * says. `null` when the copy holds more than the face (another face or a
 * wire on its corners) or its push is refused (a curved face the push
 * cannot lay out as a slab on its own: (#915)).
 */
function slabOf(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
): { mesh: HalfEdgeMesh; topId: string } | null {
    const sheet = new (mesh.constructor as new () => HalfEdgeMesh)();
    sheet.fromJSON(mesh.toJSON());
    const face = sheet.faces.get(input.faceId)!;
    const map = sheet.duplicateEntitiesMapped(new Set(sheet.getFaceVertices(face).map((v) => v.id)));
    const copyId = map.faces.get(input.faceId);
    sheet.deleteEntities(new Set([...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys()]));
    const copy = copyId ? sheet.faces.get(copyId) : undefined;
    if (!copy || sheet.faces.size !== 1) return null;
    for (const h of sheet.halfEdges.values()) if (h.face !== copy && h.twin?.face !== copy) return null;
    // The copy is held exact: a read part's edge tolerance is capped by its
    // body's size (ADR-126 D2), which the lone face's is not, so the copy
    // would fail rule 35 for what the solid carries. The Boolean reads the
    // solid's own tolerances where the two meet.
    for (const h of sheet.halfEdges.values()) h.tol = undefined;
    for (const v of sheet.vertices.values()) v.tol = undefined;
    const quiet: OffsetNoticeEnv = { notify: () => undefined, warn: () => undefined, formatDistance: String };
    const r = apply(sheet, { ...input, faceId: copyId!, startState: snapshotForRestore(sheet) }, quiet);
    if (!r.applied || !r.executed || !r.top) return null;
    return { mesh: sheet, topId: r.top.id };
}
