/**
 * MeshGL → half-edge: a manifold-valid triangle soup (`manifold-3d`'s
 * output, the BSP assembler's double-precision soup, an import's) built
 * into a fully wired `HalfEdgeMesh`, with an optional coplanar merge back
 * to n-gon faces. Moved out of `MeshGLConverter.ts` (plan 2026-11-24, slice
 * T3), which keeps the other direction and re-exports this module.
 * @internal
 */
import { editLane } from './EditLane';
import { newFace, newHalfEdge } from './KernelJournal';
import { newEntityId } from './EntityId';
import { LINE_CURVE } from './EdgeCurve';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import type { SourcePlane, SourcePlanes } from '../controller/MergeController';
import { degenerateLoopAreaFloorSq, type DegenerateAreaCalibration } from './FaceDetection';
import { isDetachedWire, removeFromRing, writeRingFromThreading, writeVertexRingFromThreading } from './VertexRing';
import type { FlatRegionPlan } from './FlatRegionMerge';
import { groupedRebuildEnabled } from './useGroupedRebuild';
import { FLOAT32_UNIT_ROUNDOFF, UNIT_ROUNDOFF } from '../math/tolerances/basis';
import { CYCLE_NORMAL_AREA_REL } from '../math/tolerances/halfEdge';
import { FaceLoopCorruption, walkLoopStrict } from './DegeneracyErrors';
import { zeroAreaTriangle } from './DegeneracyRules';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

/**
 * The subset of manifold-3d's `MeshGL` shape this converter reads and
 * writes. Matches the `MeshOptions` constructor input on the manifold
 * side (minus the tangent / tolerance fields we don't use).
 * @internal
 */
export interface MeshGLSoup {
    numProp: number;            // Always 3 (x, y, z). Reserved for future UVs / normals.
    vertProperties: Float32Array;   // flat [x, y, z, x, y, z, ...]
    triVerts: Uint32Array;          // flat [v0, v1, v2, v0, v1, v2, ...]
    /** Optional run descriptor (manifold's per-input-mesh tag system). */
    runIndex?: Uint32Array;     // length = numRuns + 1; runIndex[i..i+1] delimits triangles of run i
    runOriginalID?: Uint32Array; // length = numRuns; ID for each run
    /**
     * Optional per-triangle source face ID (manifold's `MeshGL.faceID`
     * field). Length = `triVerts.length / 3`. Manifold preserves these
     * IDs through Boolean operations: an output triangle carries the
     * `faceID` of the input triangle it descends from. New triangles
     * introduced by the boolean (e.g. intersection geometry) get a
     * fresh ID assigned by Manifold.
     *
     * Used by the assembly composer to track which input primary face
     * each composed face came from — necessary for selection-ID
     * translation when the renderer draws a composed mesh whose IDs
     * differ from the primary mesh's IDs.
     */
    faceID?: Uint32Array;
}

/**
 * What {@link meshGLToHalfEdge} reads: a {@link MeshGLSoup} whose
 * positions may be double precision. Manifold hands back `Float32Array`;
 * the BSP Boolean assembler ({@link ../bsp/AssembleBrep.ts}) computes in
 * doubles and passes `Float64Array`, because rounding to float32 moves a
 * vertex by up to `|p|·2⁻²⁴` — about 1.7e-5 at |p| ≈ 280, seventeen times
 * the Boolean weld tolerance — and tilts sliver fragments enough that
 * the coplanar merge refuses to fold them.
 * @internal
 */
export type MeshGLSoupInput = Omit<MeshGLSoup, 'vertProperties'> & {
    vertProperties: Float32Array | Float64Array;
    /**
     * Optional per-triangle source plane, four numbers each: the unit
     * normal and the offset (`normal · p = offset`). With
     * `mergeCoplanar`, the merge decides coplanarity by these and not by
     * normals recomputed from each triangle's corners (see
     * `MergeController`'s `SourcePlanes`).
     */
    triPlane?: Float64Array;
    /** How far a vertex may sit off its triangle's `triPlane`. Required with it. */
    triPlaneTolerance?: number;
    /** With `triPlane`: `SourcePlanes.isStraight`, the merge's test of a sliver's corners. */
    sliverIsStraight?: SourcePlanes['isStraight'];
    /** With `triPlane`: the face each triangle was cut from (0: none), for `sourceFacesApart`. */
    triSource?: Uint32Array;
    /** With `triSource`: 1 where the triangle's source face is one of the solid's (`SourcePlane.kept`). */
    triKept?: Uint8Array;
    /** With `triPlane`: `SourcePlanes.apart`, faces cut from two source faces join only in one plane (the live composer's host-plane step). */
    sourceFacesApart?: boolean;
};

/**
 * Optional per-run metadata consumed by `meshGLToHalfEdge` to tag
 * output faces with `kind`, `color`, and `semanticType` based on which
 * run (input mesh) each triangle came from.
 *
 * Keyed by `originalID` (as set in the input MeshGL's `runOriginalID`).
 * The converter reads `soup.runIndex` + `soup.runOriginalID` to figure
 * out which run each output triangle belongs to, then looks up the
 * matching tags here.
 * @internal
 */
export interface RunTags {
    kind?: 'exterior' | 'interior';
    color?: string;
    semanticType?: NonNullable<Face['semanticType']>;
}

// ---------------------------------------------------------------------------
// HalfEdgeMesh → MeshGL
// ---------------------------------------------------------------------------

