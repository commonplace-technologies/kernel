/**
 * MeshEdgeSplit — splitting edges where a segment or cutter crosses them, and finding the vertex or edge at a point.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { editLane } from './EditLane';
import { CHECK_LOCAL_READS, halfEdgesAt, halfEdgesNearBox, inMeshOrder } from './LocalReach';
import { Vector3, isVector3 } from '../math/linear';
import type { EdgeCurve, ArcCurve } from './EdgeCurve';
import { LINE_CURVE, isArc, isGeodesicCircleTrim, isIntrinsicCircleTrim } from './EdgeCurve';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { hasRails } from './FaceSurface';
import { pointOnArc, pointToArcAngle, angleToParameter, arcsShareCircle } from '../math/ArcMath';
import type { Cutter, CurveCutter, CutterIntersection } from './Cutter';
import { activeWeldTolerance } from './Cutter';
import { isBezierKind, isFreeformCurve, isSplittableFreeformCurve, nearestOnHalfEdgeCurve, pointOnFreeformEdgeInterior } from './CurvedEdgeGeometry';
import { crossingWithinEnds, intersectCurves, type CurveRef } from '../math/CurveIntersection';
import { isFirstHalfOfPair } from './CanonicalHalfEdge';
import { EDGE_INTERIOR_PARAM_MARGIN, ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { splitEdge } from './MeshSplitEdge';
import { magnitudeFor, relativeCoincidenceTolerance, scaleFor } from '../math/ScaleRelativeTolerance';

/**
 * Finds and splits any edges that intersect with the segment [start, end].
 *
 * Thin wrapper around {@link splitEdgesByCutter} with a {@link LineCutter}.
 * Preserves the legacy `Vertex[]` return type for callers that don't need
 * the parameter / pre-existing flags.
 *
 * @returns Sorted list of intersection vertices (existing or newly-created),
 *          ordered by distance along the segment from `start` to `end`.
 *
 * @internal
 */
export function splitEdgesBySegment(mesh: HalfEdgeMesh, start: Vector3, end: Vector3): Vertex[] {
    return splitEdgesByCutter(mesh, { type: 'line', start, end }).map(
        (i) => i.vertex,
    );
}

/**
 * Find an existing vertex within `tol` of the given world-space point.
 *
 * Uses the spatial index for O(log N) lookup. Returns the closest match
 * within tolerance, or null if none.
 *
 * @internal
 */
export function findVertexAt(mesh: HalfEdgeMesh, position: Vector3, tol: number = activeWeldTolerance()): Vertex | null {
    const candidates = mesh.spatialIndex.query(position, tol);
    let best: Vertex | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
        if (c.type !== 'vertex') continue;
        const v = mesh.vertices.get(c.id);
        if (!v) continue;
        const d = v.position.distanceToSquared(position);
        if (d < bestDist) {
            best = v;
            bestDist = d;
        }
    }
    return bestDist <= tol * tol ? best : null;
}

/**
 * Unified intersection-and-split operation for any cutter shape.
 *
 * Walks every edge in the mesh and computes its intersection with the
 * cutter using the appropriate analytic routine (4-quadrant dispatch
 * over {line, arc} cutter types and {line, arc} edge types). For each
 * raw hit:
 *
 *  1. If the hit point coincides with an existing vertex within `tol`,
 *     that vertex is reused (recorded with `preExisting: true`) and no
 *     split is performed. This correctly handles cases where the cutter
 *     passes through an existing vertex (e.g. a corner of a triangle)
 *     instead of silently dropping the hit.
 *
 *  2. Otherwise the edge is split at the hit point via {@link splitEdge},
 *     materializing a new vertex (recorded with `preExisting: false`).
 *
 * Hits are processed in order of increasing parameter along the cutter,
 * so when two hits land on the same arc edge the second split operates
 * on whichever of the two sub-edges now contains the second hit. The
 * cutter API also handles tangency (line-circle and circle-circle) via
 * the upstream math layer's discriminant deduplication, so a tangent
 * line on a circle yields exactly one split, not two.
 *
 * Cutter endpoint snapping is intentionally NOT done here — for
 * interactive tools the snapping layer's `getOrCreateVertex` already
 * pre-resolves cutter endpoints onto existing geometry. For the kernel's
 * own robustness when a cutter endpoint coincides with an existing
 * vertex, the vertex-collision check above takes care of it: the cutter
 * endpoint will simply be returned as a `preExisting` intersection.
 *
 * @param cutter   The parametric curve to cut existing edges with.
 * @param options.tol  World-space tolerance for vertex snapping and
 *                     intersection numerics. Defaults to
 *                     {@link DEFAULT_CUTTER_TOLERANCE}.
 * @param options.excludeEdgeIds  Half-edge ids (and/or twin ids) that
 *                                should be skipped — typically the
 *                                cutter's own edge if it has already
 *                                been added to the mesh.
 * @returns Sorted list of {@link CutterIntersection} records, ordered
 *          by parameter along the cutter.
 *
 * @internal
 */
