/**
 * The push's grow fallback (`extrudeFace` when the face cannot slide)
 * builds a prism on the face, whatever stands beside it. Beside another
 * part of the same solid, the prism's walls can lie on that solid's walls,
 * facing them (a box standing on another's side, its bottom pushed down
 * past the wall it meets, 2026-11-17): the shell is then no surface, and
 * every other validator rule passes it. Rule 36c (`CoincidentFaces.ts`,
 * opt-in) reads that; the fallback asks it about the faces it made, and
 * where one lies on a wall beside it, fuses the prism into the solid
 * instead ({@link fuseGrownPrism}), or refuses where it cannot.
 *
 * @module
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { hasRails, isRuledChain } from './FaceSurface';
import { addPolygonPrismShell } from './CuboidBuilder';
import { closedShellsBeside, onOpenSheet } from './ShellParts';
import { composeAssemblySyncIfReady } from './LiveComposer';
import { coincidentFacesImplOrNull } from './CoincidentFacesCore';
import { checkCoplanarFold } from './CoplanarFold';
import { freeformSweep } from './FreeformShift';
import { flatFaceNormal } from './FaceRegion';
import { grownWallOnCurvedFace } from './GrownWallOnCurvedFace';
import { densifiedLoop } from './FaceRegionLoop';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { concentricWallSector, extrudedWallPrism, flatFacePrism, innerLoopShaft, standingLoops, type CarverOrLoading, type ExactCarver } from './ExactCarve';
import { scaleFor } from '../math/ScaleRelativeTolerance';

/**
 * Rule 36c's first report that names a face not in `before` (one the
 * extrude made), or `null`. A face pair that overlapped before the push
 * is not the push's to refuse. Reports nothing until rule 36 has loaded.
 * `plainOnly`: only an overlap of two faces flat by kind (a planar face, a
 * ruled chain, straight rails), the overlaps the push refused before it
 * read curved rails and rule 20: where joining the solids exactly declines
 * on one of the others, the push keeps its result for the validator to
 * judge, as it did then (rule 20 is opt-in). A wall laid on a curved face
 * beside it (`grownWallOnCurvedFace`) is read either way: no rule reads it.
 * @internal
 */
export function grownFaceLaidOnFace(mesh: HalfEdgeMesh, before: ReadonlySet<string>, plainOnly = false): string | null {
    const errors = coincidentFacesImplOrNull()?.checkCoincidentFaces(mesh, { flatOverlap: true }) ?? [];
    for (const e of errors) {
        const m = /^Faces ([^\s:]+) and ([^\s:]+): \[rule36\] overlap in one plane/.exec(e);
        if (!m || (before.has(m[1]) && before.has(m[2]))) continue;
        if (plainOnly && [m[1], m[2]].some((id) => curvedRails(mesh.faces.get(id)))) continue;
        return e;
    }
    // A wall laid back to back on a curved face beside it: no rule reads it, so it is never kept for the validator to judge.
    const onCurved = grownWallOnCurvedFace(mesh, before);
    if (onCurved) return onCurved;
    if (plainOnly) return null;
    // Rule 20: a wall the extrude made folded back on the face across its
    // edge, the two within the planarity band read as an angle: a wall of
    // the prism standing a hair inside a wall of the solid that leans off
    // it (Thingi 1120770: 0.05° apart over the push, so 36c's band does
    // not hold them in one plane), the same collision as one laid on it.
    const made: HalfEdge[] = [];
    for (const f of mesh.faces.values()) if (!before.has(f.id)) made.push(...mesh.getFaceHalfEdges(f, 'all'));
    return checkCoplanarFold(mesh, new Set(), made).errors[0] ?? null;
}

/** A face on two rails not both straight (36c reads it where it lies flat). */
function curvedRails(face: Face | undefined): boolean {
    const s = face?.surface;
    return !!s && hasRails(s) && !(s.railA.curve.type === 'line' && s.railB.curve.type === 'line');
}

/**
 * The refusal for a grown segment laid on a face beside it that could not
 * be fused (`fuseGrownPrism`). On a solid the result would not be a valid
 * solid. On an open sheet there is no solid to fuse the segment into: the
 * two faces would have to be merged in their plane, which Offset does not
 * do yet, so the push is refused as not supported, with that reason.
 * @internal
 */
export function laidRefusal(mesh: HalfEdgeMesh, faceId: string): { code: string; message: string } {
    const face = mesh.faces.get(faceId);
    return face && onOpenSheet(mesh, face)
        ? { code: 'meets-wall', message: sentences(say('meets-wall#open-surface')) }
        : { code: 'meets-wall', message: sentences(say('push.wall-on-wall')) };
}

