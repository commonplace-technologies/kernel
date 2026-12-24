/**
 * Healing flat faces after an exact Boolean (ADR-118): the exact engine's
 * seam heal ({@link healSeams}), and Bake's whole-result pass
 * ({@link unifyFlatFaces}) that leaves an exact result's flat faces as the
 * BSP engine leaves them, `planar` and one face per plane region.
 * @see ADR-118
 * @internal
 */
import { activeWeldTolerance } from '../half-edge/Cutter';
import { hasRails, type FaceSurface } from '../half-edge/FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { isDetachedWire, removeFromRing } from '../half-edge/VertexRing';
import { MergeController, type SourcePlane } from '../controller/MergeController';
import { setOutgoing } from '../half-edge/LinkSplice';
import { densifyLoop, newellNormal } from '../half-edge/ShortCurvedLoop';
import type { Vector3 } from '../math/linear';
import type { BooleanResult } from './MeshBoolean';

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/**
 * Every half-edge on the face's loops.
 * @internal
 */
export function loopHalves(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    const bound = mesh.loopWalkBound();
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let k = 0; h && k <= bound; k++) {
            out.push(h);
            h = h.next;
            if (h === root) break;
        }
    }
    return out;
}

/**
 * Heal the seams left on one plane: merge the flat faces on either side of
 * a seam (`MergeController.mergeCoplanarFaces`, which decides coplanarity
 * and goes through `rebuildFaceRegion`), then remove a seam vertex left
 * between two collinear straight edges. A box's faces are `ruled` flat
 * quads (ADR-003), which the merge refuses (it guards rails); a flat one
 * beside another flat face across a seam is offered to the merge as
 * `planar`, and gets its `ruled` surface back if it did not merge.
 * Each flat face is offered with its own plane as its source plane, so
 * two faces merge only when every corner of both lies on both planes to
 * the weld (or a seam's own tolerance): pieces of one face cut apart by a
 * seam. Two faces of different planes, however close, keep their edge
 * (DeepCAD 0057: a rectangle's wall and a triangle's wall 0.28° apart,
 * which the sag budget alone fused, dropping the corner between them,
 * +0.23% of volume; seen once Bake ran polyhedral pairs exactly).
 * Where two faces merge, the one `survivorRank` ranks lower keeps its id.
 * Returns how many faces were merged away.
 * @internal
 */
export function healSeams(
    mesh: HalfEdgeMesh, seamHalves: ReadonlySet<string>, seamVertices: ReadonlySet<string>, survivorRank?: (face: Face) => number,
): number {
    const before = mesh.faces.size;
    const flat = (f: Face): boolean => f.surface.kind === 'planar' || isEffectivelyPlanar(mesh, f);
    const demoted = new Map<Face, { surface: FaceSurface; loop: HalfEdge[] }>();
    for (const id of seamHalves) {
        const h = mesh.halfEdges.get(id);
        const f = h?.face, g = h?.twin?.face;
        if (!f || !g || f === g || !flat(f) || !flat(g)) continue;
        for (const x of [f, g]) {
            if (!hasRails(x.surface) || demoted.has(x)) continue;
            demoted.set(x, { surface: x.surface, loop: loopHalves(mesh, x) });
            x.surface = { kind: 'planar' };
        }
    }
    const byFace = new Map<string, SourcePlane>();
    let tolerance = activeWeldTolerance();
    for (const id of seamHalves) {
        const h = mesh.halfEdges.get(id);
        if (!h) continue;
        tolerance = Math.max(tolerance, h.tol ?? 0, h.twin?.tol ?? 0);
        for (const f of [h.face, h.twin?.face]) {
            if (!f || byFace.has(f.id) || !flat(f)) continue;
            const corners = mesh.getFaceVertices(f);
            if (corners.length < 3) continue;
            const n = outlineNormal(mesh, f, corners);
            if (!(n.lengthSq() > 0)) continue;
            n.normalize();
            byFace.set(f.id, { normal: n, offset: n.dot(corners[0].position) });
        }
    }
    const merge = new MergeController(mesh);
    merge.mergeCoplanarFaces(new Set([...seamHalves].filter((id) => mesh.halfEdges.has(id))), undefined, { sourcePlanes: { byFace, tolerance }, facets: true, keepFoldsApart: true, ...(survivorRank ? { survivorRank } : {}) });
    const ends = dropMergedWires(mesh);
    merge.mergeCollinearEdges(new Set([...seamVertices, ...ends].filter((id) => mesh.vertices.has(id))));
    for (const [f, { surface, loop }] of demoted) {
        if (mesh.faces.get(f.id) !== f) continue;
        const cur = loopHalves(mesh, f);
        const rails = hasRails(surface) && surface.railA.face === f && surface.railB.face === f;
        if (rails && cur.length === loop.length && cur.every((h) => loop.includes(h))) f.surface = surface;
    }
    return before - mesh.faces.size;
}

