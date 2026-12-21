/**
 * ADR-118 — two operands' cylinders that are one surface within the weld
 * band, made one surface before the imprint.
 *
 * Two circles drawn by three points each, meant to be one circle, come back
 * with centers and radii that differ in their last digits; on a short arc
 * the difference is large (a 0.14 rad arc of radius 34.5 drawn from points
 * rounded to 1e-8 lands 1.9e-4 off its partner). Where such walls touch,
 * the face × face solver reads them as one surface over an area (they lie
 * within the weld band), and the imprint gives each the other's loops.
 * But the curves of B's loop stay on B's circle: the cut on A's wall ends
 * at B's vertices, which are off A's surface by more than the validator's
 * incidence band (`railSurfaceIncidenceRel` of the face's scale), and the
 * Boolean is refused `imprint:invalid` (DeepCAD 0046-00463817: 4.3e-7 off,
 * band 4.5e-8).
 *
 * {@link snapCoincidentCylinders} puts each such wall of B on A's
 * cylinder before anything is solved: every vertex of its loops moves
 * radially onto A's cylinder (in the plane square to the axis, so a cap
 * square to the axis stays flat), and every arc of B lying on the
 * cylinder is rebuilt on A's circle between its moved ends, keeping its
 * sense. A wall is moved only when all of it lies within the weld band of
 * A's cylinder, and only when it is not already on it within the
 * validator's band: no vertex moves further than the band the solver
 * already reads as one surface.
 *
 * Right circular cylinders only (a `ruled` wall between two coaxial arcs
 * of one radius, or a `trimmed-rail` of such a pair on A's side). B's
 * wall must be `ruled` (its surface is read off its rails, so moving
 * them carries it).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { ARC_AXIS_PARALLEL_EPS, isAngleInArcSpan, pointOnArc, pointToArcAngle } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import type { WritableRecord } from '../math/Writable';

interface Cylinder {
    /** A point of the axis (the first rail's center). */
    c: Vector3;
    /** Unit axis. */
    n: Vector3;
    r: number;
    /** The first rail, when the wall spans part of a turn: B's points must lie within its angles. */
    span: ArcCurve | null;
}

const isArc = (c: EdgeCurve | undefined): c is ArcCurve => c?.type === 'arc';

/** The right circular cylinder a wall lies on, or `null`. */
function cylinderOf(face: Face, tol: number, ruledOnly: boolean): Cylinder | null {
    const s = face.surface;
    let ra: EdgeCurve | undefined, rb: EdgeCurve | undefined, partial = true;
    if (s.kind === 'ruled') { ra = s.railA.curve; rb = s.railB.curve; }
    else if (s.kind === 'trimmed-rail' && !ruledOnly) { ra = s.rails.railA as EdgeCurve; rb = s.rails.railB as EdgeCurve; partial = false; }
    if (!isArc(ra) || !isArc(rb)) return null;
    const n = ra.normal.clone().normalize();
    if (1 - Math.abs(n.dot(rb.normal) / rb.normal.length()) > ARC_AXIS_PARALLEL_EPS) return null;
    if (Math.abs(ra.radius - rb.radius) > tol) return null;
    const off = rb.center.clone().sub(ra.center);
    if (off.clone().sub(n.clone().multiplyScalar(off.dot(n))).length() > tol) return null;
    return { c: ra.center.clone(), n, r: ra.radius, span: partial ? ra : null };
}

/** `p` moved radially onto the cylinder. */
function project(cyl: Cylinder, p: Vector3): Vector3 {
    const w = p.clone().sub(cyl.c);
    const axial = cyl.n.clone().multiplyScalar(w.dot(cyl.n));
    const radial = w.sub(axial);
    const len = radial.length();
    if (!(len > 0)) return p.clone();
    return cyl.c.clone().add(axial).add(radial.multiplyScalar(cyl.r / len));
}

/** The face's boundary half-edges, every loop. */
function loopEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out = mesh.getFaceHalfEdges(face, 'outer');
    for (const l of face.innerLoops ?? []) {
        for (let h: HalfEdge | null = l; h; h = h.next === l ? null : h.next) out.push(h);
    }
    return out;
}

/** Points of the wall: its vertices and its arcs' interior points. */
function wallPoints(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const pts: Vector3[] = [];
    for (const h of loopEdges(mesh, face)) {
        pts.push(h.vertex.position);
        if (isArc(h.curve)) for (const t of [0.25, 0.5, 0.75]) pts.push(pointOnArc(h.curve, t));
    }
    return pts;
}

const radialGap = (cyl: Cylinder, p: Vector3): number => project(cyl, p).distanceTo(p);

/** Does the wall lie within the angles of A's partial wall? */
function withinSpan(cyl: Cylinder, pts: readonly Vector3[]): boolean {
    const span = cyl.span;
    if (!span) return true;
    return pts.every((p) => isAngleInArcSpan(pointToArcAngle(span, p), span.startAngle, span.sweepAngle));
}

