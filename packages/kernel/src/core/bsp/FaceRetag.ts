/**
 * ADR-036 Phase 6 — Boolean face re-tagging.
 *
 * After Phase 5 ({@link ./AssembleBrep.ts#assembleBrep}) welds the
 * recombined triangle list into a {@link HalfEdgeMesh}, every result
 * face is raw triangle soup tagged `{ kind: 'planar' }` by
 * {@link meshGLToHalfEdge}. This module is the bridge back to the
 * kernel's parametric-face world: it walks the merged result faces,
 * reads the `sourceFace` lineage carried through the whole BSP
 * pipeline (Phase 2 tessellation → Phase 3 classify → Phase 4
 * recombine), and re-associates each face with a {@link FaceSurface}
 * descriptor recovered from its source kind.
 *
 * **How the lineage arrives here.** {@link assembleBrep} assigns each
 * distinct source face (`meshId|faceId`) a small integer ID, writes a
 * per-triangle `faceID` array into the soup, and asks
 * {@link meshGLToHalfEdge} for the `composedFaceToInputFaceIds`
 * out-map — a `resultFaceId → Set<sourceIntId>`. We invert that against
 * the {@link SourceFaceRegistry} (integer ID → source kind + key) to
 * decide each face's descriptor.
 *
 * **Re-tag policy (the bounded, low-risk half of Phase 6).**
 *
 *   - **Planar source → planar.** The default `meshGLToHalfEdge`
 *     emitted; a no-op confirmation.
 *   - **Ruled / developable-bezier source, merged into a clean 4-edge
 *     all-line quad → re-fit ruled** via {@link makeQuadRuledSurface}.
 *     This is the case cuboid Booleans actually produce: ADR-003 makes
 *     every cuboid quad a `kind: 'ruled'` degenerate-planar face, the
 *     gateway emits it as a planar fan, the coplanar merge coalesces it
 *     back to a quad, and we recover the ruled descriptor by picking
 *     rails off the merged loop. `makeQuadRuledSurface` returns
 *     `{ kind: 'planar' }` for a non-quad loop, so a trimmed
 *     (L-shaped, etc.) degenerate-planar region correctly stays planar
 *     — which is exactly right, because a degenerate-planar ruled face
 *     IS planar (ADR-002: planar is the degenerate ruled case).
 *   - **Everything else stays planar (scoped follow-up).** Two cases
 *     fall here, both deliberately out of scope for this change:
 *       1. A *genuinely curved* ruled / developable-bezier strip that a
 *          Boolean trimmed to a sub-region — re-fitting its rails means
 *          synthesizing new sub-arc rail half-edges over the surviving
 *          parameter window, which is a larger piece of work
 *          of its own.
 *       2. The doubly-curved kinds (`tangent-developable`,
 *          `rational-bezier-bicubic-patch`, `nurbs-surface-bicubic`).
 *          None of these arise from the cuboid Boolean corpus; trimmed
 *          re-fit of a rational patch is a substantial separate effort.
 *     Leaving them planar is safe: the geometry is already the correct
 *     tessellated triangle soup; only the parametric descriptor is
 *     coarsened, never the shape.
 *   - **Mixed / ambiguous lineage → planar.** A face whose triangles
 *     trace to more than one *distinct curved* source, or to the
 *     no-source sentinel `0` (synthesized geometry with no tag), gets
 *     the conservative planar descriptor.
 *
 * **What this module never does.** It does not recover faces the
 * recombiner dropped (the partial/adjacent-coplanar
 * over-drop), does not touch classification, and re-tags only what the
 * result mesh actually contains.
 *
 * @see ./AssembleBrep.ts
 * @see ./BspTree.ts (SourceFaceTag)
 * @see ../half-edge/FaceSurface.ts (makeQuadRuledSurface)
 * @see ADR-036
 */

import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { isArc, isBezier } from '../half-edge/EdgeCurve';
import type { SourceFaceTag } from './BspTree';
import { internTagSet } from '../tags/TagSet';
import { markCarried } from '../half-edge/CreationTags';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { faceIdsNamedInMesh, giveFaceIds } from '../half-edge/FaceIdKeep';
import { faceLineageListening, noteFaceMade, noteFaceMerged, noteFaceSplit } from '../half-edge/FaceLineage';
import { Vector3 } from '../math/linear';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { TANGENT_PARALLELISM } from '../math/tolerances/shared';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';
import { activeWeldTolerance } from '../half-edge/Cutter';

