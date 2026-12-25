/**
 * FanGeometry — the vertex sort's geometry: the direction an edge leaves a vertex along, whether a fan is flat, a fan's cone axis and normals, a face's front at a corner, and the tangent frame a fan is sorted in.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import { isArc, isIntrinsicCircleTrim, type IntrinsicCircleTrim } from './EdgeCurve';
import { pointOnArc, arcTangentAt } from '../math/ArcMath';
import { getPlanarityRel } from './useExactTopology';
import { scaleFor, planarityBand } from '../math/ScaleRelativeTolerance';
import { sampleHalfEdgeAtParameters, sampleHalfEdgeUniform, selfLoopArcForward } from './EdgeTessellation';
import { curveTangentLeaving, bentTowardCenter, chartStepLeaving, isFreeformCurve } from './CurvedEdgeGeometry';
import { lineFanNormal } from './DegeneracyErrors';
import { ANGULAR_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import * as libm from '../math/fdlibm';

/**
 * Unit direction in which `edge` leaves vertex `v` — the edge's
 * outgoing **tangent** at `v`, NOT the chord to its far endpoint.
 *
 * Rotation-system correctness. The cyclic order of darts
 * around a vertex must be defined by their outgoing tangents
 * (Edmonds' rotation system / combinatorial embedding), not by the
 * straight-line chord to the opposite endpoint. For a straight edge
 * the tangent *is* the chord, so planar / polygon fans are ordered
 * identically to before — the behavior change is confined to fans
 * containing curved darts. For an arc, the tangent leaves `v` at the
 * curve's local bearing, which differs from the chord; mesh is what
 * lets the angular sort distinguish the two darts of a line+arc
 * **digon** (a "lens"), whose chords are identical. Without it the
 * lens darts tie, and their rotational placement is decided by
 * entity-id / insertion order — the non-deterministic, sometimes
 * non-closing rotation that was measured at ~31% under `uuidv4()`.
 *
 * `edge` must be OUTGOING from `v` (`edge.twin.vertex === v`), the
 * invariant every caller in `sortEdgesAtVertex` already maintains.
 *
 * @internal Read by the region queries of `FaceRegion.ts`.
 */
export function outgoingEdgeDirection(mesh: HalfEdgeMesh, v: Vertex, edge: HalfEdge): Vector3 {
    // A whole circle from `v` back to it: both ends are `v`, so which
    // way the half leaves is its sense round the circle, not the end
    // nearer `v` (the two halves of a disc's rim leave opposite ways).
    const c = edge.curve;
    if (isArc(c) && edge.vertex === v && edge.twin?.vertex === v) {
        const tan = selfLoopArcForward(edge) ? arcTangentAt(c, 0) : arcTangentAt(c, 1).negate();
        if (tan.lengthSq() > UNIT_ZERO) return bentTowardCenter(tan, c, v.position);
    }
    // An intrinsic circle on a wall (a developed arc, a geodesic circle,
    // whole or a piece): the secant over a short fixed LENGTH along the
    // half, so two circles leaving `v` along one tangent (a touch) are
    // told apart by how they bend, the tighter one turning more (as
    // `bentTowardCenter` does for an arc), and a whole ring's two halves
    // by its sense.
    if (c.type === 'surface-trim' && isIntrinsicCircleTrim(c) && edge.twin?.vertex === v) {
        const tan = intrinsicCircleLeaving(edge, v.position);
        if (tan) return tan;
    }
    return curveDirectionLeaving(mesh, v.position, edge.vertex.position, edge.curve);
}

/**
 * The secant leaving `from` along the intrinsic-circle half `he` over the
 * length {@link ANGULAR_RESOLUTION} × 100 of the position's magnitude
 * (≥ 1): its turn off the tangent is `κ·s/2`, so darts leaving along one
 * tangent order by curvature. `null` when the half cannot be sampled.
 */
function intrinsicCircleLeaving(he: HalfEdge, from: Vector3): Vector3 | null {
    const c = he.curve as IntrinsicCircleTrim;
    const len = Math.abs(c.uvCurve.radius * c.uvCurve.sweepAngle);
    if (!(len > 0)) return null;
    const s = 100 * ANGULAR_RESOLUTION * Math.max(1, Math.abs(from.x), Math.abs(from.y), Math.abs(from.z));
    const t = Math.min(0.25, s / len);
    let pts: Vector3[];
    try {
        pts = sampleHalfEdgeAtParameters(he, [0, t]);
    } catch {
        return null;
    }
    const d = pts[1].sub(from);
    return d.lengthSq() > UNIT_ZERO * s * s ? d : null;
}

