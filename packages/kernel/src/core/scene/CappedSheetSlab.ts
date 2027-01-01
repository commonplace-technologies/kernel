/**
 * A push on an open sheet that runs through the sheet's own faces, made as
 * the closed solid's: the sheet has no inside for a Boolean to join the
 * slab to or cut it from, so its open loops are capped (`capSheetLoops`),
 * the exact Boolean joins or cuts the slab the push sweeps, and what is
 * left of the caps is taken out again. A flat face's slab is its copy
 * pushed alone (`OffsetThroughItself`), a freeform face's the volume its
 * rigid shift sweeps (`sweptFreeform`; ABC 0007-00073035, half the wall of
 * an oval bore pushed in). A sheet with a loop no cap closes (ABC
 * 0007-00074440: an open end that winds back over itself) is joined with or
 * cut by the slab as it is, clear of its open ends.
 *
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findDisjointFaceShells, findSolidShells, meshUnionOfParts, solidPartOf } from '../half-edge/DisjointShells';
import type { CarverOrLoading, ExactCarver } from '../half-edge/ExactCarve';
import { faceIdsNamedInMesh, giveFaceIds } from '../half-edge/FaceIdKeep';
import { facesMeetImplOrNull } from '../half-edge/FacesMeetCore';
import { pushForwardPart } from '../half-edge/FoldedPush';
import { isShiftableFreeform } from '../half-edge/FreeformShift';
import { fuseSweptFreeform, sweptFreeform } from '../half-edge/GrownFaceOverlap';
import { closedShell } from '../half-edge/HingeLine';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { turnInsideOut } from '../half-edge/MirrorPlacement';
import { offsetFaceNormal } from '../half-edge/OffsetPlan';
import { putSolidsBack } from '../half-edge/PushJoinsSolids';
import { meshStoresRadialRing } from '../half-edge/RadialRingCore';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { capPieces, capSheetLoops, deleteFacesAndLeftovers } from '../half-edge/SheetCaps';
import { meshAtStart, restoreStart } from './OffsetStepEnv';

/**
 * The slab a push sweeps, and the face of it that stands for the pushed
 * one where it is known.
 * @internal
 */
export interface PushSlab {
    readonly mesh: HalfEdgeMesh;
    readonly topId?: string;
}

/**
 * The push of `faceId` by `distance` on the open sheet that holds it: the
 * sheet capped, `slab` (asked for once it is) joined or cut by the exact
 * Boolean, the caps' pieces taken out. Where a loop cannot be capped,
 * the sheet as it stands ({@link pushOpenSheet}). `false` (the mesh in some
 * state the caller restores) when there is no slab, the Boolean declines, or
 * the result is not valid or crosses itself where the sheet did not.
 * @internal
 */
export function pushCappedSheet(mesh: HalfEdgeMesh, faceId: string, distance: number, drill: ExactCarver, slab: () => PushSlab | null): boolean {
    const meet = facesMeetImplOrNull();
    const start = snapshotForRestore(mesh);
    const own = new Set(mesh.faces.keys());
    const caps = meet && capSheetLoops(mesh, faceId);
    if (meet && !caps) {
        restoreStart(mesh, start);
        return pushOpenSheet(mesh, faceId, distance, drill, slab, meet, start);
    }
    const face = mesh.faces.get(faceId);
    if (!meet || !caps || !face) return false;
    const split = findSolidShells(mesh);
    const shell = split.solids.find((s) => s.has(faceId));
    const swept = shell && slab();
    if (!shell || !swept) return false;
    const solid = solidPartOf(mesh, [shell]);
    // A sheet whose faces front its inside (a bore's wall) caps to a solid inside out: turned over for the
    // Boolean, where a push along the front cuts, and back.
    const inward = computeSignedVolume(solid) < 0;
    if (inward && turnInsideOut(solid)) return false;
    if ((distance > 0) !== inward ? drill.fuseSolidExactly(solid, swept.mesh) : drill.carveCutterExactly(solid, swept.mesh)) return false;
    if (inward && turnInsideOut(solid)) return false;
    nameTop(solid, swept, face);
    const pieces = capPieces(solid, caps, own);
    // No piece left: the push took the caps away whole, and the slab's walls close the part where they were.
    if (pieces.size > 0) deleteFacesAndLeftovers(solid, pieces);
    putSolidsBack(mesh, split, split.solids.filter((s) => s !== shell), solid);
    return !meet.crossesAnew(mesh, () => meshAtStart(start)) && validateMesh(mesh).length === 0;
}

/** The slab's far face in `result` stands for the pushed `face`: its id and its color. */
function nameTop(result: HalfEdgeMesh, slab: PushSlab, face: Face): void {
    const top = slab.topId === undefined ? undefined : result.faces.get(slab.topId);
    if (!top) return;
    if (face.color !== undefined) top.color = face.color;
    if (top.id !== face.id) giveFaceIds(result, new Map([[top, face.id]]), faceIdsNamedInMesh(result));
}

