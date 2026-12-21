/**
 * ADR-036 Phase 5 — Triangle → half-edge mesh assembly.
 *
 * Takes the flat `BspPolygon[]` boundary produced by Phase 4
 * ({@link ./Recombine.ts#recombine}) and stitches it back into a
 * fully-wired {@link HalfEdgeMesh}. This is the bridge out of the BSP's
 * triangle-soup world and back into the kernel's DCEL.
 *
 * **How it works.** The recombined fragments are independent triangles
 * whose shared edges coincide only by coordinate (the BSP split the
 * same plane from both operands). To recover topology we:
 *
 *   1. **Weld vertices** ({@link ./VertexWeld.ts}): a quantized
 *      coordinate hash (the ADR's "endpoint-coordinate hash with epsilon
 *      merging"), which also joins two copies of one point that a cell
 *      boundary happens to run between. Truly-shared original vertices
 *      are bit-identical; intersection points computed along the same
 *      edge from both sides differ only at the floating-point tail, well
 *      inside `weldEpsilon`. The weld is the inverse of ADR-034's
 *      strict-manifold sanitizer — here we accept the epsilon merge
 *      because the BSP triangulation already coincides at exact
 *      predicates.
 *   2. **Emit an indexed soup** ({@link MeshGLSoupInput}) — deduplicated
 *      `vertProperties` plus a `triVerts` index buffer in the
 *      polygons' original (CCW-from-outward) winding.
 *   3. **Delegate** to {@link meshGLToHalfEdge}, the existing
 *      manifold-path assembler (ADR-007), which creates one `Face` per
 *      triangle and twin-links every shared edge by index pair.
 *
 * Reusing `meshGLToHalfEdge` is deliberate: ADR-036's reframe makes the
 * BSP Boolean and the ADR-007 manifold composer two producers of the
 * same triangle-soup → DCEL assembly, so they share one assembler
 * rather than each carrying its own.
 *
 * **Winding.** `meshGLToHalfEdge` does not correct winding; it trusts
 * the soup. Phase 2's tessellation gateway emits CCW-from-outward, and
 * Phase 4 flips difference's interior-B fragments (winding + normal),
 * so the welded `triVerts` already carry the correct outward winding.
 *
 * **Coplanar merge + re-tagging (Phase 6).** Phase 5 alone emits one
 * face per triangle, all tagged `{ kind: 'planar' }`. Phase 6 turns on
 * `mergeCoplanar` to coalesce adjacent coplanar triangles into n-gon
 * faces, then re-associates each result face with the parametric
 * surface descriptor recovered from its `sourceFace` lineage. To carry
 * that lineage across the weld, `assembleBrep` assigns each distinct
 * source face (`meshId|faceId`) a small integer ID, writes a
 * per-triangle `faceID` array into the soup, and asks
 * `meshGLToHalfEdge` for the `composedFaceToInputFaceIds` out-map;
 * {@link ./FaceRetag.ts#retagBooleanResultFaces} then consumes both to
 * set each face's `surface`. Both `mergeCoplanar` and `retagSurfaces`
 * default off so the bare Phase-5 contract (one planar face per
 * triangle) is preserved for callers/tests that want it.
 *
 * **Non-manifold output.** If the recombined boundary is not watertight
 * (e.g. the partial-coplanar limitation in Phase 4 left holes), the
 * shared-edge twin-link leaves boundary half-edges with a `null` twin
 * and the result is an open shell. Phase 5 returns it as-is; wrapping
 * that into a structured `BooleanResult` failure is Phase 7's job.
 *
 * @see ./Recombine.ts
 * @see ./FaceRetag.ts
 * @see ../half-edge/MeshGLConverter.ts
 * @see ADR-036
 */

import { meshGLToHalfEdge, type MeshGLSoupInput } from '../half-edge/MeshGLConverter';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { MergeController } from '../controller/MergeController';
import type { BspPolygon, SourceFaceTag } from './BspTree';
import {
    carryBooleanFaceTags, keepBooleanFaceIds,
    retagBooleanResultFaces,
    type SourceFaceRegistry,
} from './FaceRetag';
import { CRACK_WIDTH_IN_BANDS, resolveTJunctions, triangulateReconciled, type ReconciledPolygon } from './ResolveTJunctions';
import { splitTouchingLoops } from './TouchingLoopSplit';
import { zipRefitSpikes } from './RefitSpikes';
import { createVertexWeld } from './VertexWeld';
import { flatFinFragments } from './FlatFins';
import { separateSharedEdges } from './SharedEdgeSoup';
import { countCurvedFacets, refitTrimmedCurvedFaces, type TrimmedRailRefitReport } from './TrimmedRailRefit';
import { booleanChord } from './BooleanScale';
import { mendFoldedEdges, unfoldFlatPatches } from '../io/generated-import/foldedTriangles';
import { triangulateRings } from '../io/generated-import/ringTriangulation';
import { hypot3 } from '../math/hypot';