/**
 * Per-integer-ID record of the distinct source faces, built by
 * {@link assembleBrep} as it assigns IDs. The integer ID is the value
 * stored in the soup's per-triangle `faceID` array (and therefore the
 * value `meshGLToHalfEdge` reports back through
 * `composedFaceToInputFaceIds`). ID `0` is reserved for "no source
 * tag" and never appears in this registry.
 * @internal
 */
export interface SourceFaceRegistry {
    /** integer faceID → the source face's kind + identity key. */
    byId: Map<number, SourceFaceTag>;
}

/**
 * Re-tag every face of an assembled Boolean result mesh with a
 * {@link FaceSurface} descriptor recovered from its `sourceFace`
 * lineage.
 *
 * Mutates `mesh.faces[*].surface` in place. Topology (loops, twins,
 * vertices) is untouched — only the surface descriptor changes, so the
 * mesh stays `validateMesh`-clean and the Euler invariant is
 * unaffected.
 *
 * @param mesh The assembled result mesh (post coplanar-merge).
 * @param composedFaceToInputFaceIds Map from result face id to the set
 *        of source integer IDs whose triangles landed in that face —
 *        produced by {@link meshGLToHalfEdge}.
 * @param registry Integer-ID → {@link SourceFaceTag} lookup built by
 *        {@link assembleBrep}.
 * @internal
 */
export function retagBooleanResultFaces(
    mesh: HalfEdgeMesh,
    composedFaceToInputFaceIds: ReadonlyMap<string, ReadonlySet<number>>,
    registry: SourceFaceRegistry,
): void {
    for (const face of mesh.faces.values()) {
        const sourceIds = composedFaceToInputFaceIds.get(face.id);
        if (!sourceIds || sourceIds.size === 0) {
            // No lineage recorded — leave whatever descriptor assembly
            // produced (planar). Defensive; should not happen when the
            // recombiner tagged every fragment.
            continue;
        }

        // Resolve the contributing source kinds. The sentinel ID 0
        // ("no source tag") is not in the registry, so an untagged
        // fragment contributes `undefined` here.
        let sawUntagged = false;
        const kinds = new Set<SourceFaceTag['sourceKind']>();
        for (const id of sourceIds) {
            const tag = registry.byId.get(id);
            if (!tag) {
                sawUntagged = true;
                continue;
            }
            kinds.add(tag.sourceKind);
        }

        if (sawUntagged || kinds.size === 0) {
            // Some triangle carried no source — conservative planar.
            face.surface = { kind: 'planar' };
            continue;
        }

        // A merged face may legitimately gather triangles from several
        // distinct PLANAR source faces (two coplanar input faces welded
        // flush). That still re-tags planar. But mixing a curved source
        // with anything else is ambiguous — fall back to planar.
        const allPlanar = kinds.size === 1 && kinds.has('planar');
        const allRailBearing =
            kinds.size === 1 &&
            (kinds.has('ruled') || kinds.has('developable-bezier'));

        if (allPlanar) {
            face.surface = { kind: 'planar' };
            continue;
        }

        if (allRailBearing) {
            // Every source flat (a box side, a cutter's end wall): the face is a piece of a plane.
            retagRailBearingFace(mesh, face, [...sourceIds].every((id) => !registry.byId.get(id)!.curved));
            continue;
        }

        // Mixed kinds, or a doubly-curved kind we don't re-fit in this
        // slice (tangent-developable / bicubic / NURBS), or a
        // genuinely-curved ruled strip that was trimmed. All deferred
        // to the scoped ruled-re-fit follow-up — keep the correct
        // tessellated geometry, coarsen the descriptor to planar.
        face.surface = { kind: 'planar' };
    }
}

/**
 * Give each result face of a Boolean the id of a source face its
 * triangles came from, so faces the operation did not touch keep their
 * ids, and a face it cut keeps its id on one piece.
 *
 * Each source face's id goes to one result face at most. Faces claim
 * ids in order of area, largest first, each the best-ranked of its own
 * sources not yet claimed: so a face cut in pieces keeps its id on its
 * largest piece, and a face merged from faces of both operands keeps the
 * first operand's id (`rank`, lower first; `null` takes no id). A result
 * face with no source left keeps the id the assembly gave it. Equal areas
 * go to the face whose lineage key sorts first, so the answer does not
 * depend on the order the assembly built faces in. Returns each face
 * given an id: its id before, then after.
 * @internal
 */