/**
 * Build a fully-wired `HalfEdgeMesh` from a manifold-valid triangle
 * soup. Every edge shared by two triangles is twin-linked; every
 * triangle becomes one `Face`.
 *
 * **Winding:** the input soup's triangles must be CCW from the
 * outward-facing side, matching ADR-006's "normal from material to air"
 * convention. Mismatched winding propagates into the output as
 * inside-out faces; the converter does not correct this.
 *
 * **Face attributes.** If `runTags` is supplied, each output face gets
 * tagged with the `kind`/`color`/`semanticType` associated with its
 * triangle's run (as determined by `soup.runIndex` + `soup.runOriginalID`).
 *
 * **Coplanar merge.** By default the output has one face per input
 * triangle. Passing `mergeCoplanar: true` runs a post-pass via
 * `MergeController.mergeCoplanarFaces` to coalesce adjacent coplanar
 * triangles into polygonal faces — rebuilding the n-gon structure
 * ADR-006 expects. Optional because the merge is somewhat expensive and
 * tests that just want raw triangulation can skip it.
 *
 * @param soup - The input triangle soup (typically from
 *   `Manifold.prototype.getMesh()`; the BSP Boolean passes double-precision
 *   positions — see {@link MeshGLSoupInput}).
 * @param options.runTags - Map from `originalID` to per-run face tags.
 * @param options.mergeCoplanar - Run coplanar-merge post-pass. Default `false`.
 * @param options.mergeWithin - With `mergeCoplanar`: a group per
 *   triangle; only triangles of one group merge, so an edge between two
 *   groups stays though its faces are coplanar (an import keeps its
 *   source file's faces, plan 102 S2).
 * @param options.faceOrigins - If supplied, the converter populates this
 *   map with `faceId → runOriginalID` for every surviving face. Used by
 *   the assembly composer to track which `-1` input produced each
 *   interior face after merge — necessary for void-instance picking
 *   when multiple voids share the same composed mesh (ADR-007 Phase 2).
 *   Pass an empty `Map` to receive the data; pass `undefined` to skip
 *   the bookkeeping.
 * @param options.composedFaceToInputFaceIds - If supplied, the converter
 *   populates this map with `composedFaceId → set of source faceIDs`
 *   for every surviving face (where `source faceID` comes from
 *   `soup.faceID`, manifold's per-triangle face ID). The assembly
 *   composer uses this to translate primary face selection IDs to
 *   composed face IDs after the manifold round-trip — necessary so the
 *   renderer can highlight selected faces on void-bearing assemblies
 *   where the composed mesh has fresh face IDs that don't match the
 *   primary IDs the user clicks. Pass an empty `Map` to receive the
 *   data; pass `undefined` to skip the bookkeeping. Has no effect if
 *   `soup.faceID` is absent.
 * @returns A fresh `HalfEdgeMesh` whose structure is guaranteed to pass
 *   `validateMesh()` when the input is manifold.
 * @internal
 */
export function meshGLToHalfEdge(
    soup: MeshGLSoupInput,
    options: {
        runTags?: Map<number, RunTags>;
        mergeCoplanar?: boolean;
        mergeWithin?: Uint32Array;
        faceOrigins?: Map<string, number>;
        composedFaceToInputFaceIds?: Map<string, Set<number>>;
        openBoundary?: boolean;
    } = {},
): HalfEdgeMesh {
    // The build makes a face per triangle and the merge kills most of
    // them again; the spatial index is built once, from the result.
    const mesh = new HalfEdgeMesh();
    return mesh.withSpatialIndexDeferred(() => buildFromSoup(mesh, soup, options));
}