/**
 * {@link outgoingEdgeDirection} for an edge that need not exist yet:
 * the direction in which an edge with `curve` leaves `from` on its
 * way to `to`. `splitFace` reads the chord it is about to create
 * through mesh, so a chord and the fan it joins are compared by the
 * same tangents.
 *
 * @internal
 */
export function curveDirectionLeaving(mesh: HalfEdgeMesh, from: Vector3, to: Vector3, curve: EdgeCurve): Vector3 {
    if (isArc(curve)) {
        const arc = curve;
        // Which curve endpoint sits at `from`? Sub-arcs produced by
        // `splitEdge` keep a valid [0,1] parameterization, so
        // endpoint-matching by proximity is robust.
        const atStart =
            pointOnArc(arc, 0).distanceToSquared(from)
            <= pointOnArc(arc, 1).distanceToSquared(from);
        // `arcTangentAt` points in the increasing-t direction. When
        // `from` is the t=1 endpoint the edge travels toward t=0, so
        // negate.
        const tan = atStart ? arcTangentAt(arc, 0) : arcTangentAt(arc, 1).negate();
        if (tan.lengthSq() > UNIT_ZERO) return bentTowardCenter(tan, arc, from);
        // Degenerate tangent (should not happen for a well-formed
        // arc) — fall through to the chord.
    } else if (isFreeformCurve(curve) || curve.type === 'ellipse') {
        // An ellipse (ADR-107) leaves along its exact end tangent.
        // A Bezier leaves along its end tangent and a trim along its
        // host's surface; the chord is where they arrive, not the way
        // they leave. A curve that cannot be evaluated (a trim whose
        // host is gone) keeps the chord.
        const tan = curveTangentLeaving(curve, from, mesh);
        if (tan) return tan;
    }
    // ADR-106 — a chart curve leaves toward its first node away from `from`.
    const step = chartStepLeaving(curve, from);
    if (step) return step;
    return new Vector3().subVectors(to, from);
}

/**
 * Does every outgoing edge of `v` leave within the
 * plane through `v` with unit `normal`? Tested on each edge's far
 * endpoint AND on its outgoing tangent (carried out to the chord's
 * length, so a curved edge that leaves the plane and comes back is
 * not mistaken for an in-plane one), against the kernel's own
 * scale-relative planarity band over the fan's extent.
 *
 * @internal
 */
export function isFanCoplanar(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[], normal: Vector3): boolean {
    const probes: Vector3[] = [v.position];
    for (const e of edges) {
        const chord = e.vertex.position.distanceTo(v.position);
        const tangent = outgoingEdgeDirection(mesh, v, e).normalize();
        probes.push(e.vertex.position, v.position.clone().addScaledVector(tangent, chord));
    }
    const band = planarityBand(scaleFor(probes), getPlanarityRel());
    for (const p of probes) {
        if (Math.abs(new Vector3().subVectors(p, v.position).dot(normal)) > band) return false;
    }
    return true;
}

/**
 * The outward axis of a POINTED fan, or `null`.
 *
 * A fan is pointed when some direction has every outgoing edge
 * strictly on its positive side: the edges then span a convex cone,
 * and projecting them onto the plane normal to an axis inside that
 * cone lists them in the cone's own cyclic order — the order the
 * corner's faces will sit in, whatever the frame. The candidate axis
 * is the mean of the unit edge directions, and it is TESTED, not
 * assumed: every edge must lie strictly on its positive side (a sign
 * test, no tolerance). The returned axis is its NEGATION, pointing
 * out of the cone, so the tangent-plane sort around it turns
 * counter-clockwise seen from outside a convex corner — the rotation
 * of an outward-wound closed solid there.
 *
 * A fan that fails the test (a saddle, edges spread over more than a
 * half-space, or — conservatively — a lopsided cone that is pointed
 * about some other axis but not about its mean) returns `null` and
 * keeps the historical edge-pair plane.
 *
 * @internal
 */
export function outwardConeAxis(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[]): Vector3 | null {
    const dirs = edges.map((e) => outgoingEdgeDirection(mesh, v, e).normalize());
    const mean = new Vector3();
    for (const d of dirs) mean.add(d);
    for (const d of dirs) {
        if (!(d.dot(mean) > 0)) return null;
    }
    return mean.normalize().negate();
}