export function splitEdgesByCutter(
    mesh: HalfEdgeMesh,
    cutter: Cutter | CurveCutter,
    options: { tol?: number; excludeEdgeIds?: Set<string> } = {},
): CutterIntersection[] {
    const tol = options.tol ?? activeWeldTolerance();
    const excludeEdgeIds = options.excludeEdgeIds ?? new Set<string>();

    // 1. Collect all raw hits across the whole mesh, paired with their
    //    parameter along the cutter so we can sort and re-resolve later.
    type RawHit = { edge: HalfEdge; point: Vector3; tCutter: number };
    const hits: RawHit[] = [];

    // ADR-108 K1 — every pair goes through the one curve × curve
    // dispatcher: closed forms for line / arc pairs (the arithmetic
    // this method always used), the exact generic path for Béziers and
    // trims. A crossing is split at the true point on the edge's curve;
    // a stretch the cutter shares with an edge (collinear lines, arcs
    // on one circle) splits the edge at the stretch's two ends, so the
    // caller's chain reuses the shared sub-edge instead of laying a
    // second edge along it.
    const cutterRef: CurveRef = cutter.type === 'line'
        ? { curve: LINE_CURVE, start: cutter.start, end: cutter.end }
        : cutter.type === 'curve'
            ? { curve: cutter.curve, start: cutter.start, end: cutter.end }
            : { curve: cutter.arc, start: pointOnArc(cutter.arc, 0), end: pointOnArc(cutter.arc, 1) };
    const hostOf = (id: string) => mesh.faces.get(id) ?? null;

    // Only the edges near the cutter can meet it: read them through the
    // index (a walk of every edge cost seconds an arc on a large model).
    const collect = (edges: Iterable<HalfEdge>, hits: RawHit[]): void => {
        const seenPairs = new Set<HalfEdge>();
        for (const edge of edges) {
            // Skip twins so we only process each undirected edge once. The
            // half kept is the one split, so it must not be an id compare:
            // ids are random per run and the pick decides the split's
            // orientation (it made the split a per-run coin flip).
            if (!isFirstHalfOfPair(edge, seenPairs)) continue;
            if (excludeEdgeIds.has(edge.id)) continue;
            if (edge.twin && excludeEdgeIds.has(edge.twin.id)) continue;

            const a = edge.twin ? edge.twin.vertex.position : null;
            const b = edge.vertex.position;
            if (!a) continue;
            // Edges `splitEdge` cannot split yet: a circle drawn on a curved
            // wall (ADR-026 4c-X), and any freeform curve the lazy split
            // cannot take. Their crossings are found (`intersectCurves`
            // answers them), but are left unsplit here. A geodesic ARC (an
            // open edge, ADR-108 D7) is split as a sweep span; a ring
            // bounding a disc is left to the disc's own operations.
            if (isIntrinsicCircleTrim(edge.curve)
                && !(isGeodesicCircleTrim(edge.curve) && edge.twin?.vertex !== edge.vertex)) continue;
            if (isFreeformCurve(edge.curve) && !isSplittableFreeformCurve(edge.curve)) continue;

            const edgeRef: CurveRef = { curve: edge.curve, start: a, end: b };
            const result = intersectCurves(cutterRef, edgeRef, { tol, hostOf });
            // A trim whose host is gone has nothing to split against.
            if (result.kind !== 'ok') continue;
            // Two lines cross within `tol` of both as a length: the line ×
            // line slack is a share of each segment, which reaches farther
            // past a long edge's end than `tol` (and than the box below).
            for (const c of result.crossings) if (crossingWithinEnds(cutterRef, edgeRef, c, tol)) hits.push({ edge, point: c.point, tCutter: c.tA });
            for (const o of result.overlaps) {
                hits.push({ edge, point: o.points[0], tCutter: o.a[0] });
                hits.push({ edge, point: o.points[1], tCutter: o.a[1] });
            }
        }
    };
    const box = cutterBox(cutter, tol);
    const near = box ? halfEdgesNearBox(mesh, box.min, box.max) : null;
    collect(near ?? mesh.halfEdges.values(), hits);
    if (near && CHECK_LOCAL_READS) {
        const whole: RawHit[] = [];
        collect(mesh.halfEdges.values(), whole);
        if (whole.length !== hits.length || whole.some((w, k) => w.edge !== hits[k].edge || w.tCutter !== hits[k].tCutter)) {
            throw new Error(`splitEdgesByCutter: the local read found ${hits.length} crossings, the whole mesh ${whole.length}`);
        }
    }

    // 2. Sort hits by parameter along the cutter (near to far).
    hits.sort((p, q) => p.tCutter - q.tCutter);

    // 3. Process hits one at a time, deduping vertex collisions and
    //    re-resolving sub-edges that earlier splits invalidated.
    const out: CutterIntersection[] = [];
    const seenVertexIds = new Set<string>();

    for (const hit of hits) {
        // 3a. Vertex-collision check. If the hit lies within tol of an
        //     existing vertex, reuse it instead of splitting.
        // A vertex this cut made on another edge, within the weld distance
        // of a crossing of this edge that does not pass through it (a
        // line crossing an edge and a circle closer together than the weld
        // distance, fuzz hunt bucket fbad1269e7): this edge is split at its
        // own crossing too, or the chain would start its next piece on it.
        const made = mesh.findVertexAt(hit.point, tol);
        const existing = made && seenVertexIds.has(made.id) && !out.find((o) => o.vertex === made)!.preExisting
            && mesh.halfEdges.get(hit.edge.id) === hit.edge && passesBeside(hit.edge, made, hit.point)
            && pointIsOnEdgeInterior(mesh, hit.edge, hit.point) ? null : made;
        if (existing) {
            if (!seenVertexIds.has(existing.id)) {
                out.push({ vertex: existing, tCutter: hit.tCutter, preExisting: true });
                seenVertexIds.add(existing.id);
            }
            continue;
        }

        // 3b. Resolve which live edge actually contains the point now.
        //     A previous split on the same edge (e.g. two hits on one
        //     arc) may have replaced hit.edge with two sub-edges.
        let targetEdge: HalfEdge | null = hit.edge;
        if (
            !mesh.halfEdges.has(hit.edge.id) ||
            !pointIsOnEdgeInterior(mesh, hit.edge, hit.point)
        ) {
            targetEdge = findEdgeContaining(mesh, hit.point, hit.edge.curve);
        }
        if (!targetEdge) continue;

        // 3c. Split. A Bézier is split on the curve, not at a point beside
        //     it (a crossing within the weld distance of a line that passes
        //     it): the faces along the edge hold the curve, not the line.
        const on = isBezierKind(targetEdge.curve) ? nearestOnHalfEdgeCurve(targetEdge, hit.point, mesh) : null;
        const v = mesh.splitEdge(targetEdge, on?.point ?? hit.point);
        out.push({ vertex: v, tCutter: hit.tCutter, preExisting: false });
        seenVertexIds.add(v.id);
    }

    // Post-split descriptor repair: downgrade rail-bearing faces
    // whose rail edges were split. A ruled or developable-bezier
    // quad has exactly 4 boundary edges (2 rails + 2 straight
    // rulings). When splitEdge splits a rail, the face boundary
    // grows to 5+ edges; the rail-pair invariant breaks. Rather
    // than trying to patch up the descriptor, we conservatively
    // downgrade to planar — same Approach A as Phase E. The
    // sub-faces created by the subsequent face-split will be
    // classified independently.
    //
    // The count is the face's boundary: a slit lying in the face
    // is a detached wire, in no `.next` chain (ADR-109), so it
    // never counts against the rail pair (under ADR-058 Path Y a
    // threaded slit did, and a ruled quad carrying one lost its
    // rails here).
    const repair = (face: Face): void => {
        editLane().reconcileRuledChain(mesh, face);
        if (!hasRails(face.surface)) return;
        const faceEdges = mesh.getFaceHalfEdges(face);
        if (faceEdges.length !== 4) {
            face.surface = { kind: 'planar' };
        }
    };
    // Only a face a split reached, or one the mesh's kept set says the
    // repair would change: those faces (the ones round each new
    // vertex, and that set), in the
    // mesh's order, not every face (~10 ms an arc on a 288k-face
    // model). Under vitest the walk runs after, and must change nothing.
    const split = out.filter((o) => !o.preExisting).map((o) => o.vertex);
    const around = split.length === 0 ? [] : halfEdgesAt(mesh, split);
    const reach = new Set<Face>(mesh.facesToReconcile());
    for (const h of around ?? []) if (h.face) reach.add(h.face);
    const ordered = around ? inMeshOrder(reach) : null;
    for (const face of ordered ?? mesh.faces.values()) if (mesh.faces.get(face.id) === face) repair(face);
    if (ordered && CHECK_LOCAL_READS) {
        const before = new Map([...mesh.faces.values()].map((f) => [f, f.surface]));
        for (const face of mesh.faces.values()) repair(face);
        for (const [f, surface] of before) {
            if (f.surface !== surface) throw new Error(`splitEdgesByCutter: face ${f.id} needed a repair the split did not reach`);
        }
    }

    return out;
}