function buildFromSoup(
    mesh: HalfEdgeMesh,
    soup: MeshGLSoupInput,
    options: Parameters<typeof meshGLToHalfEdge>[1] & object,
): HalfEdgeMesh {
    const {
        runTags,
        mergeCoplanar = false,
        mergeWithin,
        faceOrigins,
        composedFaceToInputFaceIds,
        openBoundary = false,
    } = options;

    beginBuildIds();
    // 1. Create all vertices up front. The soup's vertex indices map
    //    directly onto the created Vertex objects by position.
    const numVerts = soup.vertProperties.length / 3;
    const vertices: Vertex[] = new Array(numVerts);
    for (let i = 0; i < numVerts; i++) {
        const p = new Vector3(
            soup.vertProperties[i * 3],
            soup.vertProperties[i * 3 + 1],
            soup.vertProperties[i * 3 + 2],
        );
        vertices[i] = mesh.addVertex(p);
    }

    // 2. Build a map from ordered vertex-pair (a→b) to half-edge id.
    //    Each edge's twin is the pair in reverse (b→a). For a manifold
    //    input, every (a, b) pair should appear exactly once (in the
    //    triangle whose CCW loop includes that edge).
    //    Keyed `a·numVerts + b` (exact below 2^53, i.e. ~9e7 vertices).
    const halfEdgeByDir = new Map<number, HalfEdge>();
    const dirKey = (a: number, b: number) => a * numVerts + b;

    // 3. Walk triangles and create HalfEdge + Face objects. We construct
    //    the objects directly on `mesh.halfEdges` / `mesh.faces` maps
    //    rather than going through the Euler operators — the Euler
    //    operators assume incremental user edits and fire face-detection
    //    that would fight our batch construction.
    const numTris = soup.triVerts.length / 3;
    const facesInOrder: Face[] = new Array(numTris);
    // ADR-007 Phase 4b — with the grouped rebuild, each flat run of
    // triangles is planned on the soup's arrays (`planFlatRegions`) and
    // built as its face directly: its interior edges are never made.
    const unitRoundoff = soup.vertProperties instanceof Float32Array ? FLOAT32_UNIT_ROUNDOFF : UNIT_ROUNDOFF;
    const plan = mergeCoplanar && !mergeWithin && groupedRebuildEnabled()
        ? editLane().planFlatRegions(numVerts, soup.vertProperties, soup.triVerts, unitRoundoff)
        : null;
    if (plan) buildPlannedSoup(mesh, soup.triVerts, vertices, plan, facesInOrder, halfEdgeByDir, dirKey);
    for (let t = 0; t < numTris && !plan; t++) {
        const a = soup.triVerts[t * 3];
        const b = soup.triVerts[t * 3 + 1];
        const c = soup.triVerts[t * 3 + 2];

        const vA = vertices[a];
        const vB = vertices[b];
        const vC = vertices[c];

        // Create 3 half-edges (edge directions a→b, b→c, c→a).
        const hAB = makeHalfEdge(vB);
        const hBC = makeHalfEdge(vC);
        const hCA = makeHalfEdge(vA);

        // Wire the triangle loop: a→b→c→a.
        hAB.next = hBC; hBC.prev = hAB;
        hBC.next = hCA; hCA.prev = hBC;
        hCA.next = hAB; hAB.prev = hCA;

        // Create the face.
        const face: Face = newFace({
            id: nextBuildId(),
            outerLoop: hAB,
            innerLoops: [],
            surface: { kind: 'planar' },
        });
        hAB.face = face;
        hBC.face = face;
        hCA.face = face;

        mesh.halfEdges.set(hAB.id, hAB);
        mesh.halfEdges.set(hBC.id, hBC);
        mesh.halfEdges.set(hCA.id, hCA);
        mesh.faces.set(face.id, face);
        facesInOrder[t] = face;

        // Record the directed edges so a later pass can twin-link them.
        halfEdgeByDir.set(dirKey(a, b), hAB);
        halfEdgeByDir.set(dirKey(b, c), hBC);
        halfEdgeByDir.set(dirKey(c, a), hCA);

        // Seed vertex.halfEdge with the first outgoing half-edge we find.
        if (vA.halfEdge === null) vA.halfEdge = hAB;
        if (vB.halfEdge === null) vB.halfEdge = hBC;
        if (vC.halfEdge === null) vC.halfEdge = hCA;
    }

    // 4. Second pass: twin-link. For every half-edge a→b, find the
    //    reverse b→a and wire them as twins.
    for (const [key, he] of halfEdgeByDir) {
        if (he.twin !== null) continue; // already linked from the other side
        const twinKey = dirKey(key % numVerts, Math.floor(key / numVerts));
        const twin = halfEdgeByDir.get(twinKey);
        if (!twin) continue; // boundary edge — leaves .twin null
        he.twin = twin;
        twin.twin = he;
    }
    // 4b. An open soup (a sheet, an open box): give every boundary edge
    //     its outside half, on no face, threaded round the opening.
    if (openBoundary) closeOpenBoundary(mesh, halfEdgeByDir, vertices, numVerts);
    // ADR-109 phase 1 — the whole mesh was just built; write every ring
    // entry (O(H), as the build). The merge below writes its own.
    writeVertexRingFromThreading(mesh.halfEdges.values());

    // 5. Optional coplanar merge — rebuilds n-gon topology.
    //
    // `absorbedToSurvivor` (populated only when we need it for face-ID
    // tracking) records every absorbed→survivor face transition so a
    // later pass can chain-resolve a triangle's pre-merge face to its
    // post-merge survivor — even for "inner" triangles whose half-
    // edges all got killed in the merge. Without this, those triangles
    // would be skipped (their pre-merge face object is dead and isn't
    // in `mesh.faces`), and the composed-face → input-face-ID map
    // would miss their contribution. For the typical bug case (cuboid
    // host with cuboid void) the missed contributions are inner
    // triangles of carved face fragments — exactly the geometry the
    // user clicks on.
    const trackComposedToInputFaceIds = !!composedFaceToInputFaceIds && !!soup.faceID;
    const absorbedToSurvivor = trackComposedToInputFaceIds ? new Map<string, string>() : undefined;
    if (mergeCoplanar) {
        // ADR-007 Phase 4b — each flat run of triangles becomes its face in
        // one step; the merge below is left the joins between such faces.

        const allEdgeIds = new Set<string>(mesh.halfEdges.keys());
        if (mergeWithin) {
            const group = new Map<Face, number>();
            for (let t = 0; t < numTris; t++) group.set(facesInOrder[t], mergeWithin[t]);
            const flat = new Set<Face>();
            for (let t = 0; t < numTris; t++) if (zeroAreaTriangle(soup.vertProperties, 3, soup.triVerts, t)) flat.add(facesInOrder[t]);
            // A zero-area triangle may join a face of another group only
            // when no edge of it borders a face of its own with area: one
            // with such a neighbor joins its own group alone, so it never
            // bridges two groups (a FOLD face with three corners in line,
            // 2026-12-11, joined its neighbor across a crease).
            const ownNeighbor = new Set<Face>();
            for (const he of mesh.halfEdges.values()) {
                if (he.face && he.twin?.face && flat.has(he.face) && !flat.has(he.twin.face) && group.get(he.face) === group.get(he.twin.face)) ownNeighbor.add(he.face);
            }
            const free = (f: Face) => flat.has(f) && !ownNeighbor.has(f);
            for (const he of mesh.halfEdges.values()) {
                if (!he.face || !he.twin?.face) { allEdgeIds.delete(he.id); continue; }
                if (free(he.face) || free(he.twin.face)) continue;
                if (group.get(he.face) !== group.get(he.twin.face)) allEdgeIds.delete(he.id);
            }
        }
        const mc = new (editLane().MergeController)(mesh);
        let sourcePlanes: SourcePlanes | undefined;
        if (soup.triPlane && soup.triPlaneTolerance !== undefined) {
            const byFace = new Map<string, SourcePlane>();
            for (let t = 0; t < numTris; t++) {
                // A planned region keeps its first triangle's plane, as the
                // merge's survivor does. A triangle with no plane (`NaN`) gives none.
                if (byFace.has(facesInOrder[t].id) || Number.isNaN(soup.triPlane[t * 4])) continue;
                byFace.set(facesInOrder[t].id, {
                    normal: new Vector3(soup.triPlane[t * 4], soup.triPlane[t * 4 + 1], soup.triPlane[t * 4 + 2]),
                    offset: soup.triPlane[t * 4 + 3],
                    source: soup.triSource?.[t] || undefined,
                    kept: soup.triKept?.[t] === 1,
                });
            }
            sourcePlanes = { byFace, tolerance: soup.triPlaneTolerance, isStraight: soup.sliverIsStraight, apart: soup.sourceFacesApart };
        }
        mc.mergeCoplanarFaces(allEdgeIds, absorbedToSurvivor, { sourcePlanes, memoizeCorners: true, facets: true });

        // ADR-007 Phase 2d — `killEdge`-based merge has no concept of
        // face-with-hole topology. When it collapses a triangulated
        // annulus (the typical "tunnel pierced face" after manifold
        // emits triangle-soup output), the result is a single face
        // whose outer loop stitches the outer boundary to the inner
        // hole boundary via a "bridge edge" — a single edge whose
        // BOTH halves end up in the same face's outer loop, creating
        // a figure-8 traversal. That's valid by loop-closure but
        // violates ADR-006's "outer loop + inner loops" representation.
        //
        // Splitter below detects bridge edges, kills them, and
        // re-identifies the resulting disjoint cycles as outer loop
        // + inner loops. Cheap (O(N) per face) and idempotent.
        splitAnnularFaces(mesh);

        // ADR-109 phase 4 — `killEdge` turns an edge left with the merged
        // face on both sides (a bridge between a face's outline and a hole
        // the triangles went round) into a wire, detached. A triangle soup
        // has no wires: every one is such an artifact, and goes.
        removeDetachedWires(mesh);

        // `mergeCoplanarFaces` and `splitAnnularFaces` kill edges
        // without updating `vertex.halfEdge` pointers, which can leave
        // a vertex pointing at a dead half-edge. Re-seed each vertex's
        // pointer to any surviving outgoing half-edge — the validator
        // checks this and will reject otherwise.
        for (const v of mesh.vertices.values()) {
            if (v.halfEdge && mesh.halfEdges.has(v.halfEdge.id)) continue;
            v.halfEdge = null;
        }
        for (const he of mesh.halfEdges.values()) {
            // `he` points TO `he.vertex`, so the OUTGOING half-edge from
            // `he.vertex` is... we need the TWIN's-vertex relationship.
            // Easier: iterate half-edges and set their origin vertex's
            // pointer if unset. The origin of `he` is `he.twin.vertex`
            // (or `he.prev.vertex` for boundary edges).
            const originVertex = he.twin ? he.twin.vertex : (he.prev ? he.prev.vertex : null);
            if (originVertex && originVertex.halfEdge === null) {
                originVertex.halfEdge = he;
            }
        }
    }

    // 5b. Prune unreferenced vertices. When manifold
    //     imprints a measure-zero contact footprint onto a coincident
    //     face (e.g. a void abutting the host with a strictly-interior
    //     footprint), the coplanar merge dissolves the imprint facets
    //     and leaves the footprint corners behind as isolated free
    //     vertices — no incident half-edge, but still present in
    //     `mesh.vertices` (and in the spatial index, from step 1's
    //     `addVertex`). `validateMesh` stays clean (isolated vertices
    //     are not a validator error) but the Euler–Poincaré
    //     diagnostics count each orphan as its own connected
    //     component (C=5/G=2 instead of C=1/G=0 on the holed-host
    //     abutting corpus member). Head-coverage is complete
    //     for this scan: in every (closed) face loop each vertex is
    //     the head of its incoming half-edge, so a vertex that no
    //     half-edge points TO is fully unreferenced. Runs
    //     unconditionally — a soup can carry unreferenced vertex rows
    //     even when the merge pass is skipped.
    const referencedVertexIds = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        referencedVertexIds.add(he.vertex.id);
    }
    for (const vid of mesh.vertices.keys()) {
        if (referencedVertexIds.has(vid)) continue;
        mesh.vertices.delete(vid);
        mesh.spatialIndex.remove(vid);
    }

    // 6. Apply per-run tags AFTER merge (merge kills some faces — we
    //    re-scan the survivors and tag them by consulting the original
    //    triangle assignment).
    //    Also (Phase 2): record `faceId → runOriginalID` for callers
    //    that need to track which input mesh produced each surviving
    //    face — used by the assembly composer for void-instance
    //    picking. Built from the same `triToOID` lookup; if `runTags`
    //    isn't supplied but `faceOrigins` is, we still build the lookup.
    const needsTriToOID = (runTags || faceOrigins) && soup.runIndex && soup.runOriginalID;
    if (needsTriToOID) {
        // Build a triangle-index → originalID lookup.
        const triToOID = new Uint32Array(numTris);
        for (let r = 0; r < soup.runOriginalID!.length; r++) {
            const triStart = soup.runIndex![r] / 3;
            const triEnd = soup.runIndex![r + 1] / 3;
            const oid = soup.runOriginalID![r];
            for (let t = triStart; t < triEnd; t++) {
                triToOID[t] = oid;
            }
        }

        // Tag surviving faces + record origins. `facesInOrder[t]` is the
        // original face we built from triangle `t`; after merge some
        // of these are gone from `mesh.faces`. The surviving face
        // represents one coplanar-merged region whose triangles all
        // (should) come from the same run — if not, Manifold's faceID
        // tracking is violating its contract, which would be a library
        // bug.
        for (let t = 0; t < numTris; t++) {
            const face = facesInOrder[t];
            if (!mesh.faces.has(face.id)) continue;
            // A planned region is tagged from its first triangle, as the
            // merge's survivor is.
            if (plan && plan.regionOf[t] >= 0 && plan.regions[plan.regionOf[t]].first !== t) continue;
            const oid = triToOID[t];
            if (runTags) {
                const tags = runTags.get(oid);
                if (tags) {
                    if (tags.kind !== undefined) face.kind = tags.kind;
                    if (tags.color !== undefined) face.color = tags.color;
                    if (tags.semanticType !== undefined) face.semanticType = tags.semanticType;
                }
            }
            if (faceOrigins && !faceOrigins.has(face.id)) {
                faceOrigins.set(face.id, oid);
            }
        }
    }

    // 7. The spatial index is built from the finished mesh by
    //    `meshGLToHalfEdge` (`withSpatialIndexDeferred`).

    // 8. Build the composed-face → input-face-ID map. Walks every
    //    triangle (numTris is from soup.triVerts.length / 3) and chases
    //    `facesInOrder[t]` through `absorbedToSurvivor` to find the
    //    surviving merged face. Each input face ID seen for that
    //    survivor is added to its set. The chase handles "inner"
    //    triangles whose pre-merge face object got absorbed (and is
    //    no longer in `mesh.faces`); the previous tagging pass would
    //    skip those, losing their faceID contribution.
    if (trackComposedToInputFaceIds) {
        const triFaceIds = soup.faceID!;
        const resolveSurvivor = (id: string): string => {
            // Path-compress on read for amortized O(1) chasing.
            let cur = id;
            const path: string[] = [];
            while (absorbedToSurvivor!.has(cur)) {
                path.push(cur);
                cur = absorbedToSurvivor!.get(cur)!;
            }
            for (const p of path) absorbedToSurvivor!.set(p, cur);
            return cur;
        };
        for (let t = 0; t < numTris; t++) {
            const face = facesInOrder[t];
            const survivorId = absorbedToSurvivor
                ? resolveSurvivor(face.id)
                : face.id;
            if (!mesh.faces.has(survivorId)) continue;
            const fid = triFaceIds[t];
            let set = composedFaceToInputFaceIds!.get(survivorId);
            if (!set) {
                set = new Set<number>();
                composedFaceToInputFaceIds!.set(survivorId, set);
            }
            set.add(fid);
        }
    }

    return mesh;
}

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

