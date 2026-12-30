/**
 * Arcs of one circle in a row, made one edge again: a file may hold a
 * circle as two arcs, with a vertex between them where nothing else
 * meets. The solid is the same either way, but the readers of a round
 * wall or a cone's tip look for one arc a rim.
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isArc, type ArcCurve } from './EdgeCurve';
import { selfLoopArcForward } from './EdgeTessellation';
import { railsOf } from './PlaneResolveFrames';
import { edgeStoresRadialRing } from './RadialRingCore';
import { storeSelfLoopSense } from './SelfLoopSense';
import { collectWholeVertexRing } from './VertexRingWalk';
import { arcTangentAt, pointOnArc } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';

const SAME = TOLERANCES.facePlanarity;

/** Whether `he` walks its arc with the parameter. */
function forward(he: HalfEdge, arc: ArcCurve): boolean {
    const from = he.twin!.vertex;
    if (from === he.vertex) return selfLoopArcForward(he);
    const start = pointOnArc(arc, 0);
    return start.distanceToSquared(from.position) <= start.distanceToSquared(he.vertex.position);
}

/** What the two edges either side of `v` are as one arc, `into` the one walked to `v`; `null` where they are not two arcs of one circle that alone meet there. */
function joinedAt(v: Vertex): { into: HalfEdge; arc: ArcCurve; walked: boolean } | null {
    const out = v.halfEdge, into = out?.prev;
    if (!out?.twin || !into?.twin || into === out || into.twin === out || into.vertex !== v) return null;
    if (!isArc(into.curve) || !isArc(out.curve) || edgeStoresRadialRing(into) || edgeStoresRadialRing(out)) return null;
    if (into.hidden !== out.hidden || into.tags !== out.tags || into.crease !== out.crease) return null;
    const ring = collectWholeVertexRing(v, 'joinCircleArcs');
    if (ring.length !== 2 || !ring.includes(into.twin)) return null;
    const a = into.curve, b = out.curve, near = SAME * a.radius;
    if (a.center.distanceTo(b.center) > near || Math.abs(a.radius - b.radius) > near) return null;
    // On in the same direction, not back over itself.
    const walked = forward(into, a), on = forward(out, b);
    const arrives = arcTangentAt(a, walked ? 1 : 0).multiplyScalar(walked ? 1 : -1).normalize();
    const leaves = arcTangentAt(b, on ? 0 : 1).multiplyScalar(on ? 1 : -1).normalize();
    if (arrives.distanceTo(leaves) > SAME || a.normal.clone().cross(b.normal).length() > SAME) return null;
    const way = Math.sign(a.sweepAngle), more = Math.abs(b.sweepAngle), full = 2 * Math.PI, sum = Math.abs(a.sweepAngle) + more;
    const closes = out.vertex === into.twin.vertex;
    if (closes ? Math.abs(sum - full) > ANGULAR_RESOLUTION : sum >= full) return null;
    return { into, walked, arc: { ...a, startAngle: walked ? a.startAngle : a.startAngle - way * more, sweepAngle: way * (closes ? full : sum) } };
}

/**
 * Join every two arcs of one circle that meet, alone, at a vertex of
 * `face` or of a face beside it. The number joined.
 * @internal
 */
export function joinCircleArcs(mesh: HalfEdgeMesh, face: Face): number {
    const faces = new Set([face]);
    for (const h of mesh.getFaceHalfEdges(face, 'all')) if (h.twin?.face) faces.add(h.twin.face);
    const corners = new Set([...faces].flatMap((f) => mesh.getFaceHalfEdges(f, 'all').map((h) => h.vertex)));
    // A vertex where two solids touch holds a fan for each, and its ring reads only one: the edges ending there are counted
    // (a second solid's corner between two arcs was deleted under it: fuzz hunt bucket a9311b0f60, run 110). A join leaves
    // every other vertex's count as it was.
    let ends: Map<Vertex, number> | null = null;
    const alone = (v: Vertex): boolean => {
        if (!ends) {
            ends = new Map();
            for (const h of mesh.halfEdges.values()) ends.set(h.vertex, (ends.get(h.vertex) ?? 0) + 1);
        }
        return ends.get(v) === 2;
    };
    let joined = 0;
    for (const v of corners) {
        const as = joinedAt(v);
        if (!as || !alone(v)) continue;
        const { into, arc, walked } = as, out = into.next!;
        const tol = Math.max(into.tol ?? 0, out.tol ?? 0);
        if (!mesh.killVertex(v)) continue;
        const back = into.twin!;
        for (const h of [into, back]) {
            h.curve = arc;
            if (tol > 0) h.tol = tol;
        }
        if (into.vertex === back.vertex) storeSelfLoopSense(walked ? into : back, walked ? back : into);
        joined++;
    }
    // A closed wall whose rims are whole again is ruled between them, as before they were cut (`splitEdge` keeps its surface by value).
    if (joined > 0) for (const f of faces) {
        const loop = mesh.getFaceHalfEdges(f, 'outer');
        if (f.surface.kind !== 'trimmed-rail' || f.innerLoops.length > 0 || !loop.some((h) => h.twin?.face === f)) continue;
        const rails = railsOf(mesh, f);
        if (rails) f.surface = { kind: 'ruled', railA: rails.railA, railB: rails.railB };
    }
    return joined;
}