/**
 * The normal of flat face `f`: its corners', or where a side is curved the
 * dense outline's. The corners of a segment cut off a disc or an ellipse
 * whose straight side has a corner on it lie on one line, and their normal
 * is rounding noise: a segment square to a wall was merged into the wall
 * (DeepCAD 0069-00696927, cut by a cylinder with a slanted end).
 */
function outlineNormal(mesh: HalfEdgeMesh, f: Face, corners: Vertex[]): Vector3 {
    const outline = mesh.getFaceHalfEdges(f, 'outer');
    return outline.some((h) => h.curve.type !== 'line') ? newellNormal(densifyLoop(outline)) : mesh.computePathNormal(corners);
}

/**
 * Take away the wires the merge left: a seam the coplanar merge found
 * with one face on both sides is re-derived as a wire lying in that face
 * (`rebuildFaceRegion`), and one with an end no other edge reaches stays
 * as a slit (DeepCAD 0041: three prisms meeting at an arc's center on the
 * top face; the edge two of them shared stays, from the outline to the
 * center, when the merge has taken the other two). A sewn result holds no
 * wire of its own (only the kept faces' loops are sewn), so every wire
 * here is a seam that bounds nothing. An end left with no edge goes too.
 * Returns the ids of the ends that stay, for the collinear heal.
 */
function dropMergedWires(mesh: HalfEdgeMesh): string[] {
    const ends = new Set<Vertex>();
    for (const h of [...mesh.halfEdges.values()]) {
        if (!mesh.halfEdges.has(h.id) || !isDetachedWire(h)) continue;
        const t = h.twin!;
        const from = originOf(h), to = h.vertex;
        const beforeH = removeFromRing(h);
        const beforeT = removeFromRing(t);
        if (from.halfEdge === h) setOutgoing(from, beforeH && beforeH !== h ? beforeH : null);
        if (to.halfEdge === t) setOutgoing(to, beforeT && beforeT !== t ? beforeT : null);
        for (const x of [h, t]) {
            mesh.halfEdges.delete(x.id);
            mesh.spatialIndex.remove(x.id);
        }
        ends.add(from);
        ends.add(to);
    }
    const kept: string[] = [];
    for (const v of ends) {
        if (v.halfEdge) { kept.push(v.id); continue; }
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
    return kept;
}

/**
 * Bake's result, made as the BSP engine makes it (decision 2026-11-14
 * sends a flat pair to the exact engine first, which keeps each operand's
 * faces as they were built):
 *
 * - every flat face is `planar`. An extruded profile's walls are `ruled`
 *   flat quads (ADR-003), and the exact engine keeps an operand's face
 *   kind; the BSP re-fit rebuilt them `planar`. A baked solid is one new
 *   body, not the extrusions it was made from, so its flat faces carry no
 *   rails (ADR-003 §2: flatness is read off the geometry, and a planar tag
 *   on a flat face says what that reading says);
 * - two faces on one plane that share an edge are one face, and a vertex
 *   left between two collinear straight edges goes ({@link healSeams} over
 *   every edge, not only the seams). A sketch with a point part-way along
 *   a straight edge (DeepCAD 0032, 0084) extrudes two walls on one plane;
 *   the BSP result had one. Each face is judged on its own plane, so two
 *   walls on different planes, however close, keep their edge (DeepCAD
 *   0057).
 *
 * Curved faces are untouched. Returns how many faces were retagged and how
 * many merged away.
 * @internal
 */
export function unifyFlatFaces(mesh: HalfEdgeMesh): { retagged: number; merged: number } {
    let retagged = 0;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind === 'planar' || !isEffectivelyPlanar(mesh, f)) continue;
        f.surface = { kind: 'planar' };
        retagged++;
    }
    const merged = healSeams(mesh, new Set(mesh.halfEdges.keys()), new Set(mesh.vertices.keys()));
    return { retagged, merged };
}

/**
 * {@link unifyFlatFaces} on a copy of a closed exact result: the copy when
 * it is still a valid closed solid, else `mesh` as it came (a merge the
 * validator rejects costs the tidy-up, never the Boolean).
 * @internal
 */
export function withFlatFacesUnified(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const out = mesh.clone();
    const { retagged, merged } = unifyFlatFaces(out);
    if (retagged === 0 && merged === 0) return mesh;
    return validateMesh(out, '+1', { expectClosed: true }).length === 0 ? out : mesh;
}

/**
 * A Boolean's answer as Bake and Solidify commit it: an exact result's
 * flat faces made as the BSP engine makes them ({@link withFlatFacesUnified}),
 * anything else as it came. A result carrying sheets is left as it is.
 * One rule for both, so the same Boolean commits the same faces from
 * either.
 * @internal
 */
export function asCommitted(r: BooleanResult): BooleanResult {
    if (!r.ok || r.engine?.used !== 'exact' || (r.sheets && r.sheets.attached + r.sheets.loose > 0)) return r;
    return { ...r, mesh: withFlatFacesUnified(r.mesh) };
}