// `isCurvedRuledFace` was the original (negated) form of the
// `isEffectivelyPlanar` test. Per ADR-039 Q5 (decision 2026-05-12), the public helper `RuledSurface.isEffectivelyPlanar`
// now consolidates the three independent re-inventions of this
// pattern. The call site above uses the new helper directly.

/**
 * The outside half of every boundary edge of an open soup: `b→a` on no
 * face for each `a→b` without a twin, threaded so each opening is one
 * loop of face-less half-edges, which is how the kernel holds the edge of
 * a sheet. A vertex where the opening passes more than once (two sheets
 * meeting at a corner) has no single threading; the soup is refused.
 */
function closeOpenBoundary(mesh: HalfEdgeMesh, halfEdgeByDir: Map<number, HalfEdge>, vertices: Vertex[], numVerts: number): void {
    const outsideFrom = new Map<Vertex, HalfEdge>();
    const created: HalfEdge[] = [];
    for (const [key, he] of halfEdgeByDir) {
        if (he.twin !== null) continue;
        const from = vertices[Math.floor(key / numVerts)];
        const out = makeHalfEdge(from);
        out.twin = he;
        he.twin = out;
        // `out` runs from he's head back to its tail.
        if (outsideFrom.has(he.vertex)) {
            throw new OpenBoundaryRejection(/* internal */ 'an opening passes through one vertex more than once');
        }
        outsideFrom.set(he.vertex, out);
        mesh.halfEdges.set(out.id, out);
        created.push(out);
    }
    for (const out of created) {
        const next = outsideFrom.get(out.vertex);
        if (!next) throw new OpenBoundaryRejection(/* internal */ 'an opening does not close');
        out.next = next;
        next.prev = out;
    }
}