/**
 * The fan at `v` in rotation order, when `v` is a FREE
 * wire corner: every outgoing edge is a wire (no face on either
 * side), there are at least three of them, and they do not lie in
 * one plane. Otherwise `null`.
 *
 * A free corner's cyclic SENSE is not determined by anything already
 * in the mesh: no face passes through it, and (unlike a coplanar wire
 * fan) no plane-wide convention can be right for all of
 * the faces a 3D corner will carry. Coplanar wire fans keep their
 * canonical sense and are deliberately NOT free.
 */

/**
 * The unit normal of the first non-collinear pair of outgoing edges
 * (the legacy sort's all-wire plane), or `null` when every pair is
 * collinear. Only its LINE is meaningful; its sign follows edge order.
 *
 * @internal
 */
export function fanEdgePairNormal(_mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[]): Vector3 | null {
    for (let i = 0; i < edges.length; i++) {
        const v1 = new Vector3().subVectors(edges[i].vertex.position, v.position).normalize();
        for (let j = i + 1; j < edges.length; j++) {
            const v2 = new Vector3().subVectors(edges[j].vertex.position, v.position).normalize();
            const cross = new Vector3().crossVectors(v1, v2);
            if (cross.lengthSq() > 0.01) return cross.normalize();
        }
    }
    return null;
}

/**
 * A planar face's front normal (unit), read from its vector area over
 * the half-edges that carry its LABEL — not its loop pointers, which
 * `linkEdgePairAtVertex`'s pre-splice may have rewired mid-sort. `null`
 * when the face is degenerate or not planar (every vertex within the
 * kernel's planarity band of the plane through `about`, a point on it).
 *
 * @internal
 */
export function labeledFaceFrontNormal(mesh: HalfEdgeMesh, face: Face, about: Vector3): { normal: Vector3; band: number } | null {
    const area = new Vector3();
    const pts: Vector3[] = [];
    const add = (from: Vector3, to: Vector3) => {
        const o = new Vector3().subVectors(from, about);
        const d = new Vector3().subVectors(to, about);
        area.add(new Vector3().crossVectors(o, d));
    };
    for (const h of mesh.halfEdges.values()) {
        if (h.face !== face || !h.twin) continue;
        if (h.curve.type === 'line') {
            add(h.twin.vertex.position, h.vertex.position);
            pts.push(h.vertex.position);
            continue;
        }
        // A curved edge along its curve: its chord can sweep the other
        // way round (an arc of more than a half-turn), and summed with
        // chords the face's front can come out reversed (tool fuzzer
        // pin `circle-after-vertex-erase-null-label`: a wire inside a
        // disc sheet was put in the gap outside it).
        const s = sampleHalfEdgeUniform(h, 9, mesh);
        for (let i = 1; i < s.length; i++) add(s[i - 1], s[i]);
        pts.push(...s);
    }
    const len = area.length();
    if (!(len > 0) || !Number.isFinite(len)) return null;
    area.divideScalar(len);
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    for (const p of pts) {
        if (Math.abs(new Vector3().subVectors(p, about).dot(area)) > band) return null;
    }
    return { normal: area, band };
}

/**
 * Whether wire `w` leaving `v` lies in the plane of a face whose front
 * normal and planarity band `labeledFaceFrontNormal` gave: its far end
 * within the band of the plane, and its tangent at `v` within the band
 * over its length. A fixed angle is too tight for a face whose corners
 * came back from the compositor rounded to float32.
 *
 * @internal
 */
export function wireLiesInFacePlane(_mesh: HalfEdgeMesh, v: Vertex, w: HalfEdge, t: Vector3, sec: { normal: Vector3; band: number }): boolean {
    const chord = new Vector3().subVectors(w.vertex.position, v.position);
    return Math.abs(chord.dot(sec.normal)) <= sec.band
        && Math.abs(t.dot(sec.normal)) * chord.length() <= sec.band;
}

/**
 * The angle, counter-clockwise about `n` in [0, 2π), from direction `from` to `to`.
 *
 * @internal
 */
export function ccwAngleAbout(from: Vector3, to: Vector3, n: Vector3): number {
    const u = from.clone().addScaledVector(n, -from.dot(n)).normalize();
    const w = new Vector3().crossVectors(n, u);
    const a = libm.atan2(to.dot(w), to.dot(u));
    return a < 0 ? a + 2 * Math.PI : a;
}

