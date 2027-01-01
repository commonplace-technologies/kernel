/**
 * The kernel half of two drawing commits, shared by the tool that draws
 * and by anything that has to draw exactly as that tool would: making
 * geometry from a guide turns it into edges through the ops the Line, Arc
 * and Circle tools use.
 *
 * Both functions take points in the mesh's own frame (the active Context's)
 * and mutate the mesh, so they are called inside the caller's
 * `SnapshotCommand` closure.
 */
import { Vector3 } from '../math/linear';

import { activeWeldTolerance } from '../half-edge/Cutter';
import { normalizeArcBasis } from '../half-edge/EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { ImprintMonogonRejection } from '../half-edge/ImprintMonogon';
import { arcFromThreePoints } from '../math/ArcMath';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { CHECK_LOCAL_READS, halfEdgesNearBox, verticesNearBox } from '../half-edge/LocalReach';
import { sketchDrawCurve } from '../arrangement/ArrangementFaceSync';
import { toleranceForCrossingOffArc } from '../half-edge/MeshCurvedEdges';
import * as libm from '../math/fdlibm';

/**
 * Resolve a drawing tool's point (active-Context local frame) to a mesh
 * vertex, so what a tool draws WELDS to what is already there: an
 * existing vertex within the kernel's weld tolerance, else a split of an
 * existing edge the point lies on, else a fresh vertex. Tool points
 * arrive already snapped by the host's snapping, so the tolerance is
 * the kernel's weld tolerance, not a pick aperture. Call inside the
 * tool's `SnapshotCommand` closure — it mutates the mesh.
 * @internal
 */
export function resolveDrawVertex(mesh: HalfEdgeMesh, p: Vector3): Vertex {
    const tol = activeWeldTolerance();
    const existing = mesh.findVertexAt(p, tol);
    if (existing) return existing;
    const edge = mesh.findEdgeAtPoint(p, tol);
    // A curved edge is split on its curve, not where the cursor was: an
    // arc split at a point within the weld tolerance of it but off it left
    // the sub-arcs' ends off their vertex (a polygon drawn
    // just inside a disc's rim). A straight edge keeps the point given,
    // unless it bounds a curved face: a wall's end ruling split off its
    // line left the vertex off the wall's surface (fuzz hunt bucket
    // 9b341efffb: a corner 1e-6 beside a jittered cylinder's edge).
    if (edge) {
        const curvedSide = [edge.face, edge.twin?.face].some((f) => !!f && f.surface.kind !== 'planar');
        const on = edge.curve.type === 'line' && !curvedSide ? null : mesh.nearestPointOnEdge(edge, p);
        return mesh.splitEdge(edge, on ?? p.clone());
    }
    return mesh.addVertex(p.clone());
}

/**
 * Commit a circle (active-Context local frame): the Circle tool's commit,
 * and Make Geometry's for a circle guide.
 *
 * - **With a planar `host` face** the circle imprints on it
 *   ({@link imprintCircle}).
 * - **Without one** it is a loose parametric monogon (1 vertex + 1
 *   self-loop arc edge + disk face, `makeCircleEdge`), unless it meets
 *   geometry in its plane ({@link circleMeetsPlaneGeometry}: through a
 *   vertex, or across an edge of a face lying there). Then
 *   it is drawn as the three arcs {@link imprintCircle} falls back to, so
 *   the touch is one vertex: the imprint on commit cut a monogon touching
 *   or crossing a sheet along a copy of the sheet's outline, leaving the
 *   piece they share twice, one on the other.
 *
 * `seam`, a unit vector in the plane from the center, places the circle's
 * one vertex (the first of the three arcs'); a vertex there on a vertex or
 * an edge already in the mesh draws the circle as the three arcs, welded to
 * it. Without it the seam is a fixed axis square to `normal`.
 *
 * Returns the produced half-edges (for lineage stamping).
 * @internal
 */
export function commitCircle(
    mesh: HalfEdgeMesh,
    host: Face | null,
    center: Vector3,
    radius: number,
    normal: Vector3,
    seam?: Vector3,
): HalfEdge[] {
    // A start on a vertex or an edge already there is drawn as arcs, so it
    // welds to it.
    if (seam && startMeetsGeometry(mesh, center.clone().addScaledVector(seam, radius))) {
        return circleArcs(mesh, center, radius, normal, seam);
    }
    if (host) return imprintCircle(mesh, host, center, radius, normal, seam);
    if (circleMeetsPlaneGeometry(mesh, center, radius, normal)) return circleArcs(mesh, center, radius, normal, seam);
    return [mesh.makeCircleEdge(center, radius, normal, seam).edge];
}