/**
 * An open soup whose openings cannot be threaded into loops.
 * @internal
 */
export class OpenBoundaryRejection extends Error {
    constructor(detail: string) {
        super(detail);
        this.name = 'OpenBoundaryRejection';
    }
}

/**
 * Build a soup's triangles and planned flat regions (`planFlatRegions`):
 * each triangle outside a region as a three-edge face, each region as one
 * face over its boundary edges. Faces and half-edges go into the mesh in
 * the order the triangle-at-a-time build and the merge leave them, and
 * `facesInOrder[t]` is the face triangle `t` ends up in.
 */
function buildPlannedSoup(
    mesh: HalfEdgeMesh,
    triVerts: ArrayLike<number>,
    vertices: Vertex[],
    plan: FlatRegionPlan,
    facesInOrder: Face[],
    halfEdgeByDir: Map<number, HalfEdge>,
    dirKey: (a: number, b: number) => number,
): void {
    const numTris = triVerts.length / 3;
    const edges: (HalfEdge | undefined)[] = new Array(numTris * 3);
    const regionFaces: Face[] = plan.regions.map(() => (newFace({
        id: '',
        outerLoop: null,
        innerLoops: [],
        surface: { kind: 'planar' },
    })));
    for (let t = 0; t < numTris; t++) {
        const r = plan.regionOf[t];
        let face: Face;
        if (r < 0) {
            face = newFace({ id: nextBuildId(), outerLoop: null, innerLoops: [], surface: { kind: 'planar' } });
            mesh.faces.set(face.id, face);
        } else {
            face = regionFaces[r];
            if (plan.regions[r].first === t) {
                face.id = nextBuildId();
                mesh.faces.set(face.id, face);
            }
        }
        facesInOrder[t] = face;
        for (let k = 0; k < 3; k++) {
            const e = t * 3 + k;
            if (!plan.built[e]) continue;
            const a = triVerts[e];
            const b = triVerts[t * 3 + (k + 1) % 3];
            const h = makeHalfEdge(vertices[b]);
            h.face = face;
            edges[e] = h;
            mesh.halfEdges.set(h.id, h);
            halfEdgeByDir.set(dirKey(a, b), h);
        }
        if (r < 0) {
            const hAB = edges[t * 3]!, hBC = edges[t * 3 + 1]!, hCA = edges[t * 3 + 2]!;
            hAB.next = hBC; hBC.prev = hAB;
            hBC.next = hCA; hCA.prev = hBC;
            hCA.next = hAB; hAB.prev = hCA;
            face.outerLoop = hAB;
        }
    }
    for (let e = 0; e < numTris * 3; e++) {
        const h = edges[e];
        if (!h || plan.regionOf[(e - (e % 3)) / 3] < 0) continue;
        const g = edges[plan.next[e]]!;
        h.next = g;
        g.prev = h;
    }
    plan.regions.forEach((region, r) => {
        regionFaces[r].outerLoop = edges[region.outer]!;
        regionFaces[r].innerLoops = region.inner.map((e) => edges[e]!);
    });
    for (let v = 0; v < vertices.length; v++) {
        const e = plan.vertexEdge[v];
        if (e >= 0) vertices[v].halfEdge = edges[e] ?? null;
    }
}