/**
 * The grow fallback's prism fused into the solid instead: the mesh is
 * back at its start (the caller restored it), the prism on face `faceId`
 * pushed `distance` along its outward normal is built on its own (less a
 * shaft through each hole in the face, so the hole goes on up through it),
 * and the solid's closed shells and it are composed as one, so the area
 * the prism's wall shares with the wall beside it becomes interior. Flat,
 * straight-edged faces of solids whose faces are all flat and
 * straight-edged only (the composer would facet a curved one); `false`
 * (the mesh untouched) for any other, or a composer that is not ready or
 * fails. `prismOf` builds the solid fused instead of the prism (a face
 * grown past the first event of its slide: the frustums the slide sweeps),
 * already less its holes where `drilled`.
 * @internal
 */
export function fuseGrownPrism(mesh: HalfEdgeMesh, faceId: string, distance: number, prismOf?: () => HalfEdgeMesh | null, drilled = false): boolean {
    const face = mesh.faces.get(faceId);
    if (!face || !isStraightFlat(mesh, face)) return false;
    const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position.clone());
    const normal = newellNormal(corners);
    if (!normal) return false;
    try {
        const solid = closedShellsBeside(mesh, face);
        // The composer re-tessellates what it composes: a curved face anywhere
        // in the shells would come back faceted (decision 2026-10-18), so fuse flat solids only.
        if (![...solid.shells.faces.values()].every((f) => isStraightFlat(solid.shells, f))) return false;
        let prism: HalfEdgeMesh | undefined = prismOf ? prismOf() ?? undefined : new HalfEdgeMesh();
        if (!prism) return false;
        if (!prismOf) addPolygonPrismShell(prism, corners, distance);
        // A hole in the face goes on up through the prism: its shaft, from `distance` behind the
        // face to twice it in front (no cap shared with the prism), wound as the outline is.
        // What stands in the face is joined whole to a solid of its own shape: a shaft would leave a gap over a low one.
        const standing = prismOf ? standingLoops(mesh, face) : [];
        const shafts = (drilled ? [] : face.innerLoops.filter((_, i) => !standing.includes(i))).map((start) => {
            const shaft = new HalfEdgeMesh();
            const ring = loopVertices(start).map((p) => p.clone().addScaledVector(normal, -distance)).reverse();
            addPolygonPrismShell(shaft, ring, 3 * distance);
            return shaft;
        });
        if (shafts.length > 0) prism = composeAssemblySyncIfReady([prism], shafts.map((shaft) => ({ mesh: shaft })))?.mesh;
        const fused = prism ? composeAssemblySyncIfReady([solid.shells, prism], [])?.mesh : undefined;
        if (!fused) return false;
        mesh.fromJSON(solid.carry(fused).toJSON());
        return true;
    } catch {
        return false;
    }
}

/** The positions of the loop `start` begins, walked by `next`. */
function loopVertices(start: HalfEdge): Vector3[] {
    const out: Vector3[] = [];
    const seen = new Set<HalfEdge>();
    for (let h: HalfEdge | null = start; h && !seen.has(h); h = h.next) {
        seen.add(h);
        out.push(h.vertex.position);
    }
    return out;
}

/**
 * {@link fuseGrownPrism} for a solid with curved faces, which the composer
 * would facet. On flat face `faceId`: the prism on it (its outline exact,
 * arcs included), less the shaft of each inner loop of the face (a hole
 * goes on up through the prism; a boss standing in the face is left as it
 * stands). On a curved wall that is an extrusion pushed square to its
 * rulings (a half-cylinder end of a slot, ABC 00066103): the volume it
 * sweeps, its own surface kept (`extrudedWallPrism`). Unioned into the
 * solid by the exact Boolean (the re-fitted BSP after it where that keeps
 * every face on its surface). `false`, the mesh untouched, when no exact
 * prism can be built, the carver is not loaded, or the Boolean refuses.
 * `declined.detail` is then set to why, when the fuse was tried on a loaded
 * carver: no exact prism, or the Boolean's refusal (the caller's typed
 * `meets-wall`). `swept`: where no prism is built on a curved
 * face (a ruled wall of curved rails not pushed square to its rulings),
 * the volume the grown segment's top sweeps back to the face
 * ({@link sweptFreeform}), its surfaces kept (ABC 0007-00079111).
 * @internal
 */
export function fuseGrownPrismExactly(
    mesh: HalfEdgeMesh, faceId: string, distance: number, carver: () => CarverOrLoading, declined?: { detail?: string }, swept?: HalfEdgeMesh | null,
): boolean {
    const face = mesh.faces.get(faceId);
    const drill = face ? carver() : null;
    if (!face || !drill || drill === 'loading') return false;
    try {
        const prism = grownPrism(mesh, face, distance, drill) ?? swept ?? null;
        const refusal = prism ? drill.fuseSolidExactly(mesh, prism) : { emptied: false, detail: /* internal */ `no exact prism grows on the ${face.surface.kind} face` };
        if (refusal && declined) declined.detail = refusal.detail;
        return refusal === null;
    } catch (e) {
        if (declined) declined.detail = e instanceof Error ? e.message : String(e);
        return false;
    }
}