/**
 * Options for {@link assembleBrep}.
 *
 * @internal
 */
export interface AssembleBrepOptions {
    /**
     * Coordinate-weld tolerance: vertices whose coordinates round to the
     * same `weldEpsilon` grid cell are merged into one, and so is a vertex
     * within `weldEpsilon` of one in a neighboring cell. Defaults to
     * {@link TOLERANCES.booleanTessellationChord} (1e-6) — the same
     * bucket the BSP classification uses for its on-plane chord band, so
     * the whole Boolean pipeline runs on one tolerance.
     */
    weldEpsilon?: number;
    /**
     * Run the coplanar-merge post-pass in {@link meshGLToHalfEdge} to
     * coalesce adjacent coplanar triangles into n-gon faces. Default
     * `false`. Phase 6 callers pass `true` so the result is built from
     * merged parametric faces rather than raw triangles.
     */
    mergeCoplanar?: boolean;
    /**
     * ADR-036 Phase 6 — re-tag each result face with the
     * {@link FaceSurface} descriptor recovered from its `sourceFace`
     * lineage (planar → planar; degenerate-planar ruled quad → ruled;
     * everything else conservatively planar — see
     * {@link ./FaceRetag.ts}). Default `false`.
     *
     * Re-tagging consumes the per-triangle `sourceFace` tags, so it is
     * only meaningful when the input polygons carry them (the real
     * recombiner output does; bare test triangles may not). It implies
     * `mergeCoplanar` — a face's parametric kind is only well-defined
     * once its coplanar triangles are coalesced — so enabling
     * `retagSurfaces` forces the merge on regardless of the
     * `mergeCoplanar` value.
     */
    retagSurfaces?: boolean;
    /**
     * ADR-026 §G — after re-tagging, put every curved band a Boolean
     * trimmed back on its source surface
     * ({@link ./TrimmedRailRefit.ts#refitTrimmedCurvedFaces}): one face
     * per surviving region, the source kind when the region is the whole
     * domain, `trimmed-rail` otherwise. Implies `retagSurfaces`. Default
     * `false` — the gate ADR-026 §G.5 describes: nothing user-facing
     * passes it until the last slice lands.
     */
    refitCurvedFaces?: boolean;
    /** Filled with what the re-fit did, when `refitCurvedFaces` ran. */
    refitReport?: TrimmedRailRefitReport;
    /**
     * `separated` is increased by the number of vertices the assembly gave
     * each shell its own copy of, where the result's shells touch along an
     * edge ({@link separateSharedEdges}). Zero means no shells touch so.
     */
    sharedEdges?: { separated: number };
    /**
     * ADR-128 D2 — the tags of an operand's face, by its lineage key
     * (`meshId`, `faceId`). With `retagSurfaces`, each result face takes
     * the tags of every source face its triangles came from, and counts
     * as carried, not new (`CreationTags.markCarried`).
     */
    sourceTags?: (meshId: string, faceId: string) => readonly string[] | undefined;
    /** With `sourceTags`: each operand face's color, carried to the result faces it became (`carryBooleanFaceTags`). */
    sourceColor?: (meshId: string, faceId: string) => string | undefined;
    /**
     * With `retagSurfaces`: give result faces the ids of the source faces
     * their triangles came from (`keepBooleanFaceIds`), instead of the
     * fresh ids the assembly mints. `rank` orders the operands by their
     * lineage `meshId` (lower keeps its id where faces of both merged), or
     * is `null` for an operand whose ids no result face takes (the cutter
     * of a difference).
     */
    keepIds?: { rank: (meshId: string) => number | null };
    /**
     * With `retagSurfaces`: `count` is set to the number of result faces
     * that are flat facets of a curved source
     * ({@link ./TrimmedRailRefit.ts#countCurvedFacets}) — what this
     * assembly leaves faceted when it is the one returned.
     */
    curvedFacets?: { count: number };
    /**
     * The welded soup of these same `polygons` at this `weldEpsilon`
     * ({@link weldBooleanSoup}), when the caller assembles one boundary
     * more than once (`MeshBoolean` assembles it up to three times). The
     * assembly is the one it would build without it; only the weld, the
     * crack zip, the fin cancel and the shared-edge split are not redone.
     */
    welded?: WeldedSoup;
}

/**
 * A recombined boundary welded into a triangle soup: what every
 * assembly of that boundary builds first, whatever its options.
 * Read-only: each assembly copies what it hands on.
 * @internal
 */