/**
 * Ids for the faces and half-edges a soup build makes: one minted entity
 * id per build (`EntityId.ts`, ADR-122 P3), then a counter in twelve hex
 * digits, so every id is unique and one draw per build, not per element.
 * A random UUID per element was a fifth of a drag frame's rebuild (ADR-007
 * Phase 4b). The prefix is cut to 24 characters, which a minted id never
 * reaches; under a test's pinned UUID stream it keeps the shape the
 * contract goldens were written with.
 */
let idPrefix = '';

let idCount = 0;

function beginBuildIds(): void {
    idPrefix = newEntityId().slice(0, 24);
    idCount = 0;
}

function nextBuildId(): string {
    if (idPrefix === '' || idCount >= 0xffffffffffff) beginBuildIds();
    return idPrefix + (idCount++).toString(16).padStart(12, '0');
}

function makeHalfEdge(vertexTo: Vertex): HalfEdge {
    return newHalfEdge({
        id: nextBuildId(),
        vertex: vertexTo,
        twin: null,
        next: null,
        prev: null,
        rotationNext: null,
        radialNext: null,
        face: null,
        // The one straight curve a load reads every straight edge as: a mesh
        // built here then settles (`settleAsLoaded`) without writing every edge.
        curve: LINE_CURVE,
    });
}

// ---------------------------------------------------------------------------
// Phase 2d — outer-loop → outer-loop + inner-loops splitter
// ---------------------------------------------------------------------------

/**
 * Post-process a merged mesh: for every face whose outer loop contains
 * one or more "bridge edges" (pairs where both half-edges of the same
 * undirected edge appear in the same outer loop), kill the bridges and
 * re-identify the resulting disjoint cycles as outer + inner loops.
 *
 * This is the kernel-level fix for Phase 2b's known limitation: when
 * `MergeController.mergeCoplanarFaces` collapses a triangulated annulus
 * into a single face, `killEdge`'s loop-stitching logic leaves one edge
 * as a bridge between what should be the outer perimeter and the inner
 * hole. The face is valid by loop-closure + face-ownership rules, but
 * its topology violates ADR-006's "outer loop + inner loops" separation.
 *
 * **Algorithm, per face:**
 *   1. Walk the outer loop, recording each half-edge.
 *   2. Flag any half-edge whose twin is also in the same walk — those
 *      twins together form a bridge edge.
 *   3. For each bridge, splice it out: point the two adjacent edges
 *      directly at each other (bypassing both halves of the bridge),
 *      then delete the bridge half-edges from `mesh.halfEdges`.
 *   4. What remains on `face.id` is N ≥ 2 disjoint cycles. Walk each
 *      cycle in turn (picking any un-walked surviving edge) and compute
 *      its absolute signed area projected onto the face's plane.
 *   5. The cycle with the largest |signed area| is the outer loop; all
 *      others are inner loops. Set `face.outerLoop` + `face.innerLoops`
 *      accordingly.
 *
 * **Limitations.**
 *   - Single-bridge (one hole per face) is the common case and is
 *     handled correctly. Multi-bridge (multiple holes in the same face)
 *     works via the same algorithm but has not been exhaustively tested;
 *     Phase 1 voids never produce multi-hole faces, so the fallback is
 *     acceptable.
 *   - The signed-area projection assumes faces are planar. For ruled
 *     faces the test is on the chord plane, which is a reasonable
 *     approximation for annular topologies that were only created by
 *     planar-face merging anyway.
 *   - Idempotent: a face with no bridges is untouched.
 */
