/**
 * The arrangement route of an erase: the edges taken out of the plane's
 * arrangement (or of a face cluster's) and the faces re-derived from the
 * cells that remain.
 *
 * `tryArrangementErase` declines what it cannot route; `EraseController`
 * then kills the faces at the edges, which merges nothing.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { cellContains, interiorPoint, type Cell, type CellDiff } from './Arrangement2D';
import { edgeStoresRadialRing, halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { buildPlaneFrame, collectCluster } from './PlanarClusters';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { planEntangledSync } from './EntangledSyncPlan';
import type { EraseEdgesResult } from '../controller/EraseController';
import { MergeController } from '../controller/MergeController';
import { refreshFlatSurface } from '../controller/EraseSurgery';
import { EMPTY_ID_SET, curvedStructureOk, planeTolerance, runSync, sketchValidate } from './ArrangementSync';
import { adoptFaceCluster, adoptSketchPlane } from './ClusterAdoption';
import { validateClusterSync } from './ClusterSync';

/**
 * The eraser entry point, called by `eraseEdges` (EraseController)
 * before its legacy per-edge classification. Returns `null` — meaning
 * "not routed, run the legacy path" — when any target edge is off the
 * z=0 plane (or curved), or when the plane
 * fails the purity/adoption gate. When routed, the targets' fragments
 * are removed from the arrangement (with the collinear pass-through
 * heal mirroring the legacy KVE heal) and faces derive from the diff:
 * the KEF-merge / face-kill / slit-unthread semantics of the legacy erase are
 * what the cell-diff produces structurally.
 *
 * `keepUnhealed` is the vertex a vertex-erase is taking apart
 * (`eraseVertices`). The collinear heal must leave it alone on both
 * routes: healing it would fuse its two remaining collinear edges into
 * one and keep them, when the gesture asked for every edge at that
 * vertex to go.
 * @internal
 */
export function tryArrangementErase(
    mesh: HalfEdgeMesh,
    ids: ReadonlySet<string>,
    keepUnhealed: Vertex | null = null,
): EraseEdgesResult | null {
    // Resolve to live logical edges (dedupe twin halves / duplicates).
    const targets: HalfEdge[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he || seen.has(he.id)) continue;
        for (const x of halfEdgesOfEdge(he)) seen.add(x.id); // ADR-110: an edge once, every use
        targets.push(he);
    }
    if (targets.length === 0) return null; // legacy no-ops identically
    // ADR-110 Q2 — an edge with more than one use loses every face on it,
    // which is the legacy erase's (the arrangement sees only the uses in
    // its plane).
    if (targets.some(edgeStoresRadialRing)) return null;

    const ctx = adoptSketchPlane(mesh, []);
    if (!ctx) {
        // ADR-080 Phase 2 (first slice): not a pure sketch plane — try
        // the coplanar-cluster route (interior cluster edges only).
        return tryClusterErase(mesh, targets, keepUnhealed) ?? tryAcrossOpeningErase(mesh, targets, keepUnhealed);
    }

    const fragIds = new Set<number>();
    for (const he of targets) {
        const fid = ctx.heToFrag.get(he.id);
        // Off the sketch plane (or not managed by it): the edge's own
        // faces may still be one plane's cluster (plan 080 P4).
        if (fid === undefined) return tryClusterErase(mesh, targets, keepUnhealed) ?? tryAcrossOpeningErase(mesh, targets, keepUnhealed);
        fragIds.add(fid);
    }

    const keepVid = keepUnhealed ? ctx.vertexToVid.get(keepUnhealed.id) : undefined;
    const result = runSync(
        mesh,
        ctx,
        'arrangementFaceSync/erase',
        (arr) => {
            arr.removeFragments(fragIds, keepVid === undefined ? undefined : new Set([keepVid]));
        },
        sketchValidate(ctx),
    );
    if (!result) return null; // a curved structure the mesh cannot carry → legacy

    return classifyEraseDiff(result.diff, fragIds.size, ctx.facelessCells, result.plan.voidAfter);
}

/**
 * Classify a completed erase diff into the legacy result shape: a
 * killed cell whose region was absorbed by a surviving/created cell is
 * a MERGE (the erased edge divided two coplanar regions); a killed
 * cell whose region fell open to the unbounded face is a DELETION.
 * Void cells (ADR-080 Phase 2, second slice) carry no faces, so they
 * count on neither side of the classification.
 */
function classifyEraseDiff(
    diff: CellDiff,
    edgesErased: number,
    voidBefore: ReadonlySet<string> = EMPTY_ID_SET,
    voidAfter: ReadonlySet<string> = EMPTY_ID_SET,
): EraseEdgesResult {
    const afterCells: Cell[] = [
        ...diff.survived.map((s) => s.after),
        ...diff.created,
    ].filter((c) => !voidAfter.has(c.id));
    let facesMerged = 0;
    let facesDeleted = 0;
    for (const killed of diff.killed) {
        if (voidBefore.has(killed.id)) continue; // void region: no face to merge/delete
        const rep = interiorPoint(killed);
        const absorbed = rep !== null && afterCells.some((c) => cellContains(c, rep));
        if (absorbed) facesMerged++;
        else facesDeleted++;
    }
    return { edgesErased, facesMerged, facesDeleted };
}

/**
 * The erase of lines of a flat face with an opening that lines divide (a
 * tunnel's mouth, an L's notch): the lines across it, which one face has
 * on both sides, and the lines beside it, between two faces of the plane.
 * They are taken out of the plane as a draw there puts them in, with the
 * walls that close under the opening ({@link planEntangledSync}).
 */