export interface WeldedSoup {
    readonly weldEpsilon: number;
    /** The boundary after the crack zip ({@link resolveTJunctions}). */
    readonly reconciled: readonly ReconciledPolygon[];
    /** Flat `[x, y, z, …]` of the welded vertices, then the shared-edge copies. */
    readonly positions: readonly number[];
    /** Three welded indices per triangle. */
    readonly triVerts: readonly number[];
    /** Per triangle, the index in `reconciled` of the fragment it came from. */
    readonly triPoly: readonly number[];
    /** {@link separateSharedEdges}' groups, or `null` when it split nothing. */
    readonly separated: number[][] | null;
}

/**
 * Weld a recombined boundary into the soup {@link assembleBrep} builds
 * its mesh from: the crack zip on the assembly's weld, each fragment
 * triangulated on the welded indices (triangles two of whose corners
 * welded together dropped), fins and flat shells canceled, and the
 * vertices of an edge two shells share given one copy per shell.
 *
 * @param polygons The Phase 4 output.
 * @param weldEpsilon {@link AssembleBrepOptions.weldEpsilon}.
 * @internal
 */
export function weldBooleanSoup(
    polygons: readonly BspPolygon[],
    weldEpsilon: number = booleanChord(),
): WeldedSoup {
    // ADR-036 — crack reconciliation, on the SAME weld the assembly
    // indexes with. The BSP leaves edges the weld cannot twin: a crossing
    // vertex inserted on one fragment but not on its neighbor, and the
    // two operands' slightly different readings of one intersection
    // curve. `resolveTJunctions` zips those cracks by inserting existing
    // soup vertices as way-points on the open edges; a watertight soup
    // passes through by identity. See {@link ./ResolveTJunctions.ts}.
    // A flat fin hanging on an edge whose two sides were split apart
    // there is no fin triangle by triangle and not closed on its own: it
    // is dropped as fragments, before the crack zip closes what it hung on.
    const fins = flatFinFragments(polygons, weldEpsilon, (CRACK_WIDTH_IN_BANDS + 2) * weldEpsilon);
    if (fins.length > 0) {
        const dropped = new Set(fins);
        polygons = polygons.filter((_, p) => !dropped.has(p));
    }
    const weld = createVertexWeld(weldEpsilon);
    const reconciled = resolveTJunctions(polygons, weld);

    const positions = weld.positions;
    const triVerts: number[] = [];
    const triPoly: number[] = [];
    for (let p = 0; p < reconciled.length; p++) {
        const poly = reconciled[p];
        if (poly.vertices.length < 3) continue;
        const idxs = poly.vertices.map(weld.indexOf);
        // A fragment with way-points is triangulated so that no triangle
        // has its three vertices on one side (a vertex-0 fan emits flat
        // triangles there, whose diagonals the neighbor duplicates). See
        // {@link triangulateReconciled}.
        for (const [i, j, k] of triangulateReconciled(idxs.length, poly.waypoint)) {
            const a = idxs[i];
            const b = idxs[j];
            const c = idxs[k];
            // Drop triangles that became degenerate when two corners welded
            // to the same index — they carry no boundary and would create
            // zero-area faces the validator rejects.
            if (a === b || b === c || a === c) continue;
            triVerts.push(a, b, c);
            triPoly.push(p);
        }
    }

    // The fragment is all the plane and the lineage are read from, so
    // carrying it through the cancel carries both.
    cancelFins(triVerts, null, triPoly);
    // Two fragments that cover one flat region from both sides, each
    // triangulated its own way, are no fin triangle by triangle.
    cancelFlatShells(positions, triVerts, triPoly, reconciled, (CRACK_WIDTH_IN_BANDS + 2) * weldEpsilon);
    // A sliver the cut leaves in a flat region can come out turned over
    // among its neighbors: two triangles of one source face across an
    // edge, in one plane, wound against each other (a fold, validator rule
    // 20; the box subtract of ABC 00067109 and 00061720). Such a patch is
    // triangulated again from its outline, as an STL import's is.
    unfoldSourcePatches(positions, triVerts, triPoly, reconciled, (CRACK_WIDTH_IN_BANDS + 2) * weldEpsilon);
    // A fold left between two triangles of one face, curved faces too: the
    // other diagonal of their quad, or a needle's edge shorter than the
    // linear tolerance collapsed (`mendFoldedEdges`).
    mendSourceFolds(positions, triVerts, triPoly, reconciled, (CRACK_WIDTH_IN_BANDS + 2) * weldEpsilon);

    // An edge the result's shells only touch along is in the soup four
    // times; each shell gets its own copy of that edge's ends, and they
    // stay apart (ADR-110 as amended 2026-12-19). A soup with no such
    // edge is untouched.
    const separated = separateSharedEdges(positions, triVerts, weldEpsilon);
    return { weldEpsilon, reconciled, positions, triVerts, triPoly, separated };
}