function removeDetachedWires(mesh: HalfEdgeMesh): void {
    for (const h of [...mesh.halfEdges.values()]) {
        if (!mesh.halfEdges.has(h.id) || !isDetachedWire(h)) continue;
        const t = h.twin!;
        const vs = [h.vertex, t.vertex];
        removeFromRing(h);
        removeFromRing(t);
        for (const v of vs) {
            if (v.halfEdge === h || v.halfEdge === t) {
                const r = (v.halfEdge === h ? h : t).rotationNext;
                v.halfEdge = r && r !== h && r !== t ? r : null;
            }
        }
        mesh.halfEdges.delete(h.id);
        mesh.halfEdges.delete(t.id);
        mesh.spatialIndex.remove(h.id);
        mesh.spatialIndex.remove(t.id);
    }
}

/** @internal Exported for the sentinel regression. */
export function splitAnnularFaces(mesh: HalfEdgeMesh): void {
    for (const face of [...mesh.faces.values()]) {
        if (!face.outerLoop) continue;

        // Step 1: walk the outer loop, collect half-edges.
        // Must close before step 3 deletes anything.
        const MAX_LOOP_WALK = mesh.loopWalkBound();
        const loopEdges: HalfEdge[] = walkLoopStrict(face.outerLoop, 'splitAnnularFaces');
        const edgesInLoop = new Set<string>(loopEdges.map((e) => e.id));

        // Step 2: find bridges (edges whose twin is also in this loop).
        const bridgeHalves = new Set<string>();
        const bridges: HalfEdge[] = [];
        for (const he of loopEdges) {
            if (bridgeHalves.has(he.id)) continue;
            if (he.twin && edgesInLoop.has(he.twin.id)) {
                bridges.push(he);
                bridgeHalves.add(he.id);
                bridgeHalves.add(he.twin.id);
            }
        }

        if (bridges.length === 0) continue;

        // Step 3: splice out each bridge. Both halves belong to this
        // face's outer loop, so after splicing we're left with one
        // face-membership pool that splits into disjoint cycles.
        //
        // TODO(ADR-007 Phase 2d follow-up): this splice logic is
        // structurally the same as the `KEMR` Euler operator
        // (`EulerOperators.ts`) applied to each bridge in turn. Moving
        // to `KEMR` per bridge + a trailing signed-area classification
        // pass would centralize the loop-stitching invariants in one
        // place. Held for a dedicated refactor since KEMR's precondition
        // enforcement and assertion style change the error semantics.
        // Splicing bridges out of `face`'s outer loop changes
        // the loop walk, so cached simplicity is stale.
        invalidateFaceSimpleCache(mesh, face);
        for (const bridge of bridges) {
            const twin = bridge.twin!;
            const bPrev = bridge.prev;
            const bNext = bridge.next;
            const tPrev = twin.prev;
            const tNext = twin.next;
            if (!bPrev || !bNext || !tPrev || !tNext) continue;

            bPrev.next = tNext;
            tNext.prev = bPrev;
            tPrev.next = bNext;
            bNext.prev = tPrev;
            writeRingFromThreading([bPrev, tPrev]); // ADR-109 phase 1

            mesh.halfEdges.delete(bridge.id);
            mesh.halfEdges.delete(twin.id);
            mesh.spatialIndex.remove(bridge.id);
            mesh.spatialIndex.remove(twin.id);
        }

        // Post-splice invariant: `face.outerLoop` must point at a
        // surviving half-edge. The original `outerLoop` may have been
        // one of the deleted bridge halves — if we hit an early-exit
        // path below (cycles.length < 2 or null normal) without
        // repointing first, the face would keep a pointer to a deleted
        // edge and fail the validator. Repoint eagerly here so every
        // early-exit leaves the face in a valid state.
        const survivors = loopEdges.filter((e) => mesh.halfEdges.has(e.id));
        if (survivors.length === 0) {
            // Pathological: the entire loop was bridges. Nothing to
            // salvage — any subsequent validator pass will (correctly)
            // flag this face. Skip further processing.
            continue;
        }
        if (!mesh.halfEdges.has(face.outerLoop.id)) {
            face.outerLoop = survivors[0];
        }
        // `innerLoops` pre-split is empty; nothing to repoint.

        // Step 4: re-identify disjoint cycles. After bridge splicing
        // some of the original loop edges may be gone; the survivors
        // still belong to `face` and form N cycles.
        //
        // Explicit closure check: a walk that doesn't return to its
        // start edge (because `.next` hit null, cap exceeded, or a
        // foreign edge) is NOT a closed cycle. `signedArea` /
        // `cycleNormal` assume closed polygons, so a broken walk
        // becoming an outer or inner loop would produce garbage
        // geometry. Reject partial walks and treat as "skip this face".
        const seenCycleEdge = new Set<string>();
        const cycles: HalfEdge[][] = [];
        const collectClosedCycle = (startEdge: HalfEdge): HalfEdge[] | null => {
            const cycle: HalfEdge[] = [];
            const walkSeen = new Set<string>();
            let cur: HalfEdge | null = startEdge;
            for (let i = 0; i < MAX_LOOP_WALK; i++) {
                if (!cur || seenCycleEdge.has(cur.id) || walkSeen.has(cur.id)) {
                    // Visited before — not a closed walk starting at
                    // `startEdge`.
                    return null;
                }
                walkSeen.add(cur.id);
                cycle.push(cur);
                if (!cur.next) return null;
                cur = cur.next;
                if (cur.id === startEdge.id) {
                    // Closed: mark every edge seen globally and return.
                    for (const edge of cycle) seenCycleEdge.add(edge.id);
                    return cycle;
                }
            }
            // Cap exceeded without closing.
            return null;
        };

        let hasBrokenCycle = false;
        for (const startEdge of survivors) {
            if (seenCycleEdge.has(startEdge.id)) continue;
            const cycle = collectClosedCycle(startEdge);
            if (!cycle) {
                hasBrokenCycle = true;
                break;
            }
            cycles.push(cycle);
        }
        if (hasBrokenCycle) {
            // A broken walk after splicing: refuse rather than strand
            // half-edges on no loop.
            throw new FaceLoopCorruption('splitAnnularFaces', face.id, 'does-not-close', 'a cycle left by splicing out its bridges does not close');
        }

        if (cycles.length < 2) {
            // Splicing didn't produce disjoint cycles — either the
            // bridge detection was a false positive or the topology is
            // stranger than the annulus case this splitter targets.
            // `face.outerLoop` is already repointed to a survivor; the
            // face is validator-clean, just without holes.
            continue;
        }

        // Step 5: classify outer vs inner by signed-area magnitude.
        // Classify by the first cycle with a normal (the merge was
        // coplanar). With none, or a cycle under three edges, outer and
        // holes cannot be told apart.
        const normal = cycles.map(cycleNormal).find((n): n is Vector3 => n !== null);
        if (!normal || cycles.some((c) => c.length < 3)) {
            throw new FaceLoopCorruption(
                'splitAnnularFaces', face.id, 'does-not-close',
                `${cycles.length} cycles after splicing, ${normal ? 'one shorter than three edges' : 'none with a normal'}`,
            );
        }

        const cycleAreas = cycles.map((c) => Math.abs(signedArea(c, normal)));
        let outerIdx = 0;
        for (let i = 1; i < cycleAreas.length; i++) {
            if (cycleAreas[i] > cycleAreas[outerIdx]) outerIdx = i;
        }

        face.outerLoop = cycles[outerIdx][0];
        face.innerLoops = cycles.filter((_, i) => i !== outerIdx).map((c) => c[0]);
    }
}

