/**
 * The kernel half of the Line tool's commit, shared
 * by the line tool and the `drawPolyline` verb so a line drawn headlessly is
 * the line the gesture draws: the ends resolved to mesh vertices (reuse,
 * split, or a fresh vertex), the segment drawn through
 * `sketchDrawSegment` (crossings split, a coincident edge welded, a chord
 * across a face splitting it, a loop closing a face, a line across an
 * opening bridging it), the ADR-026 surface-trim route on a curved host,
 * and the lineage stamp.
 *
 * Points are in the mesh's own frame (the active Context's). Every
 * function here mutates the mesh, so it runs inside the caller's
 * `SnapshotCommand` closure.
 * @internal
 */
import { toleranceContext } from '../ToleranceContext';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { markPresence, type IdsBefore } from '../half-edge/PresenceMark';
import type { Vector3 } from '../math/linear';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { hasRails } from '../half-edge/FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { edgePieceHolding } from '../half-edge/SplitPiece';
import { stampTracedTopology } from '../half-edge/TracedTopologyStamp';
import { tagWindowPanesAsHostPatch } from '../half-edge/WindowPaneHostPatch';
import type { EntityLineage } from '../lineage';
import { retagEdgeAsSurfaceTrim } from '../half-edge/MeshSurfaceTrimEdges';
import { withLinesOnSurface } from '../half-edge/LinesOnSurface';

/**
 * One end of a drawn segment, in the mesh's own frame.
 * @internal
 */
export interface LineEnd {
    position: Vector3;
    /** A vertex of this mesh the end snapped to: reused when it still exists. */
    vertexId?: string;
    /** A half-edge of this mesh the end snapped onto (midpoint / on-edge): split at `position`. */
    edgeId?: string;
}

/**
 * Where a segment ended: the vertex the next segment of a chain starts
 * from, and whether reaching it split an edge (the tool ends its chain then).
 * @internal
 */
export interface ResolvedLineEnd {
    vertex: Vertex;
    wasSplit: boolean;
}

/**
 * Resolve a segment's end to a mesh vertex: the snapped vertex, a split of
 * the snapped edge, a split of an edge the point lies on, else a fresh
 * vertex. `madeBySplit` names vertices this segment's other end split
 * into existing edges, so both ends naming one edge (a chord rim to rim)
 * split the right piece (`SplitPiece.ts`).
 * @internal
 */
export function resolveLineEnd(
    mesh: HalfEdgeMesh,
    end: LineEnd,
    madeBySplit: ReadonlySet<Vertex> = new Set(),
): ResolvedLineEnd {
    const local = end.position;
    if (end.vertexId) {
        const vertex = mesh.vertices.get(end.vertexId);
        if (vertex) return { vertex, wasSplit: false };
    }
    if (end.edgeId) {
        const edge = mesh.halfEdges.get(end.edgeId);
        if (edge) {
            // A point on the edge already a vertex of it (the other end of
            // this segment split it there, or its own end) is that vertex:
            // a split there would leave a straight edge of no length.
            const piece = edgePieceHolding(mesh, edge, local, madeBySplit);
            const tol = activeWeldTolerance();
            for (const v of [piece.twin?.vertex, piece.vertex]) {
                if (v && v.position.distanceTo(local) <= tol) return { vertex: v, wasSplit: false };
            }
            return { vertex: mesh.splitEdge(piece, local.clone()), wasSplit: true };
        }
    }
    // Before creating a new vertex in free space, check whether the point
    // is an existing vertex or lies on an existing edge (e.g. a snap to an
    // intersection that sits on top of an edge) — if so, weld to it or
    // split that edge instead, within the kernel's weld tolerance (as
    // `resolveDrawVertex` does). Tool points arrive already snapped, so
    // this is a weld, not a pick aperture: a fixed 0.1 here split an edge
    // that merely passed near a short polyline's next point, at its own
    // end, and the loop formed no face. Split at the point of the edge
    // nearest `local` (as Offset's `vertexAt` does): an arc split off its
    // curve misses its new vertex.
    const tol = activeWeldTolerance();
    const existingVertex = mesh.findVertexAt(local, tol);
    if (existingVertex) return { vertex: existingVertex, wasSplit: false };
    const existingEdge = mesh.findEdgeAtPoint(local, tol);
    if (existingEdge) {
        return { vertex: mesh.splitEdge(existingEdge, mesh.nearestPointOnEdge(existingEdge, local) ?? local.clone()), wasSplit: true };
    }
    return { vertex: mesh.addVertex(local.clone()), wasSplit: false };
}