function tryAcrossOpeningErase(mesh: HalfEdgeMesh, targets: HalfEdge[], keepUnhealed: Vertex | null): EraseEdgesResult | null {
    // A line that ends a face (nothing on its other side) merges nothing.
    if (targets.some((he) => !he.face || !he.twin?.face)) return null;
    const faces = new Set(targets.flatMap((he) => [he.face!, he.twin!.face!]));
    const [first] = faces;
    const normal = flatFaceNormal(mesh, first);
    if (!normal) return null;
    const pts = targets.flatMap((he) => [he.vertex.position, he.twin!.vertex.position]);
    for (const n of [normal, normal.clone().negate()]) {
        const ctx = adoptSketchPlane(mesh, pts, buildPlaneFrame(n, pts[0]), true, true);
        if (!ctx?.anchors) continue;
        const fragIds = new Set<number>();
        for (const he of targets) {
            const fid = ctx.heToFrag.get(he.id);
            if (fid !== undefined) fragIds.add(fid);
        }
        if (fragIds.size !== targets.length || [...fragIds].some((id) => ctx.constraintFragIds.has(id))) return null;
        // The walls' edges in the plane stay as they are: their ends heal on
        // the mesh, below.
        const keep = new Set(ctx.arr.allFragments().flatMap((f) => (ctx.constraintFragIds.has(f.id) ? [f.a, f.b] : [])));
        const keepVid = keepUnhealed ? ctx.vertexToVid.get(keepUnhealed.id) : undefined;
        if (keepVid !== undefined) keep.add(keepVid);
        const ends = new Set(targets.flatMap((he) => [he.vertex.id, he.twin!.vertex.id]));
        const result = runSync(
            mesh, ctx, 'arrangementFaceSync/opening-erase',
            (arr) => arr.removeFragments(fragIds, keep),
            (after, diff) => (curvedStructureOk(ctx.arr, after) ? planEntangledSync(ctx, after, diff, []) : null),
        );
        if (!result) continue;
        // An end in the middle of a rim edge goes with the line: the edge's
        // two pieces are one again (`mergeCollinearEdges` keeps a corner).
        // The rim is a hole of the face, so no rail of the face is on it:
        // the face is read as planar until the points are gone (ADR-002).
        if (keepUnhealed) ends.delete(keepUnhealed.id);
        const kept = [...faces].filter((f) => mesh.faces.has(f.id));
        for (const f of kept) f.surface = { kind: 'planar' };
        new MergeController(mesh).mergeCollinearEdges(ends);
        for (const f of kept) refreshFlatSurface(mesh, f);
        return classifyEraseDiff(result.diff, fragIds.size, ctx.voidCellIds, result.plan.voidAfter);
    }
    return null;
}

/**
 * The cluster erase route (called by `tryArrangementErase` when the
 * sketch-plane adoption declines). Routes when every target is an
 * INTERIOR fragment of one adoptable cluster. Directly erasing a
 * boundary (constraint) fragment still goes legacy (a face-kill on the
 * shell). But an interior erase whose removal strands a boundary T-split
 * point as a collinear pass-through — the heal-erase, the mirror of a
 * boundary T-split — now routes: the arrangement is told to protect the
 * constraint endpoints from its own collinear heal (so the boundary
 * children stay live and rule 1 passes), and reconcile mirrors the merge
 * on the 3D mesh with the legacy KVE (ADR-080 Phase 2, third slice).
 */
function tryClusterErase(
    mesh: HalfEdgeMesh,
    targets: HalfEdge[],
    keepUnhealed: Vertex | null,
): EraseEdgesResult | null {
    const planeTol = planeTolerance(mesh, []);
    if (planeTol <= 0) return null;
    let seed: Face | null = null;
    for (const he of targets) {
        seed = he.face ?? he.twin?.face ?? null;
        if (seed) break;
    }
    if (!seed) return null; // free-wire targets → legacy handles fine
    const cluster = collectCluster(mesh, seed, planeTol);
    if (!cluster) return null;
    const ctx = adoptFaceCluster(mesh, cluster);
    if (!ctx) return null;

    const fragIds = new Set<number>();
    for (const he of targets) {
        const fid = ctx.heToFrag.get(he.id);
        if (fid === undefined) return null; // outside this cluster → legacy
        if (ctx.constraintFragIds.has(fid)) return null; // boundary erase → legacy
        fragIds.add(fid);
    }

    // The vertex a vertex-erase is taking apart is healed by neither side:
    // not by the arrangement (interior vertex), and not by reconcile's KVE
    // (a boundary T-split point).
    const keepVid = keepUnhealed ? ctx.vertexToVid.get(keepUnhealed.id) : undefined;
    const protectedVids =
        keepVid === undefined ? ctx.constraintVids : new Set([...ctx.constraintVids, keepVid]);
    const result = runSync(
        mesh,
        ctx,
        'arrangementFaceSync/cluster-erase',
        (arr) => arr.removeFragments(fragIds, protectedVids),
        (after, d) => {
            const plan = validateClusterSync(ctx, after, d);
            if (!plan || keepVid === undefined) return plan;
            return { ...plan, healVids: plan.healVids.filter((vid) => vid !== keepVid) };
        },
    );
    if (!result) return null; // e.g. an escaping heal / non-mirrorable change → legacy
    return classifyEraseDiff(
        result.diff,
        fragIds.size,
        ctx.voidCellIds,
        result.plan.voidAfter,
    );
}