/**
 * Compute an approximate normal for a cycle of half-edges using Newell's
 * method. Returns null for degenerate inputs (< 3 vertices / zero-length
 * result).
 */
function cycleNormal(cycle: HalfEdge[]): Vector3 | null {
    if (cycle.length < 3) return null;
    const n = new Vector3();
    for (let i = 0; i < cycle.length; i++) {
        const a = (cycle[i].twin ? cycle[i].twin!.vertex : cycle[(i - 1 + cycle.length) % cycle.length].vertex).position;
        const b = cycle[i].vertex.position;
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    // ADR-083 D2: |Newell|² is a length⁴, so "degenerate" is Family 5's
    // floor on the cycle's own extent (1e-20 at unit extent, as before).
    const pts = cycle.map((h) => h.vertex.position);
    if (n.lengthSq() < degenerateLoopAreaFloorSq(pts, CYCLE_NORMAL_AREA_CALIBRATION)) return null;
    return n.normalize();
}

/** {@link cycleNormal}'s degeneracy calibration: `(1e-10 · L²)²`, 1e-20 at unit extent. */
const CYCLE_NORMAL_AREA_CALIBRATION: DegenerateAreaCalibration = { rel: CYCLE_NORMAL_AREA_REL };

/**
 * Signed area of a half-edge cycle projected onto the plane whose
 * normal is `normal`. Positive = CCW from +normal, negative = CW.
 *
 * Used by `splitAnnularFaces` to pick the largest cycle as the outer
 * loop — orientation doesn't matter for that choice, only magnitude.
 */
function signedArea(cycle: HalfEdge[], normal: Vector3): number {
    if (cycle.length < 3) return 0;
    // Build an in-plane 2D basis.
    const up = Math.abs(normal.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    const u = new Vector3().crossVectors(up, normal).normalize();
    const v = new Vector3().crossVectors(normal, u).normalize();

    let area = 0;
    for (let i = 0; i < cycle.length; i++) {
        const pA = cycle[i].vertex.position;
        const pB = cycle[(i + 1) % cycle.length].vertex.position;
        const ax = pA.dot(u), ay = pA.dot(v);
        const bx = pB.dot(u), by = pB.dot(v);
        area += ax * by - bx * ay;
    }
    return area * 0.5;
}