/**
 * Orient a fan's tangent-plane normal by the incident
 * faces' WHOLE boundary loops, flipping `normal` in place when it
 * points against them.
 *
 * The fan sorts derive their reference normal from per-corner
 * crosses `(v → e.vertex) × (e.vertex → e.next.vertex)`. That cross
 * is the face's normal only at a CONVEX corner; at a reflex corner
 * it is the negative, and along a slit it is zero. Where a lens
 * bites into a rectangle, the crossing vertex is convex for the lens
 * and reflex for the remainder, the two contributions cancel
 * exactly, and the sort falls through to "any two non-collinear
 * outgoing edges" (or to Z-up), whose sign follows the fan array's
 * order — itself set by uuid-keyed history — or the world axes. A
 * reversed normal sorts the fan clockwise, and the CCW-assuming
 * relink then fuses faces pairwise or threads a wire into the wrong
 * sector.
 *
 * A face's vector area is its orientation by definition, convex or
 * not: `½ Σ (o − c) × (d − c)` over its boundary's directed edges
 * `o → d`, for any fixed `c` (here `v`). That sum does not depend on
 * the ORDER of the edges, only on which half-edges belong to the
 * loop, so it can be read even while the `linkEdgePairAtVertex`
 * pre-splice has broken the loop's `.next` chain (ADR-053 Risk #1).
 * The pre-splice rewires exactly one `.next` and one `.prev`, so
 * walking forward from `face.outerLoop` until the chain leaves the
 * face, then backward from it the same way, collects the whole loop.
 * Slits cancel pairwise. Curved edges are sampled so a lens or a
 * monogon still has area.
 *
 * Each distinct incident PLANAR face contributes its unit normal;
 * curved faces abstain (see below). Only the SIGN is taken: the
 * plane stays the one the corner crosses chose, so a fan whose
 * normal already agreed is untouched. Cost: one walk of each
 * incident face's outer loop per legacy / basis sort, O(Σ loop
 * length). The sector-cycle path itself stays O(fan); mesh runs only
 * where it falls back or buckets wires.
 *
 * @internal
 */
export function orientFanNormalByIncidentLoops(
    mesh: HalfEdgeMesh,
    v: Vertex,
    edges: readonly HalfEdge[],
    normal: Vector3,
): void {
    const faces = new Set<Face>();
    for (const e of edges) {
        if (e.face) faces.add(e.face);
        if (e.twin?.face) faces.add(e.twin.face);
    }
    if (faces.size === 0) return;
    const sum = new Vector3();
    for (const face of faces) {
        const area = incidentPlanarFaceNormal(mesh, v, face);
        if (area) sum.add(area);
    }
    if (sum.dot(normal) < 0) normal.negate();
}

/**
 * The unit front normal of a PLANAR face incident to `v`: its outer
 * loop's vector area, read so that the `linkEdgePairAtVertex`
 * pre-splice cannot hide part of the loop (see
 * {@link orientFanNormalByIncidentLoops}), or null when the face has
 * no area or is not planar within the scale-relative band of the
 * plane through `v`.
 *
 * @internal
 */
export function incidentPlanarFaceNormal(mesh: HalfEdgeMesh, v: Vertex, face: Face): Vector3 | null {
    const c = v.position;
    const cross = (o: Vector3, d: Vector3, acc: Vector3) => {
        const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
        const dx = d.x - c.x, dy = d.y - c.y, dz = d.z - c.z;
        acc.x += oy * dz - oz * dy;
        acc.y += oz * dx - ox * dz;
        acc.z += ox * dy - oy * dx;
    };
    const loop = incidentFaceLoop(mesh, face);
    if (!loop) return null;
    const { members } = loop;
    const area = new Vector3();
    const pts: Vector3[] = [];
    for (const m of members) {
        if (!m.twin) continue;
        if (m.curve.type !== 'line') {
            const s = sampleHalfEdgeUniform(m, 5, mesh);
            for (let i = 1; i < s.length; i++) cross(s[i - 1], s[i], area);
            pts.push(...s);
        } else {
            cross(m.twin.vertex.position, m.vertex.position, area);
            pts.push(m.vertex.position);
        }
    }
    const len = area.length();
    if (!(len > 0) || !Number.isFinite(len)) return null;
    area.divideScalar(len);
    // Only a PLANAR face has an orientation to vote with. A curved
    // band's vector area is not its normal anywhere — a closed band
    // sums to ~0, and normalizing that noise would cast a random
    // vote. Every sample must lie within the scale-relative band of
    // the plane through `v` (which is on the face).
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    for (const p of pts) {
        const d = (p.x - c.x) * area.x + (p.y - c.y) * area.y + (p.z - c.z) * area.z;
        if (Math.abs(d) > band) return null;
    }
    return area;
}

/**
 * The half-edges of `face`'s outer loop, read so the
 * `linkEdgePairAtVertex` pre-splice cannot hide any of them (it
 * rewires one `.next` and one `.prev`): forward from `outerLoop`
 * until the chain leaves the face, then backward the same way.
 * `intact` when the forward walk closed on its own.
 *
 * @internal
 */