/**
 * {@link unfoldFlatPatches} on the welded soup, in place: a patch holds
 * triangles of one source face only, so the re-tag reads each face's
 * lineage as before, and no point moves. A corner in line on the
 * outline gives a triangle of no area, which the reference assembly
 * allows (`MeshBoolean` reads it with rule 34 off) and the coplanar merge
 * takes in.
 */
function unfoldSourcePatches(
    positions: number[], triVerts: number[], triPoly: number[], reconciled: readonly ReconciledPolygon[], planeTol: number,
): void {
    const groups = new Map<string, number>();
    const group = triPoly.map((p) => {
        const tag = reconciled[p].sourceFace;
        const key = tag ? `${tag.meshId}|${tag.faceId}` : `#${p}`;
        let g = groups.get(key);
        if (g === undefined) groups.set(key, g = groups.size);
        return g;
    });
    const soup = { positions, tris: triVerts, triFace: triPoly, triPlane: new Array<number>(triPoly.length * 4).fill(0) };
    if (unfoldFlatPatches(soup, triangulateRings, planeTol, group) === 0) return;
    // Copied back element by element: a spread of a large soup overflows the stack.
    triVerts.length = soup.tris.length;
    for (let i = 0; i < soup.tris.length; i++) triVerts[i] = soup.tris[i];
    triPoly.length = soup.triFace.length;
    for (let i = 0; i < soup.triFace.length; i++) triPoly[i] = soup.triFace[i];
}

/**
 * {@link mendFoldedEdges} on the welded soup, in place, within each source
 * face (so both triangles keep its lineage).
 */
function mendSourceFolds(
    positions: number[], triVerts: number[], triPoly: number[], reconciled: readonly ReconciledPolygon[], planeTol: number,
): void {
    const groups = new Map<string, number>();
    const group = triPoly.map((p) => {
        const tag = reconciled[p].sourceFace;
        const key = tag ? `${tag.meshId}|${tag.faceId}` : `#${p}`;
        let g = groups.get(key);
        if (g === undefined) groups.set(key, g = groups.size);
        return g;
    });
    const soup = { positions, tris: triVerts, triFace: triPoly, triPlane: new Array<number>(triPoly.length * 4).fill(0) };
    if (mendFoldedEdges(soup, planeTol, group) === 0) return;
    triVerts.length = soup.tris.length;
    for (let i = 0; i < soup.tris.length; i++) triVerts[i] = soup.tris[i];
    triPoly.length = soup.triFace.length;
    for (let i = 0; i < soup.triFace.length; i++) triPoly[i] = soup.triFace[i];
}

/**
 * Assemble a recombined `BspPolygon[]` boundary into a wired
 * `HalfEdgeMesh`.
 *
 * @param polygons The Phase 4 output — the result solid's boundary as a
 *        flat triangle list. May be empty (→ an empty mesh).
 * @param options Weld tolerance, coplanar-merge toggle, and the
 *        ADR-036 Phase 6 `retagSurfaces` toggle.
 * @returns A fresh `HalfEdgeMesh`. Closed and `validateMesh`-passing
 *          when the input boundary is watertight and consistently wound.
 *          With `retagSurfaces`, surviving faces carry the parametric
 *          `FaceSurface` descriptor recovered from their `sourceFace`
 *          lineage instead of the default planar triangle descriptor.
 * @internal
 */