/** Whether the edge of `h`, crossed at `at`, passes `v` apart from it: farther than the coincidence distance. */
function passesBeside(h: HalfEdge, v: Vertex, at: Vector3): boolean {
    const ends = [h.twin!.vertex.position, h.vertex.position];
    return at.distanceTo(v.position) > relativeCoincidenceTolerance(scaleFor(ends), magnitudeFor(ends));
}

/**
 * Tests whether a point lies strictly between an edge's endpoints
 * (or, for curved edges, inside the parameter span of the curve).
 *
 * @internal
 */
export function pointIsOnEdgeInterior(mesh: HalfEdgeMesh, edge: HalfEdge, point: Vector3, tol: number = activeWeldTolerance()): boolean {
    if (!edge.twin) return false;
    // ADR-083 Phase 1 (B): `tol` is the LENGTH weld/coincidence band
    // (endpoint coincidence + projection residual) — scale-relative. The interior-exclusion band below is a
    // NORMALIZED parameter (t ∈ [0,1]), dimensionless, so it stays an
    // absolute fraction independent of the length weld.
    const paramEps = EDGE_INTERIOR_PARAM_MARGIN;
    const a = edge.twin.vertex.position;
    const b = edge.vertex.position;
    if (point.distanceToSquared(a) < tol * tol) return false;
    if (point.distanceToSquared(b) < tol * tol) return false;
    if (isArc(edge.curve)) {
        // Check that the point is on the arc and within its span.
        const angle = pointToArcAngle(edge.curve, point);
        const t = angleToParameter(angle, edge.curve.startAngle, edge.curve.sweepAngle);
        if (t <= paramEps || t >= 1 - paramEps) return false;
        const projected = pointOnArc(edge.curve, t);
        return projected.distanceToSquared(point) < tol * tol * 100;
    }
    if (edge.curve.type === 'ellipse') {
        // ADR-107 — the nearest point of the curve, within its span.
        const near = nearestPointOnEllipse(edge.curve, point);
        if (near.t <= paramEps || near.t >= 1 - paramEps) return false;
        return near.distance * near.distance < tol * tol * 100;
    }
    if (isFreeformCurve(edge.curve)) {
        // A Bezier or a trim: on its curve, not on its chord. One
        // that cannot be evaluated contains no point.
        return !!pointOnFreeformEdgeInterior(edge, point, tol * 10, mesh);
    }
    // Straight edge: check colinearity and parameter within (0,1).
    const ab = new Vector3().subVectors(b, a);
    const ap = new Vector3().subVectors(point, a);
    const lenSq = ab.lengthSq();
    // Zero sentinel relative to the ends' magnitude — guards the division.
    const zero = ZERO_LENGTH_REL * Math.max(
        Math.abs(a.x), Math.abs(a.y), Math.abs(a.z),
        Math.abs(b.x), Math.abs(b.y), Math.abs(b.z),
    );
    if (lenSq <= zero * zero) return false;
    const t = ap.dot(ab) / lenSq;
    if (t <= paramEps || t >= 1 - paramEps) return false;
    const proj = a.clone().addScaledVector(ab, t);
    return proj.distanceToSquared(point) < tol * tol * 100;
}