/**
 * Whether `face` is a curved host the Line draws onto as a surface trim
 * (ADR-026 Phase 4): a ruled face with rails (a cylinder / developable
 * side patch) or a trimmed-rail wall.
 * @internal
 */
export function isSurfaceTrimHost(face: Face): boolean {
    return hasRails(face.surface) || face.surface.kind === 'trimmed-rail';
}

/**
 * ADR-026 Phase 4 — after the topology for one drawn segment is created,
 * upgrade the eligible new edges to `SurfaceTrim` against `host`
 * (`retagEdgeAsSurfaceTrim` keeps a straight ruling a `LineCurve`).
 *
 * ADR-026 Q8 — when the segment closed a window loop, the new pane (a
 * face absent from `preFaceIds`) is re-kinded `host-patch` if validator
 * rule 18 accepts it; it stays `planar` while rule 18's lazy chunk is
 * still loading.
 *
 * ADR-026 4c-S — last, when anything drawn on a monogon wall now meets its
 * seam pillar, the pillar is moved to the clearest ruling. Skipped while
 * the lazy chunk is loading (the next segment on the wall retries).
 * @internal
 */
export function applySurfaceTrim(
    mesh: HalfEdgeMesh,
    host: Face,
    segments: readonly HalfEdge[],
    preFaceIds: IdsBefore | null,
): void {
    for (const seg of segments) {
        retagEdgeAsSurfaceTrim(mesh, seg, host);
    }
    if (preFaceIds) {
        const fresh = [...mesh.faces.values()].filter((f) => !preFaceIds.has(f.id));
        if (fresh.length > 0) tagWindowPanesAsHostPatch(mesh, host, fresh);
    }
    developedArcImplOrNull()?.seam.relocateSeamIfStraddled(mesh, host);
}

/**
 * Draw one segment `start` → `end`: the Line tool's commit. Returns the
 * end's vertex (where a chain continues) and the produced half-edges, or
 * `null` when both ends resolved to one vertex (nothing drawn).
 *
 * - `lineage`: stamped onto the produced edges and the faces the segment
 *   created.
 * - `surfaceHostId`: the curved host face the gesture is drawing on
 *   (ADR-026 Phase 4); ignored when that face is gone.
 * @internal
 */
export function drawLineSegment(
    mesh: HalfEdgeMesh,
    start: LineEnd,
    end: LineEnd,
    opts: { lineage?: EntityLineage; surfaceHostId?: string | null } = {},
): (ResolvedLineEnd & { segments: HalfEdge[] }) | null {
    // The segment is the operand (operand-first weld in an empty Context,
    // decision 2026-11-11).
    return toleranceContext.withOperand(start.position.distanceTo(end.position), () => drawLineSegmentIn(mesh, start, end, opts));
}

function drawLineSegmentIn(
    mesh: HalfEdgeMesh,
    start: LineEnd,
    end: LineEnd,
    opts: { lineage?: EntityLineage; surfaceHostId?: string | null },
): (ResolvedLineEnd & { segments: HalfEdge[] }) | null {
    const v1 = resolveLineEnd(mesh, start);
    // Both ends may name one edge (a chord across a circle, rim to rim; a
    // line laid along an edge): the first end has split it, and the second
    // is on one of its two pieces (`SplitPiece.ts`).
    const v2 = resolveLineEnd(mesh, end, v1.wasSplit ? new Set([v1.vertex]) : new Set());
    if (v1.vertex.id === v2.vertex.id) return null;

    // Face ids before the kernel call, so the lineage stamp can tell the
    // faces this segment created from those it found; ADR-026 Q8 needs
    // the same set to find a window pane this segment closed.
    const preFaceIds = opts.lineage || opts.surfaceHostId ? markPresence(mesh, 'faces') : null;
    try {
        // ADR-006 H3 / ADR-080 Phase 1: crossings split, segments chained,
        // and a planar draw routed through the arrangement sync when it is on.
        // With no curved host the line is straight, as a rectangle's side
        // is: it does not divide a curved wall it only touches at its ends.
        // On a host it is drawn on the wall, and made its trim below.
        const host = opts.surfaceHostId ? mesh.faces.get(opts.surfaceHostId) : undefined;
        const segments = host
            ? withLinesOnSurface(() => sketchDrawSegment(mesh, v1.vertex, v2.vertex))
            : sketchDrawSegment(mesh, v1.vertex, v2.vertex);

        if (host && mesh.faces.get(host.id) === host) applySurfaceTrim(mesh, host, segments, preFaceIds);

        if (opts.lineage && preFaceIds) stampTracedTopology(mesh, segments, preFaceIds, opts.lineage);

        return { ...v2, segments };
    } finally {
        preFaceIds?.release();
    }
}