export function assembleBrep(
    polygons: readonly BspPolygon[],
    options: AssembleBrepOptions = {},
): HalfEdgeMesh {
    const weldEpsilon = options.weldEpsilon ?? booleanChord();
    const refitCurved = options.refitCurvedFaces ?? false;
    const retagSurfaces = (options.retagSurfaces ?? false) || refitCurved;
    // Re-tagging needs the coplanar merge to have run first (a face's
    // parametric kind is only well-defined once its triangles are
    // coalesced), so `retagSurfaces` implies `mergeCoplanar`.
    const mergeCoplanar = (options.mergeCoplanar ?? false) || retagSurfaces;

    const welded = options.welded ?? weldBooleanSoup(polygons, weldEpsilon);
    if (welded.weldEpsilon !== weldEpsilon) throw new Error('assembleBrep: the welded soup was welded at another tolerance');
    const { reconciled, positions, triVerts, triPoly, separated } = welded;
    if (separated && options.sharedEdges) options.sharedEdges.separated += separated.length;

    // ADR-036 Phase 6 — source-face lineage. Each distinct
    // `meshId|faceId` gets a stable integer ID written into the soup's
    // per-triangle `faceID` array. ID 0 is reserved for "no source
    // tag", so the first real source face is 1. The registry maps the
    // integer back to the source kind for re-tagging after assembly.
    const trackLineage = retagSurfaces;
    const idByKey = new Map<string, number>();
    const registry: SourceFaceRegistry = { byId: new Map() };
    const sourceIdOf = (own: SourceFaceTag | undefined): number => {
        if (!own) return 0; // no-source sentinel
        // ADR-026 §G slice 3 — under the curved re-fit a patch lying on its
        // wall counts as the wall (`SourceFaceTag.host`).
        const tag = refitCurved ? own.host ?? own : own;
        const key = `${tag.meshId}|${tag.faceId}`;
        const existing = idByKey.get(key);
        if (existing !== undefined) return existing;
        const id = idByKey.size + 1; // 1-based; 0 reserved
        idByKey.set(key, id);
        registry.byId.set(id, tag);
        return id;
    };

    // The plane each fragment was cut from, per emitted triangle: the
    // merge decides coplanarity by it (a needle's own corners cannot).
    // Read per fragment, in fragment order (the lineage IDs are numbered
    // in the order fragments are first seen), then per triangle.
    const polyFaceId: number[] = trackLineage ? new Array(reconciled.length).fill(0) : [];
    const polyPlane: number[] = mergeCoplanar ? new Array(4 * reconciled.length).fill(NaN) : [];
    for (let p = 0; p < reconciled.length; p++) {
        const poly = reconciled[p];
        if (poly.vertices.length < 3) continue;
        if (trackLineage) polyFaceId[p] = sourceIdOf(poly.sourceFace);
        const nLen = poly.normal.length();
        if (mergeCoplanar && nLen > 0) {
            const anchor = poly.vertices[0];
            const nx = poly.normal.x / nLen;
            const ny = poly.normal.y / nLen;
            const nz = poly.normal.z / nLen;
            polyPlane[4 * p] = nx;
            polyPlane[4 * p + 1] = ny;
            polyPlane[4 * p + 2] = nz;
            polyPlane[4 * p + 3] = nx * anchor.x + ny * anchor.y + nz * anchor.z;
        }
    }
    const triPlanes: number[] = [];
    const triFaceIds: number[] = [];
    for (const p of triPoly) {
        if (mergeCoplanar) triPlanes.push(polyPlane[4 * p], polyPlane[4 * p + 1], polyPlane[4 * p + 2], polyPlane[4 * p + 3]);
        // One faceID per emitted triangle, aligned with `triVerts`.
        if (trackLineage) triFaceIds.push(polyFaceId[p]);
    }

    // Double precision, NOT manifold's float32. The whole
    // BSP pipeline runs in doubles against a 1e-6 weld grid; rounding the
    // welded positions to float32 here moved each vertex by up to
    // |p|·2⁻²⁴ (≈1.7e-5 at building-scale offsets, 17× the weld grid).
    // On a tilted plane every coordinate rounds independently, so a thin
    // BSP fragment's normal tilted by ~1e-3 rad and the coplanar merge's
    // sag gate refused to fold it into its neighbor, leaving a digon
    // inner loop in the result. Axis-aligned planes hide it (a constant
    // coordinate rounds to one constant), and so does the origin.
    const soup: MeshGLSoupInput = {
        numProp: 3,
        vertProperties: new Float64Array(positions),
        triVerts: new Uint32Array(triVerts),
    };
    if (trackLineage) soup.faceID = new Uint32Array(triFaceIds);
    if (mergeCoplanar && !triPlanes.some(Number.isNaN)) {
        soup.triPlane = new Float64Array(triPlanes);
        // A fragment's vertex is off its plane by the weld at most (a cell
        // diagonal: under two bands), a way-point by the crack width.
        soup.triPlaneTolerance = (CRACK_WIDTH_IN_BANDS + 2) * weldEpsilon;
        // A sliver is folded into a neighbor only when its corners are on
        // one line to that same slack, not merely under the merge's area
        // floor (ADR-028 R4: thin triangles beside a revolved patch's rim,
        // a corner a tenth of a millimeter off the line, folded in as a
        // spike the soup could not triangulate).
        const slack = soup.triPlaneTolerance;
        soup.sliverIsStraight = (corners) => cornersOnOneLine(corners, slack);
    }

    if (!retagSurfaces) {
        const mesh = meshGLToHalfEdge(soup, { mergeCoplanar });
        if (mergeCoplanar) finalizeMergedBoolean(mesh, weldEpsilon);
        return mesh;
    }

    // Phase 6: ask the converter for the result-face → source-ID map,
    // then re-tag each surviving face's surface descriptor from its
    // lineage. The converter only populates the map when `soup.faceID`
    // is present (set above).
    const composedFaceToInputFaceIds = new Map<string, Set<number>>();
    const mesh = meshGLToHalfEdge(soup, {
        mergeCoplanar,
        composedFaceToInputFaceIds,
    });
    retagBooleanResultFaces(mesh, composedFaceToInputFaceIds, registry);
    if (mergeCoplanar) finalizeMergedBoolean(mesh, weldEpsilon, composedFaceToInputFaceIds);
    if (options.curvedFacets && !refitCurved) {
        options.curvedFacets.count = countCurvedFacets(mesh, composedFaceToInputFaceIds, registry);
    }
    if (refitCurved) {
        // ADR-128: the faces it makes join the lineage, so they keep their tags.
        const report = refitTrimmedCurvedFaces(mesh, composedFaceToInputFaceIds, registry, options.sourceTags ? composedFaceToInputFaceIds : undefined);
        if (options.refitReport) Object.assign(options.refitReport, report);
        // The re-fit moves a wall's chord ends onto its curve, which can
        // land a flat face's edge along the wall on one of that face's own
        // corners (a box corner on a cylinder's ruling): the touch is cut
        // here, as the merge's are (fuzz hunt d51db0e2ea, run 73).
        if (mergeCoplanar) splitTouchingLoops(mesh, weldEpsilon, composedFaceToInputFaceIds);
        // It can also close a strip between a wall and an edge beside it to no width (`RefitSpikes.ts`).
        if (mergeCoplanar) zipRefitSpikes(mesh, weldEpsilon);
    }
    if (options.sourceTags) carryBooleanFaceTags(mesh, composedFaceToInputFaceIds, registry, options.sourceTags, options.sourceColor);
    if (options.keepIds) {
        const renamed = keepBooleanFaceIds(mesh, composedFaceToInputFaceIds, registry, options.keepIds.rank);
        // The re-fit's report names faces by id: by the ids they now have.
        if (options.refitReport && renamed.size > 0) {
            Object.assign(options.refitReport, { refitted: options.refitReport.refitted.map((r) => ({ ...r, faceId: renamed.get(r.faceId) ?? r.faceId })) });
        }
    }
    return mesh;
}