export function keepBooleanFaceIds(
    mesh: HalfEdgeMesh,
    composedFaceToInputFaceIds: Map<string, Set<number>>,
    registry: SourceFaceRegistry,
    rank: (meshId: string) => number | null,
): Map<string, string> {
    const renamed = new Map<string, string>();
    const listening = faceLineageListening();
    const made: Array<{ face: Face; from: string[] }> = [];
    const wants: Array<{ face: Face; sources: SourceFaceTag[]; area: number; key: string }> = [];
    for (const face of mesh.faces.values()) {
        const ids = composedFaceToInputFaceIds.get(face.id);
        if (!ids) continue;
        const sources: SourceFaceTag[] = [];
        for (const n of ids) {
            const tag = registry.byId.get(n);
            if (tag && rank(tag.meshId) !== null) sources.push(tag);
        }
        if (sources.length === 0) {
            if (listening) made.push({ face, from: [...ids].map((n) => registry.byId.get(n)?.faceId).filter((x): x is string => x !== undefined) });
            continue;
        }
        sources.sort((x, y) => (rank(x.meshId)! - rank(y.meshId)!) || (x.faceId < y.faceId ? -1 : x.faceId > y.faceId ? 1 : 0));
        wants.push({ face, sources, area: computeFaceSurfaceArea(mesh, face), key: `${sources[0].meshId}|${sources[0].faceId}` });
    }
    for (const m of made) noteFaceMade(m.face, m.from);
    if (wants.length === 0) return renamed;
    wants.sort((x, y) => (y.area - x.area) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
    const named = faceIdsNamedInMesh(mesh);
    const claimed = new Set<string>();
    const wanted = new Map<Face, string>();
    for (const w of wants) {
        const take = w.sources.find((s) => !claimed.has(s.faceId));
        if (!take) continue;
        claimed.add(take.faceId);
        wanted.set(w.face, take.faceId);
    }
    for (const [face, was] of giveFaceIds(mesh, wanted, named)) {
        renamed.set(was, face.id);
        const lineage = composedFaceToInputFaceIds.get(was);
        if (lineage) {
            composedFaceToInputFaceIds.delete(was);
            composedFaceToInputFaceIds.set(face.id, lineage);
        }
    }
    if (listening) noteBooleanLineage(wants, claimed);
    return renamed;
}

/**
 * Say where each result face came from (`FaceLineage.ts`): a face under
 * a source's id absorbed the other sources no face took; one under a new
 * id is a piece of its first source, and absorbed the same.
 */
function noteBooleanLineage(wants: ReadonlyArray<{ face: Face; sources: SourceFaceTag[] }>, claimed: ReadonlySet<string>): void {
    for (const { face, sources } of wants) {
        const own = sources.some((s) => s.faceId === face.id);
        if (!own) noteFaceSplit(face, { id: sources[0].faceId });
        for (const s of sources) {
            if (s.faceId !== face.id && !claimed.has(s.faceId) && (own || s !== sources[0])) noteFaceMerged({ id: s.faceId }, face);
        }
    }
}

/**
 * ADR-128 D2 — each result face takes the tags of the source faces its
 * triangles came from (their union, when a merge gathered several), and
 * is marked carried so the active tags leave it alone. A face whose
 * sources carry none stays untagged, and is carried too: a Boolean makes
 * no new object. A face the curved re-fit rebuilt under a new id has no
 * lineage here and is left as it is.
 *
 * With `colorOf`, a result face also takes the color of its first source
 * face that has one, the first operand's before the second's (ruled
 * 2026-12-17): a piece of a colored face keeps its color, and a face a
 * void carves takes the void's, as composition gives it (ADR-007).
 * @internal
 */
export function carryBooleanFaceTags(
    mesh: HalfEdgeMesh,
    composedFaceToInputFaceIds: ReadonlyMap<string, ReadonlySet<number>>,
    registry: SourceFaceRegistry,
    tagsOf: (meshId: string, faceId: string) => readonly string[] | undefined,
    colorOf?: (meshId: string, faceId: string) => string | undefined,
): void {
    for (const face of mesh.faces.values()) {
        const sourceIds = composedFaceToInputFaceIds.get(face.id);
        if (!sourceIds) continue;
        const ids: string[] = [];
        let color: { meshId: string; faceId: string; value: string } | null = null;
        for (const id of sourceIds) {
            const tag = registry.byId.get(id);
            const own = tag ? tagsOf(tag.meshId, tag.faceId) : undefined;
            if (own) ids.push(...own);
            const c = tag && colorOf ? colorOf(tag.meshId, tag.faceId) : undefined;
            if (tag && c !== undefined && (!color || tag.meshId < color.meshId || (tag.meshId === color.meshId && tag.faceId < color.faceId))) {
                color = { meshId: tag.meshId, faceId: tag.faceId, value: c };
            }
        }
        const tags = internTagSet(ids);
        if (tags) face.tags = tags;
        if (color && face.color === undefined) face.color = color.value;
        markCarried(face);
    }
}

/**
 * Re-tag a face whose entire lineage is rail-bearing (ruled or
 * developable-bezier). Two outcomes:
 *
 *   - The merged outer loop is a clean 4-edge all-line quad → re-fit a
 *     `kind: 'ruled'` descriptor by picking rails via
 *     {@link makeQuadRuledSurface}. This recovers the cuboid-side case.
 *   - Anything else (non-quad, or a quad with a curved boundary edge)
 *     → planar. A degenerate-planar trimmed region with >4 edges is
 *     genuinely planar; a surviving curved strip is the deferred
 *     re-fit case and stays planar for now (geometry already correct).
 *
 * `makeQuadRuledSurface` itself enforces the 4-edge + all-line-rulings
 * constraint and returns `{ kind: 'planar' }` when it can't form a
 * ruled quad, so this is mostly a thin wrapper that just supplies the
 * loop half-edges. We guard the 4-edge / curved-edge cases explicitly
 * too so the intent is legible at the call site.
 */
function retagRailBearingFace(mesh: HalfEdgeMesh, face: Face, fromFlat: boolean): void {
    // Holed faces never describe a single ruled quad — a hole means
    // the region was trimmed by an interior loop. Leave planar.
    if (face.innerLoops.length > 0) {
        face.surface = { kind: 'planar' };
        return;
    }

    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length !== 4) {
        // Trimmed to a non-quad → degenerate-planar region → planar.
        face.surface = { kind: 'planar' };
        return;
    }

    // A merged Boolean quad assembled from line-edged triangles always
    // has straight boundary edges (the BSP only ever produces line
    // segments). But guard defensively: a curved boundary edge means a
    // surviving curved strip we don't re-fit here.
    for (const he of loop) {
        if (isArc(he.curve) || he.curve.type === 'ellipse' || isBezier(he.curve) || he.curve.type === 'surface-intersection'
            || he.curve.type === 'patch-intersection' || he.curve.type === 'trim-rim') {
            face.surface = { kind: 'planar' };
            return;
        }
    }

    // A quad the cut left with a corner straight or turned in (a sliver
    // of a ruled side whose new corner lies on, or just past, the line
    // of its neighbors) is no bilinear strip: its rulings would fold
    // over each other where it is drawn. It is flat, so planar holds it
    // (tool soak 2026-11-25).
    if (!strictlyConvex(loop)) {
        face.surface = { kind: 'planar' };
        return;
    }

    // `makeQuadRuledSurface` returns `{ kind: 'ruled', railA, railB }`
    // with rails chosen off this loop, or `{ kind: 'planar' }` if it
    // can't (it won't, given the 4-line guard above, but we honor
    // whatever it returns). The rails are half-edges on this face's own
    // outer loop, satisfying the `RuledFaceSurface` invariant.
    face.surface = makeQuadRuledSurface(loop);
    // The weld that joined the soup moves a corner up to its tolerance:
    // a flat side whose corner moved is ruled through a corner off its
    // plane, a twisted quad it never was, and loses its paper certificate
    // (a box subtracted from one a millionth off it, the exact engine
    // refusing). Within the weld of one plane it is that plane. A piece
    // of flat sources only is that plane, as an `allPlanar` one is, even
    // where the assembly moved a corner further than the weld (a 1.5e-6
    // push into a curved wall left a corner of its cutter's flat end side
    // 7e-7 along the wall, twice the weld).
    if (face.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, face)
        && (fromFlat || cornersEffectivelyPlanar(loop.map((h) => h.vertex.position), activeWeldTolerance()))) {
        face.surface = { kind: 'planar' };
    }
}

/**
 * Does the loop turn the same way, by more than a straight join, at every
 * corner? Read against the loop's own (Newell) normal: the sine of each
 * corner's turn, as a fraction of its two edges' lengths.
 */
function strictlyConvex(loop: readonly HalfEdge[]): boolean {
    const pts = loop.map((h) => h.vertex.position);
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) n.add(new Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]));
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i].clone().sub(pts[(i + pts.length - 1) % pts.length]);
        const b = pts[(i + 1) % pts.length].clone().sub(pts[i]);
        const len = a.length() * b.length();
        if (!(len > 0)) return false;
        if (new Vector3().crossVectors(a, b).dot(n) / len <= TANGENT_PARALLELISM) return false;
    }
    return true;
}