/**
 * `edit` made on the open sheet that holds `faceId` alone, a copy, which is
 * then put in `mesh` in its place; the other sheets and solids of `mesh`
 * stay as they are. `false`, `mesh` untouched, where `edit` declines, and
 * where sheets meet along an edge of more than two uses.
 * @internal
 */
export function onSheetAlone(mesh: HalfEdgeMesh, faceId: string, edit: (sheet: HalfEdgeMesh) => boolean): boolean {
    const parts = meshStoresRadialRing(mesh) ? [] : findDisjointFaceShells(mesh);
    const own = parts.find((s) => s.has(faceId));
    if (!own) return false;
    const without = (faces: ReadonlySet<string>) => { const part = mesh.clone(); deleteFacesAndLeftovers(part, faces); return part; };
    const sheet = without(new Set([...mesh.faces.keys()].filter((id) => !own.has(id))));
    if (!edit(sheet)) return false;
    // Without the sheet's faces: the other parts, and the loose wires, which `sheet` holds too where there are any (its Boolean then declines).
    mesh.fromJSON((parts.length > 1 ? meshUnionOfParts(sheet, [without(own)]) : sheet).toJSON());
    return true;
}

/**
 * {@link pushCappedSheet} without the caps: the slab joined to or cut from
 * the open sheet itself. The exact Boolean refuses it where the slab
 * reaches the sheet's open edge.
 */
function pushOpenSheet(
    mesh: HalfEdgeMesh, faceId: string, distance: number, drill: ExactCarver, slab: () => PushSlab | null, meet: NonNullable<ReturnType<typeof facesMeetImplOrNull>>, start: unknown,
): boolean {
    const swept = slab();
    return !!swept && onSheetAlone(mesh, faceId, (sheet) => {
        const face = sheet.faces.get(faceId)!;
        if (distance > 0 ? drill.fuseSolidExactly(sheet, swept.mesh) : drill.carveCutterExactly(sheet, swept.mesh)) return false;
        nameTop(sheet, swept, face);
        return true;
    }) && !meet.crossesAnew(mesh, () => meshAtStart(start)) && validateMesh(mesh).length === 0;
}

/**
 * What the freeform face `faceId` of `mesh`, as it is before a push by
 * `distance`, sweeps on its rigid shift: read pushed out off the shifted
 * face `topId` of the mesh the push left (`sweptFreeform`), pushed in off
 * the face where it stands. `null` for a face no such shift moves.
 * @internal
 */
export function freeformSlab(mesh: HalfEdgeMesh, faceId: string, distance: number): ((after: HalfEdgeMesh, topId: string) => PushSlab | null) | null {
    const face = mesh.faces.get(faceId);
    if (!face || !isShiftableFreeform(face)) return null;
    const by = offsetFaceNormal(mesh, face).normalize().multiplyScalar(distance);
    const inward = distance < 0 ? sweptInward(mesh, face, by) : null;
    return (after, topId) => {
        const moved = after.faces.get(topId);
        const sweep = distance < 0 ? inward : moved ? sweptFreeform(after, moved, by) : null;
        return sweep && { mesh: sweep };
    };
}

/** What `face` sweeps shifted by `by` against its front: the part of it on its front, where it folds back over itself along `by`. */
function sweptInward(mesh: HalfEdgeMesh, face: Face, by: Vector3): HalfEdgeMesh | null {
    const scratch = mesh.clone(), back = by.clone().negate();
    const part = pushForwardPart(scratch, scratch.faces.get(face.id)!, back.clone().normalize(), (ahead) => sweptFreeform(scratch, ahead, back) ?? false);
    return (part === 'unused' ? sweptFreeform(mesh, face, back) : part) || null;
}

/**
 * `sweep`, what the freeform face `faceId` swept on its rigid shift by
 * `distance`, joined to its closed solid ({@link fuseSweptFreeform}), or on
 * an open sheet to the sheet capped ({@link pushCappedSheet}). `false`, the
 * mesh as it was, where it is not built.
 * @internal
 */
export function joinSweptFreeform(
    mesh: HalfEdgeMesh, faceId: string, distance: number, sweep: HalfEdgeMesh | null, carver: () => CarverOrLoading, declined: { detail?: string },
): boolean {
    const face = mesh.faces.get(faceId);
    if (!face || closedShell(mesh, face)) return fuseSweptFreeform(mesh, sweep, carver, declined);
    const drill = carver();
    const slab = distance < 0 ? freeformSlab(mesh, faceId, distance)?.(mesh, faceId) : sweep && { mesh: sweep };
    if (!drill || drill === 'loading' || !slab) return false;
    const start = snapshotForRestore(mesh);
    if (pushCappedSheet(mesh, faceId, distance, drill, () => slab)) return true;
    restoreStart(mesh, start);
    declined.detail = /* internal */ 'the sheet capped does not build it either';
    return false;
}