/**
 * Finds a live half-edge containing the given point in its interior.
 *
 * When `preferredCurve` is an {@link ArcCurve}, a first pass restricts
 * the search to half-edges lying on the **same underlying circle**
 * ({@link arcsShareCircle}); only if that finds nothing does the second
 * pass accept any containing edge.
 *
 * Why the preference is structural, not by reference. The
 * original implementation documented a "shares the preferred curve
 * reference" first pass but never tested the curve, so it was
 * byte-identical to the second pass and the parameter was inert. Adding
 * the missing `he.curve === preferredCurve` test would have been
 * **vacuous rather than correct**: {@link splitEdge} assigns the two
 * halves of a split arc freshly-constructed sub-arc objects (from
 * `splitArcAtParameter`), so after a split NO half-edge holds the
 * pre-split curve by object identity and a reference test can never
 * match. What survives a split is the circle the halves sit on — hence
 * {@link arcsShareCircle}. (Locked by
 * `Cutter.sameCircle.test.ts > "no half-edge holds the pre-split arc
 * object after splitEdge"`.)
 *
 * The observable defect this closes: the caller
 * ({@link splitEdgesByCutter} step 3b, re-resolving a hit whose edge an
 * earlier split invalidated) could land on any unrelated edge that merely
 * happens to pass through the point — including an edge the cut
 * explicitly excluded — splitting the wrong geometry and leaving the arc
 * uncut at that hit.
 *
 * A non-arc `preferredCurve` skips the first pass entirely rather than
 * sweeping the candidate set twice for nothing: there is no analogous
 * "same underlying line" relationship to exploit, since a split straight
 * edge's halves all share the singleton {@link LINE_CURVE}.
 *
 * @internal
 */