function incidentFaceLoop(mesh: HalfEdgeMesh, face: Face): { members: Set<HalfEdge>; intact: boolean } | null {
    const start = face.outerLoop;
    if (!start || start.face !== face) return null;
    const maxSteps = mesh.halfEdges.size + 1;
    const members = new Set<HalfEdge>();
    let h: HalfEdge | null = start;
    while (h && h.face === face && !members.has(h) && members.size < maxSteps) {
        members.add(h);
        h = h.next;
    }
    const intact = h === start;
    if (!intact) {
        h = start.prev;
        while (h && h.face === face && !members.has(h) && members.size < maxSteps) {
            members.add(h);
            h = h.prev;
        }
    }
    return { members, intact };
}

/**
 * The vector area of `face`'s outer loop CORNERS (the corner-Newell
 * reference `RuledSurface.normalAt` orients by), read off the loop's
 * members so the pre-splice cannot corrupt it, and whether the loop is
 * intact. For `CurvedFanSort`.
 *
 * @internal
 */
export function incidentFaceCornerArea(mesh: HalfEdgeMesh, face: Face): { area: Vector3; intact: boolean } | null {
    const loop = incidentFaceLoop(mesh, face);
    if (!loop) return null;
    const area = new Vector3();
    for (const m of loop.members) {
        if (!m.twin) continue;
        area.add(new Vector3().crossVectors(m.twin.vertex.position, m.vertex.position));
    }
    return { area, intact: loop.intact };
}

/**
 * The normal of a flat face at `v` among `edges`' faces, or `null`: the
 * plane to sort a fan in where every chord there lies on one line (an arc
 * leaving along a straight side has its chord on that side, not its
 * tangent).
 * @internal
 */
export function flatFaceNormalOfFan(mesh: HalfEdgeMesh, v: Vertex, edges: readonly HalfEdge[]): Vector3 | null {
    for (const e of edges) {
        const f = e.face ?? e.twin?.face ?? null;
        const n = f && f.surface.kind === 'planar' ? incidentPlanarFaceNormal(mesh, v, f) : null;
        if (n) return n;
    }
    return null;
}

/**
 * Helper for `sectorCycleSortAndRelink` (ADR-053 step 2). Compute a
 * (tangentU, tangentV) basis on the tangent plane at v, using the
 * same normal-resolution discipline as the legacy path so wire
 * placement is geometrically consistent across the two
 * implementations.
 *
 * @internal
 */
export function computeTangentBasis(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[]): { tangentU: Vector3; tangentV: Vector3 } {
    const normal = new Vector3();
    let refSet = false;
    for (const edge of edges) {
        if (edge.face && edge.next) {
            const v1 = new Vector3().subVectors(edge.vertex.position, v.position).normalize();
            const v2 = new Vector3().subVectors(edge.next.vertex.position, edge.vertex.position).normalize();
            const cross = new Vector3().crossVectors(v1, v2);
            if (cross.lengthSq() > 0.001) {
                normal.add(cross);
                refSet = true;
            }
        }
    }
    if (!refSet || normal.lengthSq() < 0.001) {
        for (let i = 0; i < edges.length; i++) {
            const v1 = new Vector3().subVectors(edges[i].vertex.position, v.position).normalize();
            for (let j = i + 1; j < edges.length; j++) {
                const v2 = new Vector3().subVectors(edges[j].vertex.position, v.position).normalize();
                const cross = new Vector3().crossVectors(v1, v2);
                if (cross.lengthSq() > 0.01) {
                    normal.add(cross);
                    refSet = true;
                    break;
                }
            }
            if (refSet) break;
        }
    }
    // Chords on one line: the plane of a flat face there, where one is (an
    // arc leaving along a line has its chord on the line, not its
    // tangent); else a plane through the line, not +Z.
    if (!refSet) normal.copy(flatFaceNormalOfFan(mesh, v, edges) ?? lineFanNormal(edges.map((e) => outgoingEdgeDirection(mesh, v, e))));
    else normal.normalize();
    orientFanNormalByIncidentLoops(mesh, v, edges, normal);
    const up = new Vector3(0, 0, 1);
    if (Math.abs(normal.dot(up)) > 0.99) up.set(0, 1, 0);
    const tangentU = new Vector3().crossVectors(up, normal).normalize();
    const tangentV = new Vector3().crossVectors(normal, tangentU).normalize();
    return { tangentU, tangentV };
}