/**
 * Remove every pair of triangles on the same three welded vertices with
 * opposite winding (a fin: two coincident triangles back to back), in
 * place. `planes` (four numbers a triangle) and `faceIds`, when given,
 * are kept aligned.
 *
 * Two fragments that share an edge `B … C` and each carry the same
 * way-point `W` beside `B` (the other operand's reading of `B`, within
 * the crack width of it) both emit the triangle `W B C`, one each way.
 * Neither can avoid it: `W … C` is the only diagonal that does not lie
 * along a side. The pair encloses nothing; with it gone the two
 * fragments meet along `W … C`.
 * @internal
 */
export function cancelFins(tris: number[], planes: number[] | null, faceIds: number[] | null): void {
    const n = tris.length / 3;
    /** Sorted-vertex key → triangles on it, by winding parity. */
    const byKey = new Map<string, { even: number[]; odd: number[] }>();
    for (let t = 0; t < n; t++) {
        const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
        const lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi;
        // Even iff (a, b, c) is a rotation of (lo, mid, hi).
        const even = (a === lo && b === mid) || (b === lo && c === mid) || (c === lo && a === mid);
        const key = `${lo}|${mid}|${hi}`;
        let e = byKey.get(key);
        if (!e) byKey.set(key, (e = { even: [], odd: [] }));
        (even ? e.even : e.odd).push(t);
    }
    const dead = new Set<number>();
    for (const e of byKey.values()) {
        const pairs = Math.min(e.even.length, e.odd.length);
        for (let i = 0; i < pairs; i++) { dead.add(e.even[i]); dead.add(e.odd[i]); }
    }
    if (dead.size === 0) return;
    let w = 0;
    for (let t = 0; t < n; t++) {
        if (dead.has(t)) continue;
        for (let k = 0; k < 3; k++) tris[3 * w + k] = tris[3 * t + k];
        if (planes) for (let k = 0; k < 4; k++) planes[4 * w + k] = planes[4 * t + k];
        if (faceIds) faceIds[w] = faceIds[t];
        w++;
    }
    tris.length = 3 * w;
    if (planes) planes.length = 4 * w;
    if (faceIds) faceIds.length = w;
}

/**
 * Remove every set of triangles that is closed on its own and lies in one
 * plane (a flat shell: two coincident faces back to back), in place.
 * `triPoly` (the fragment of each triangle) is kept aligned; `polys` gives
 * each fragment's plane.
 *
 * {@link cancelFins} finds such a pair only when both sides are
 * triangulated alike. Where a union's operands meet along a face of each
 * that lies in the other's plane (DeepCAD 0055: a prism's wall and a
 * short wall of its neighbor, a few hundredths of a degree apart), the
 * BSP keeps both pieces, split and triangulated differently on each side:
 * no two triangles share three corners, and the pair assembled as a
 * second shell of no volume that passed validation. A closed surface in
 * one plane encloses nothing, so a solid never holds one.
 *
 * Triangles join when they share an edge and each lies within
 * `tolerance` of the other's fragment plane; a group is removed when
 * every edge in it is used once each way within the group and every
 * corner lies within `tolerance` of its first fragment's plane. A group
 * that takes in any part of a real face is open, and stays.
 * @internal
 */