/** `o` rebuilt on the cylinder between `p0` (its start) and `p1` (its end), same sense. */
function arcOnCylinder(cyl: Cylinder, o: ArcCurve, p0: Vector3, p1: Vector3): ArcCurve | null {
    const sign = Math.sign(o.normal.dot(cyl.n)) || 1;
    const normal = cyl.n.clone().multiplyScalar(sign);
    const center = cyl.c.clone().add(cyl.n.clone().multiplyScalar(p0.clone().sub(cyl.c).dot(cyl.n)));
    const refAxis = p0.clone().sub(center);
    if (!(refAxis.length() > 0)) return null;
    refAxis.normalize();
    const arc: WritableRecord<ArcCurve> = { type: 'arc', center, normal, radius: cyl.r, startAngle: 0, sweepAngle: o.sweepAngle, refAxis };
    if (p0.equals(p1)) return arc; // a closed rim keeps its full turn
    let sweep = pointToArcAngle(arc, p1);
    // The sweep nearest the old one: same sense, the same part of the turn.
    const TWO_PI = 2 * Math.PI;
    while (sweep - o.sweepAngle > Math.PI) sweep -= TWO_PI;
    while (o.sweepAngle - sweep > Math.PI) sweep += TWO_PI;
    arc.sweepAngle = sweep;
    return arc;
}

/** Re-index what a vertex move touched. */
function reindex(mesh: HalfEdgeMesh, moved: ReadonlySet<Vertex>): void {
    const faces = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const start = h.twin.vertex, end = h.vertex;
        if (!moved.has(start) && !moved.has(end)) continue;
        mesh.spatialIndex.update({ id: h.id, position: start.position, type: 'edge', start: start.position, end: end.position });
        if (h.face) faces.add(h.face);
    }
    for (const v of moved) mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    for (const f of faces) {
        invalidateFaceSimpleCache(mesh, f);
        mesh.reindexFace(f);
    }
}

/**
 * Put every cylindrical wall of `b` that lies on a cylindrical wall of `a`
 * within `tol` exactly on it (see the module doc). Changes `b` in place;
 * returns how many walls moved.
 * @internal
 */
export function snapCoincidentCylinders(a: HalfEdgeMesh, b: HalfEdgeMesh, tol: number): number {
    const cylsA: Cylinder[] = [];
    for (const f of a.faces.values()) {
        const c = cylinderOf(f, tol, false);
        if (c) cylsA.push(c);
    }
    if (cylsA.length === 0) return 0;
    let walls = 0;
    for (const fb of [...b.faces.values()]) {
        const cb = cylinderOf(fb, tol, true);
        if (!cb) continue;
        const pts = wallPoints(b, fb);
        let best: Cylinder | null = null, bestGap = Infinity;
        for (const ca of cylsA) {
            if (1 - Math.abs(ca.n.dot(cb.n)) > ARC_AXIS_PARALLEL_EPS) continue;
            const gap = Math.max(...pts.map((p) => radialGap(ca, p)));
            if (gap <= tol && gap < bestGap && withinSpan(ca, pts)) { best = ca; bestGap = gap; }
        }
        if (!best) continue;
        // Already one surface, as the validator reads it.
        if (bestGap <= TOLERANCES.railSurfaceIncidenceRel * best.r) continue;
        const cyl = best;
        const moved = new Set<Vertex>();
        const edges = loopEdges(b, fb);
        for (const h of edges) moved.add(h.vertex);
        const from = new Map<Vertex, Vector3>();
        for (const v of moved) { from.set(v, v.position.clone()); v.position.copy(project(cyl, v.position)); }
        // Every arc of B between moved vertices on this cylinder, rebuilt on it.
        const done = new Set<EdgeCurve>();
        for (const h of [...b.halfEdges.values()]) {
            const o = h.curve;
            if (!isArc(o) || done.has(o) || !h.twin) continue;
            const v0 = h.twin.vertex, v1 = h.vertex;
            if (!moved.has(v0) || !moved.has(v1)) continue;
            if (1 - Math.abs(o.normal.dot(cyl.n) / o.normal.length()) > ARC_AXIS_PARALLEL_EPS) continue;
            if (Math.max(...[0, 0.5, 1].map((t) => radialGap(cyl, pointOnArc(o, t)))) > tol) continue;
            // Which end the curve starts at: the vertex its start was nearer.
            const s = pointOnArc(o, 0);
            const forward = s.distanceToSquared(from.get(v0)!) <= s.distanceToSquared(from.get(v1)!);
            const arc = forward ? arcOnCylinder(cyl, o, v0.position, v1.position) : arcOnCylinder(cyl, o, v1.position, v0.position);
            if (!arc) continue;
            done.add(o);
            h.curve = arc;
            h.twin.curve = arc;
        }
        reindex(b, moved);
        walls++;
    }
    return walls;
}