function findEdgeContaining(mesh: HalfEdgeMesh, point: Vector3, preferredCurve?: EdgeCurve): HalfEdge | null {
    // First pass: edges on the same underlying circle as the caller's
    // arc (post-split arc halves are structurally co-circular even
    // though they are distinct objects with distinct sweep intervals).
    // The half returned is the one `splitEdge` splits, so both passes
    // pick by insertion order, never by random ids.
    if (preferredCurve && isArc(preferredCurve)) {
        const seenArcPairs = new Set<HalfEdge>();
        for (const he of mesh.halfEdges.values()) {
            if (!isFirstHalfOfPair(he, seenArcPairs)) continue;
            if (!isArc(he.curve)) continue;
            if (!arcsShareCircle(he.curve, preferredCurve)) continue;
            if (!pointIsOnEdgeInterior(mesh, he, point)) continue;
            return he;
        }
    }
    // Second pass: any edge
    const seenPairs = new Set<HalfEdge>();
    for (const he of mesh.halfEdges.values()) {
        if (!isFirstHalfOfPair(he, seenPairs)) continue;
        if (pointIsOnEdgeInterior(mesh, he, point)) return he;
    }
    return null;
}

/**
 * A box holding every point of `cutter`, grown by `tol`, or `null` for a
 * curve whose hull is not read here (a trim, an ellipse). An arc takes
 * its whole circle's box; a Bézier kind its control points' (its hull).
 */
function cutterBox(cutter: Cutter | CurveCutter, tol: number): { min: Vector3; max: Vector3 } | null {
    const pts: Vector3[] = [];
    if (cutter.type === 'line') pts.push(cutter.start, cutter.end);
    else if (cutter.type === 'arc') {
        const r = cutter.arc.radius;
        pts.push(cutter.arc.center.clone().subScalar(r), cutter.arc.center.clone().addScalar(r));
    } else {
        const c = cutter.curve as { type: string; controls?: unknown };
        if (!/^(rational-)?bezier/.test(c.type) || !Array.isArray(c.controls)) return null;
        for (const p of c.controls) if (isVector3(p)) pts.push(p); else return null;
        pts.push(cutter.start, cutter.end);
    }
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of pts) { min.min(p); max.max(p); }
    return { min: min.subScalar(tol), max: max.addScalar(tol) };
}