export function cancelFlatShells(
    positions: readonly number[],
    tris: number[],
    triPoly: number[],
    polys: readonly BspPolygon[],
    tolerance: number,
): void {
    const n = tris.length / 3;
    if (n < 2) return;
    const nv = positions.length / 3;
    const offPlane = (p: number, v: number): number => {
        const poly = polys[p];
        const len = poly.normal.length();
        if (!(len > 0)) return Infinity;
        const o = poly.vertices[0];
        return Math.abs(
            (poly.normal.x * (positions[3 * v] - o.x)
                + poly.normal.y * (positions[3 * v + 1] - o.y)
                + poly.normal.z * (positions[3 * v + 2] - o.z)) / len,
        );
    };
    const onPlaneOf = (t: number, p: number): boolean =>
        offPlane(p, tris[3 * t]) <= tolerance && offPlane(p, tris[3 * t + 1]) <= tolerance && offPlane(p, tris[3 * t + 2]) <= tolerance;

    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (i: number): number => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
    };
    /** Undirected edge → the first triangle seen on it, and the rest. */
    const byEdge = new Map<number, number[]>();
    for (let t = 0; t < n; t++) {
        for (let k = 0; k < 3; k++) {
            const a = tris[3 * t + k], b = tris[3 * t + (k + 1) % 3];
            const key = a < b ? a * nv + b : b * nv + a;
            const on = byEdge.get(key);
            if (on) on.push(t); else byEdge.set(key, [t]);
        }
    }
    for (const on of byEdge.values()) {
        for (let i = 0; i < on.length; i++) {
            for (let j = i + 1; j < on.length; j++) {
                const s = on[i], t = on[j];
                if (find(s) === find(t)) continue;
                if (onPlaneOf(s, triPoly[t]) && onPlaneOf(t, triPoly[s])) parent[find(s)] = find(t);
            }
        }
    }

    const groups = new Map<number, number[]>();
    for (let t = 0; t < n; t++) {
        const r = find(t);
        const g = groups.get(r);
        if (g) g.push(t); else groups.set(r, [t]);
    }
    const dead = new Set<number>();
    for (const g of groups.values()) {
        if (g.length < 2) continue;
        // Closed on its own: every directed edge in the group meets its reverse.
        const balance = new Map<number, number>();
        for (const t of g) {
            for (let k = 0; k < 3; k++) {
                const a = tris[3 * t + k], b = tris[3 * t + (k + 1) % 3];
                const key = a < b ? a * nv + b : b * nv + a;
                balance.set(key, (balance.get(key) ?? 0) + (a < b ? 1 : -1));
            }
        }
        let closed = true;
        for (const c of balance.values()) if (c !== 0) { closed = false; break; }
        if (!closed) continue;
        const p0 = triPoly[g[0]];
        if (!g.every((t) => onPlaneOf(t, p0))) continue;
        for (const t of g) dead.add(t);
    }
    if (dead.size === 0) return;
    let w = 0;
    for (let t = 0; t < n; t++) {
        if (dead.has(t)) continue;
        for (let k = 0; k < 3; k++) tris[3 * w + k] = tris[3 * t + k];
        triPoly[w] = triPoly[t];
        w++;
    }
    tris.length = 3 * w;
    triPoly.length = w;
}