/** A vertex or an edge within the weld of `p`. */
function startMeetsGeometry(mesh: HalfEdgeMesh, p: Vector3): boolean {
    const tol = activeWeldTolerance();
    return !!mesh.findVertexAt(p, tol) || !!mesh.findEdgeAtPoint(p, tol);
}

/**
 * The circle's seam axis: `seam` (a unit vector in the plane, toward its
 * one vertex) when given, else a fixed one square to `normal`.
 */
function seamAxis(normal: Vector3, seam?: Vector3): Vector3 {
    if (seam) return seam.clone();
    const seed = Math.abs(normal.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    return new Vector3().crossVectors(seed, normal).normalize();
}

/**
 * Whether the circle (`center`, `radius`, in the plane through `center`
 * square to `normal`) meets geometry in its plane: runs through a vertex
 * there, or crosses an edge of a face lying there. Within the kernel's weld
 * tolerance. (A circle only tangent to an edge is left to the imprint,
 * which takes it.)
 * @internal
 */
export function circleMeetsPlaneGeometry(mesh: HalfEdgeMesh, center: Vector3, radius: number, normal: Vector3): boolean {
    const tol = activeWeldTolerance() * Math.max(1, radius);
    // What can meet the circle lies in its box: read that part of the mesh
    // through the index (a whole-mesh walk cost 0.6 s on a 288k-face model).
    const reach = radius + 2 * tol;
    const min = center.clone().subScalar(reach), max = center.clone().addScalar(reach);
    const near = halfEdgesNearBox(mesh, min, max);
    const nearVertices = near && verticesNearBox(mesh, min, max);
    if (!near || !nearVertices) return circleMeetsAmong(mesh, mesh.faces.values(), mesh.vertices.values(), center, radius, normal, tol);
    const faces = new Set<Face>();
    for (const h of near) if (h.face) faces.add(h.face);
    const found = circleMeetsAmong(mesh, faces, nearVertices, center, radius, normal, tol);
    if (CHECK_LOCAL_READS && circleMeetsAmong(mesh, mesh.faces.values(), mesh.vertices.values(), center, radius, normal, tol) !== found) {
        throw new Error(`circleMeetsPlaneGeometry: the local read answered ${found}, the whole mesh ${!found}`);
    }
    return found;
}

function circleMeetsAmong(
    mesh: HalfEdgeMesh, faces: Iterable<Face>, vertices: Iterable<Vertex>,
    center: Vector3, radius: number, normal: Vector3, tol: number,
): boolean {
    const n = normal.clone().normalize();
    const inPlane = (p: Vector3) => Math.abs(p.clone().sub(center).dot(n)) <= tol;
    const flat = (p: Vector3) => p.clone().sub(center).addScaledVector(n, -p.clone().sub(center).dot(n));
    // Signed distance off the circle: < 0 inside, > 0 outside.
    const side = (p: Vector3) => flat(p).length() - radius;
    const along = (h: HalfEdge): Vector3[] =>
        h.curve.type === 'line' ? [h.twin!.vertex.position, h.vertex.position] : sampleHalfEdgeUniform(h, 33, mesh);
    // The edges of the faces lying in the plane: the ones a monogon crossing
    // them is cut along twice. (A wall's foot is not one: drawn as arcs
    // across it, the circle is threaded into the wall.)
    const edges = new Set<HalfEdge>();
    for (const face of faces) {
        const loop = mesh.getFaceHalfEdges(face, 'all');
        if (!loop.length || !loop.every((h) => h.twin && along(h).every(inPlane))) continue;
        for (const h of loop) edges.add(h.id < h.twin!.id ? h : h.twin!);
    }
    for (const v of vertices) {
        if (v.halfEdge && inPlane(v.position) && Math.abs(side(v.position)) <= tol) return true;
    }
    for (const h of edges) {
        const pts = along(h);
        for (let i = 0; i + 1 < pts.length; i++) {
            const sa = side(pts[i]), sb = side(pts[i + 1]);
            // One end inside, the other outside.
            if ((sa < -tol && sb > tol) || (sa > tol && sb < -tol)) return true;
            // Both outside, the piece dipping inside between them.
            if (sa > tol && sb > tol) {
                const fa = flat(pts[i]), ab = flat(pts[i + 1]).sub(fa);
                const l2 = ab.lengthSq();
                const t = l2 > 0 ? Math.min(1, Math.max(0, -fa.dot(ab) / l2)) : 0;
                if (fa.addScaledVector(ab, t).length() < radius - tol) return true;
            }
        }
    }
    return false;
}

/**
 * Imprint a circle (active-Context local frame) onto `host`.
 *
 * **The common case — wholly inside the face, touching nothing:** one
 * self-loop arc via `imprintMonogon` (ADR-026 4c-0). The host gains a
 * one-edge hole and the disc is its own face, so an Offset of the disc
 * sweeps ONE curved side wall.
 *
 * **Otherwise** (`imprintMonogon` refuses: the circle crosses or touches
 * an existing edge, or runs off the face): three 120° arcs chained through
 * `sketchDrawCurve` (ADR-108 K6: the arrangement when it takes the plane,
 * else `makeArcEdgeWithCrossings`), the arc tool entry point, so crossed edges
 * split and the drawn loop splits the face it cuts across. The arc
 * vertices weld to existing vertices / edges via {@link resolveDrawVertex}.
 *
 * Returns the produced half-edges (for lineage stamping). Must run inside
 * a `SnapshotCommand`; a refused monogon leaves the mesh untouched, so the
 * fallback starts from the same state.
 */
function imprintCircle(
    mesh: HalfEdgeMesh,
    host: Face,
    center: Vector3,
    radius: number,
    normal: Vector3,
    seam?: Vector3,
): HalfEdge[] {
    // The seam axis u ⟂ normal (as `circleArcs` places its first arc).
    const u = seamAxis(normal, seam);

    const rim = normalizeArcBasis({
        type: 'arc',
        center: center.clone(),
        normal: normal.clone(),
        radius,
        refAxis: u.clone(),
        startAngle: 0,
        sweepAngle: 2 * Math.PI,
    });
    try {
        const { discEdge } = mesh.imprintMonogon(
            host, rim.center.clone().addScaledVector(rim.refAxis, radius), rim, { kind: 'planar' },
        );
        return [discEdge];
    } catch (e) {
        if (!(e instanceof ImprintMonogonRejection)) throw e;
    }

    return circleArcs(mesh, center, radius, normal, seam);
}

/**
 * A circle as three 120° arcs chained through `sketchDrawCurve` (ADR-108
 * K6: the arrangement when it takes the plane, else
 * `makeArcEdgeWithCrossings`), welded to what is there by
 * {@link resolveDrawVertex}.
 */
function circleArcs(mesh: HalfEdgeMesh, center: Vector3, radius: number, normal: Vector3, seam?: Vector3): HalfEdge[] {
    // In-plane frame (u, w): u ⟂ normal (toward the start), w = normal × u.
    const u = seamAxis(normal, seam);
    const w = new Vector3().crossVectors(normal, u).normalize();
    const at = (t: number) => center.clone()
        .addScaledVector(u, radius * libm.cos(t))
        .addScaledVector(w, radius * libm.sin(t));
    const ARCS = 3;
    const step = (2 * Math.PI) / ARCS;
    const verts = Array.from({ length: ARCS }, (_, i) => resolveDrawVertex(mesh, at(i * step)));
    const produced: HalfEdge[] = [];
    for (let i = 0; i < ARCS; i++) {
        const arc = arcFromThreePoints(at(i * step), at((i + 0.5) * step), at((i + 1) * step));
        // A point resolved onto an edge the circle passes near (within the
        // weld, not on it) leaves the arc's end that far off its vertex:
        // the vertex takes the gap as its tolerance (nightly revolve-push
        // soak, 2026-12-13: a circle in the plane of a box face turned by
        // 1e-7 rad).
        toleranceForCrossingOffArc(arc, verts[i], 0);
        toleranceForCrossingOffArc(arc, verts[(i + 1) % ARCS], 1);
        // ADR-108 K6: through the arrangement when it takes the plane
        // (`makeArcEdgeWithCrossings` otherwise, unchanged).
        produced.push(...sketchDrawCurve(mesh, verts[i], verts[(i + 1) % ARCS], arc, true));
    }
    return produced;
}