/**
 * A round wall pushed out whose straight shift folds back over itself (it
 * turns past a half turn: ABC 00068336, the inner side of an engraved
 * arrow): the ring it grows by, about its own axis (`concentricWallSector`),
 * unioned into the solid by the exact Boolean, as that ring is cut where
 * the wall is pushed in. `false`, the mesh untouched, for any other face,
 * and where the Boolean refuses or is not loaded.
 * @internal
 */
export function fuseRingOfRoundWall(mesh: HalfEdgeMesh, face: Face, distance: number, carver: () => CarverOrLoading): boolean {
    if (flatNormal(mesh, face)) return false;
    const along = newellNormal(densifiedLoop(mesh, mesh.getFaceHalfEdges(face, 'outer')));
    if (!along || extrudedWallPrism(mesh, face, along, distance)) return false;
    const ring = concentricWallSector(mesh, face, along, distance);
    const drill = ring ? carver() : null;
    return !!ring && !!drill && drill !== 'loading' && drill.fuseSolidExactly(mesh, ring) === null;
}

/**
 * The volume a freeform face sweeps on a rigid shift, read off the shift
 * just made: `moved` is the face where the shift put it, `by` the shift
 * (`freeformSweep` from the moved face back along `-by`, into the swept
 * volume, so its shell faces outward). `null` where no exact sweep is
 * built.
 * @internal
 */
export function sweptFreeform(mesh: HalfEdgeMesh, moved: Face, by: Vector3): HalfEdgeMesh | null {
    try {
        return freeformSweep(mesh, moved, by.clone().negate());
    } catch {
        return null;
    }
}

/**
 * `sweep` ({@link sweptFreeform}) unioned into the solid by the exact
 * Boolean: a rigid shift whose wall would lie on, or fold against, the
 * face beside it. `false`, the mesh untouched, as
 * {@link fuseGrownPrismExactly}.
 * @internal
 */
export function fuseSweptFreeform(
    mesh: HalfEdgeMesh, sweep: HalfEdgeMesh | null, carver: () => CarverOrLoading, declined?: { detail?: string },
): boolean {
    const drill = carver();
    if (!drill || drill === 'loading') return false;
    try {
        const refusal = sweep ? drill.fuseSolidExactly(mesh, sweep) : { emptied: false, detail: /* internal */ 'no exact solid sweeps the face' };
        if (refusal && declined) declined.detail = refusal.detail;
        return refusal === null;
    } catch (e) {
        if (declined) declined.detail = e instanceof Error ? e.message : String(e);
        return false;
    }
}

/** The exact solid {@link fuseGrownPrismExactly} unions into the solid, or `null`. */
function grownPrism(mesh: HalfEdgeMesh, face: Face, distance: number, drill: ExactCarver): HalfEdgeMesh | null {
    const normal = flatNormal(mesh, face);
    if (!normal) {
        const along = newellNormal(densifiedLoop(mesh, mesh.getFaceHalfEdges(face, 'outer')));
        return along ? extrudedWallPrism(mesh, face, along, distance) : null;
    }
    const prism = flatFacePrism(mesh, face, distance);
    if (!prism) return null;
    for (const loop of face.innerLoops) {
        const shaft = innerLoopShaft(loop, normal, distance);
        if (!shaft || drill.carveCutterExactly(prism, shaft)) return null;
    }
    return prism;
}

/**
 * The outward unit normal of flat `face`: {@link flatFaceNormal}, or for a
 * `ruled` face it declines (a slot: two arcs in one plane joined by lines,
 * ABC 00067462) the Newell normal of its corners when every point of its
 * densified outline lies within {@link APPROXIMATION_REL} of the outline's
 * size of that plane.
 */
function flatNormal(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    const n = flatFaceNormal(mesh, face);
    if (n || face.surface.kind !== 'ruled') return n;
    const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
    const pts = densifiedLoop(mesh, mesh.getFaceHalfEdges(face, 'outer'));
    if (corners.length < 3) return null;
    const newell = newellNormal(corners);
    if (!newell) return null;
    const band = APPROXIMATION_REL * scaleFor([...corners, ...pts]);
    return pts.every((p) => Math.abs(p.clone().sub(corners[0]).dot(newell)) <= band) ? newell : null;
}

/** The unit Newell normal of closed polyline `pts`, or `null` where it has no area. */
function newellNormal(pts: readonly Vector3[]): Vector3 | null {
    const n = new Vector3();
    pts.forEach((p, k) => {
        const q = pts[(k + 1) % pts.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    });
    return n.lengthSq() > 0 ? n.normalize() : null;
}

/** A face of straight edges whose surface is a plane (or a ruled face of two straight rails). */
function isStraightFlat(mesh: HalfEdgeMesh, face: Face): boolean {
    const s = face.surface;
    const flat = s.kind === 'planar' || isRuledChain(s)
        || (hasRails(s) && s.railA.curve.type === 'line' && s.railB.curve.type === 'line');
    return flat && mesh.getFaceHalfEdges(face, 'all').every((h) => h.curve.type === 'line');
}