/**
 * Post-merge cleanup for the BSP Boolean result — run only when the
 * coplanar merge coalesced the triangle soup into n-gon faces. Two passes,
 * each removing a class of non-minimal vertex the merge can leave behind,
 * then a third that cuts a flat face whose outline touches itself at a
 * corner on its own edge into the regions either side of the touch
 * ({@link splitTouchingLoops}):
 *
 *  1. **Collapse redundant degree-2 collinear vertices**
 *     ({@link MergeController.mergeCollinearEdges}). The BSP fragments one
 *     operand's faces with the OTHER operand's planes; where a wall plane
 *     crosses a far BOUNDARY edge it deposits a way-point that — once the
 *     coplanar merge has fused the triangles around it — sits mid-edge
 *     with exactly two collinear incident edges. That is valid topology
 *     but non-minimal: a direct modeler removes such
 *     Steiner points so a merged coplanar region is bounded by as few
 *     edges as its geometry allows. (Motivating case: the stacked
 *     box-on-slab union leaves host A's z=0 bottom an 8-gon with four such
 *     points on the x=1 / x=2 / y=1 / y=2 wall-plane crossings; this
 *     collapses it to its canonical quad, and the whole result from 24
 *     vertices to 16.) The pass is ADR-002-safe — `mergeCollinearEdges`
 *     refuses any vertex on a rail-bearing face — so a re-tagged ruled
 *     quad's rails are never severed.
 *  2. **Prune orphaned (degree-0) vertices** the coplanar merge left
 *     isolated — see {@link pruneOrphanVertices}.
 *  3. **Cut touching outlines** ({@link splitTouchingLoops}), last, so
 *     the edge it splits is the whole edge the first pass left.
 *
 * Order is independent: (1) only removes degree-2 vertices and orphans
 * nothing (`killVertex` deletes the merged-away vertex itself); (2) only
 * removes degree-0 vertices, which (1) skips (they have no `halfEdge`).
 * Collinear-merge runs first so the final state is fully swept. The cut
 * puts a corner on the split edge that has more than two edges, which the
 * first pass would keep anyway.
 *
 * Kept here in the BSP assembler — NOT in the shared
 * {@link meshGLToHalfEdge} merge orchestration — so the production
 * the polyhedral composer / DisjointShells paths (which assemble through the
 * same converter on every interactive recomposition) are untouched. This
 * is the lowest-blast-radius placement for a Boolean-result-quality pass.
 *
 * Spatial-index note: `killVertex` de-indexes the vertices and half-edges
 * it deletes and re-rasterizes each surviving extended edge at its new
 * endpoints (`reindexExtendedSurvivor`; pinned by
 * `KillVertex.spatialIndex.audit.test.ts`), so the edge index is exact
 * straight out of this pass, with no round-trip needed.
 */
function finalizeMergedBoolean(mesh: HalfEdgeMesh, weldEpsilon: number, lineage?: Map<string, Set<number>>): void {
    new MergeController(mesh).mergeCollinearEdges();
    pruneOrphanVertices(mesh);
    splitTouchingLoops(mesh, weldEpsilon, lineage);
}

/**
 * Delete vertices left with no incident half-edge after the coplanar
 * merge (ADR-036).
 *
 * The T-junction reconciliation ({@link ./ResolveTJunctions.ts}) makes
 * the welded soup watertight by subdividing neighbor edges at the
 * crossing vertices one operand's wall planes introduce on the other's
 * far faces. Many of those crossing vertices are interior to a face that
 * stays flat (the splits there were spurious — far from the actual
 * coincidence), so the coplanar merge dissolves all of their incident
 * edges and they become isolated points: degree-0 vertices that still sit
 * in `mesh.vertices`.
 *
 * An isolated vertex is invalid B-rep content — it belongs to no face,
 * no edge, and no shell — and it inflates the connected-component count
 * ({@link ../half-edge/MeshValidator.ts#computeEulerPoincareCounts}'s
 * `C`), breaking the Euler–Poincaré balance the result must satisfy.
 * `meshGLToHalfEdge`'s merge re-seeds such a vertex's `halfEdge` to
 * `null` but does not remove it; this pass completes that cleanup for the
 * Boolean path.
 *
 * Scoped to the merged Boolean result (only ever called when
 * `mergeCoplanar` ran, and the merge is the only thing that orphans a
 * vertex here) — the raw triangle-soup assembly references every welded
 * vertex by construction, so it has nothing to prune.
 *
 * A vertex is "orphaned" iff no half-edge points to it. By kernel
 * convention `he.vertex` is the half-edge's destination, so the union of
 * every `he.vertex` is exactly the set of vertices that still bound an
 * edge; any vertex outside it is incident to nothing.
 */
function pruneOrphanVertices(mesh: HalfEdgeMesh): void {
    const referenced = new Set<string>();
    for (const he of mesh.halfEdges.values()) referenced.add(he.vertex.id);

    for (const v of [...mesh.vertices.values()]) {
        if (referenced.has(v.id)) continue;
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
}

/** Is every point within `tolerance` of the line through the two of them
 * farthest apart? */
function cornersOnOneLine(points: readonly Vector3[], tolerance: number): boolean {
    let a = points[0], b = points[0], far = -1;
    for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            const d = points[i].distanceToSquared(points[j]);
            if (d > far) { far = d; a = points[i]; b = points[j]; }
        }
    }
    if (far <= 0) return true;
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    for (const p of points) {
        const px = p.x - a.x, py = p.y - a.y, pz = p.z - a.z;
        const cx = py * uz - pz * uy, cy = pz * ux - px * uz, cz = px * uy - py * ux;
        if (hypot3(cx, cy, cz) / Math.sqrt(far) > tolerance) return false;
    }
    return true;
}

