/**
 * The steps every erase route shares (plan 080 P4): faces that die,
 * wires cut loose, vertices left with nothing on them, and the plane
 * test that tells a merge from a kill. Split out of `EraseController.ts`
 * so the erase that merges nothing (`BoundaryErase.ts`) uses the same
 * steps the legacy erase did.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { detachWire, isDetachedWire } from '../half-edge/VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { facesShareClusterPlane } from '../arrangement/PlanarClusters';
import { planeTolerance } from '../arrangement/ArrangementSync';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { captureStoredRing, edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { ZERO_NORMAL_LENGTH_SQ } from '../math/tolerances/other';

/**
 * ADR-109 phase 4 — an erase leaves wires with no face on either side
 * (the edges of a face that died, a wire tree cut loose from a face's
 * boundary). A free wire is detached: in both vertex rings, in no
 * `.next` chain, as a drawn one is. Done once the whole set is erased,
 * so each `eraseOne` reads the threading it always read. O(H).
 * @internal
 */
export function detachFreeWires(mesh: HalfEdgeMesh): void {
    const bound = mesh.loopWalkBound();
    for (const h of [...mesh.halfEdges.values()]) {
        if (h.face === null && h.twin && h.twin.face === null && !isDetachedWire(h)) {
            detachWire(h, bound, 'eraseEdges');
        }
    }
}

/**
 * Every half-edge on `face`'s loops, outer and inner.
 * @internal
 */
export function faceLoopHalves(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))].flat();
}

/**
 * Detach each of `halves` still in the mesh that has no face on either
 * side, stores no radial ring (`settleRadialRings` decides those) and is
 * still threaded.
 * @internal
 */
export function detachFreed(mesh: HalfEdgeMesh, halves: readonly HalfEdge[]): void {
    const bound = mesh.loopWalkBound();
    for (const h of halves) {
        if (mesh.halfEdges.get(h.id) !== h || !h.twin || h.face || h.twin.face) continue;
        if (edgeStoresRadialRing(h) || isDetachedWire(h)) continue;
        detachWire(h, bound, 'eraseEdges');
    }
}

/**
 * The `planar`-kind faces with a corner at `v`.
 * @internal
 */
export function planarFacesAt(mesh: HalfEdgeMesh, v: Vertex): Face[] {
    const faces = new Set<Face>();
    for (const he of mesh.halfEdges.values()) {
        if (he.vertex === v && he.face && he.face.surface.kind === 'planar') faces.add(he.face);
    }
    return [...faces];
}

/**
 * Merge eligibility: both faces flat (planar kind, or effectively-planar
 * ruled per ADR-002/003) with well-defined unit Newell normals that
 * agree, and both on one plane as the arrangement's cluster reads it
 * (`facesShareClusterPlane`: every loop vertex within the scale-relative
 * plane tolerance). Normals agreeing within a fixed angle are not enough:
 * two faces meeting at 2.5° along a shared edge passed that test, merged,
 * and the heal dropped the corners on the edge, moving them off the face
 * by their distance from its plane.
 * @internal
 */
export function facesAreCoplanarFlat(mesh: HalfEdgeMesh, a: Face, b: Face): boolean {
    const nA = flatNormal(mesh, a);
    const nB = flatNormal(mesh, b);
    if (!nA || !nB) return false;
    if (nA.dot(nB) <= TOLERANCES.coplanarNormalDot) return false;
    const planeTol = planeTolerance(mesh, []);
    return planeTol > 0 && facesShareClusterPlane(mesh, a, b, planeTol);
}

/**
 * The unit normal of a flat face, or `null` when it is not flat or has
 * none. Three or more corners: their Newell normal. Fewer (a half-disk,
 * a monogon disk): the corners say nothing, so the plane comes from the
 * boundary curves themselves (`flatFaceNormal`, which densifies arcs and
 * checks the loop lies in one plane).
 * @internal
 */
export function flatNormal(mesh: HalfEdgeMesh, f: Face): Vector3 | null {
    if (f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f)) return null;
    if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') return null;
    const corners = mesh.getFaceVertices(f, 'outer');
    if (corners.length < 3) return flatFaceNormal(mesh, f);
    const n = mesh.computePathNormal(corners);
    return n.lengthSq() < ZERO_NORMAL_LENGTH_SQ ? null : n;
}

/**
 * Re-derive the surface descriptor of a flat face whose boundary just
 * changed. Only planar/ruled kinds are touched — the merge path never
 * reaches Bezier/NURBS kinds. `makeQuadRuledSurface` returns
 * `{kind:'planar'}` for anything but a rulable 4-edge loop, so this both
 * clears dangling rails (killed edge was a rail) and restores ADR-003
 * quad-ruled descriptors when a heal brings the loop back to 4 edges.
 * @internal
 */
export function refreshFlatSurface(mesh: HalfEdgeMesh, face: Face): void {
    if (!mesh.faces.has(face.id)) return;
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return;
    face.surface = makeQuadRuledSurface(mesh.getFaceEdges(face, 'outer'));
}

/**
 * ADR-110 phase 4 — the stored radial rings of the edges on `face`'s
 * loops, as they stand (`captureStoredRing`), for `settleRadialRings`
 * once the face is gone.
 * @internal
 */
export function storedRingsOf(mesh: HalfEdgeMesh, face: Face): Array<{ members: HalfEdge[]; ends: Vertex[] }> {
    const out: Array<{ members: HalfEdge[]; ends: Vertex[] }> = [];
    const seen = new Set<HalfEdge>();
    const loops = [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))];
    for (const loop of loops) {
        for (const h of loop) {
            if (seen.has(h) || !edgeStoresRadialRing(h)) continue;
            const rec = captureStoredRing(h);
            if (!rec) continue;
            for (const m of rec.members) { seen.add(m); if (m.twin) seen.add(m.twin); }
            out.push(rec);
        }
    }
    return out;
}

/**
 * Delete a vertex stranded at degree 0 by the erase (naked endpoints are erased).
 * @internal
 */
export function cleanupOrphanVertex(mesh: HalfEdgeMesh, v: Vertex): void {
    if (!mesh.vertices.has(v.id)) return;
    if (v.halfEdge !== null) return; // rescue found a survivor → still in use
    // `rescueVertexPointer` scanned for outgoing halves; in a twinned
    // graph no outgoing means no incident edges at all.
    mesh.spatialIndex.remove(v.id);
    mesh.vertices.delete(v.id);
}
