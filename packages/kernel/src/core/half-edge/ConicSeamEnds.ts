/**
 * Step 4c of `imprintSolids`: a seam on a circle or an ellipse whose end
 * the imprint put on a vertex off the conic, within the imprint's band,
 * where every other edge at that vertex is a line or a Bézier: the vertex
 * moved onto the conic's end, in both operands. A conic cannot reach a
 * point off it, a line follows its vertices, and step 4d puts a Bézier's
 * end control back on its vertex (ABC 00068438: an elliptical seam ending
 * 6e-11 off a corner where two rational cubics meet).
 *
 * A face × face curve is solved on the two surfaces; where it ends on an
 * edge of the other solid, the vertex is solved on that edge. An edge
 * that lies on a surface only to the solid's band puts the two apart (the
 * verb fuzzer, seed 2: a box face cut a cylinder wall next to a straight
 * edge 1.5e-8 off the wall, after a push; the ellipse ended 1.48e-8 from
 * the vertex solved on the line, past validator rule 26's band of 6e-9).
 * Moving the vertex moves each line at it by the gap, within the band the
 * imprint already read the two as one point in.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';
import { curveEndTolerance } from './CurveEndChecks';
import { ellipseFromArc, pointOnEllipse } from '../math/EllipseMath';
import { setVertexTolerance } from './ToleranceOps';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { arcOntoVertices } from './ArcOntoEnds';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';

interface Pair { a: HalfEdge; b: HalfEdge }

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/** The conic's two ends (t = 0, t = 1), or null for any other curve. */
function conicEnds(c: EdgeCurve): [Vector3, Vector3] | null {
    const e = c.type === 'ellipse' ? c : c.type === 'arc' ? ellipseFromArc(c) : null;
    return e ? [pointOnEllipse(e, 0), pointOnEllipse(e, 1)] : null;
}

/**
 * A charted curve's two ends: where two surfaces touch, the solve's point
 * (the vertex) is off both by about the square root of its error, the
 * chart's end on both (fuzz hunt fb9ff3ce53: two crossing cylinders
 * touching at a point, the chart's end 5e-9 off the vertex).
 */
function chartEnds(c: EdgeCurve): [Vector3, Vector3] | null {
    if (c.type !== 'surface-intersection') return null;
    const p = surfaceIntersectionImplOrNull()?.pointsAt(c, [0, 1]);
    return p?.length === 2 ? [p[0], p[1]] : null;
}

/** Curves whose ends follow a moved vertex: a line, and a Bézier through step 4d (`seatBezierEnds`). */
const FOLLOWS = new Set<EdgeCurve['type']>(['line', 'bezier-cubic', 'rational-bezier-cubic']);

/** Every edge at `v` other than `h`'s follows a move of `v` (`h` ends at `v` or leaves it). */
function othersStraight(mesh: HalfEdgeMesh, v: Vertex, h: HalfEdge): boolean {
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(v, mesh.loopWalkBound(), 'conicSeamEnds');
    } catch {
        return false;
    }
    return ring.every((o) => o === h || o === h.twin || FOLLOWS.has(o.curve.type));
}

/**
 * Whether moving `v` to `p` takes it off the surface of a curved face at
 * it (a wall with rails, a patch): farther off than it lies now, by more
 * than the curve-end band. A line at `v` follows the move, but the wall
 * it bounds does not. The verb fuzzer (fuzz hunt 02ea598b43): a torus
 * resting 3e-7 into a half cylinder's flat side; its bottom circle,
 * imprinted on that side as the contact, ended where it leaves over the
 * cylinder's rim line, and moving the rim's vertex onto the circle's end
 * put it 3e-7 off the cylinder wall.
 */
function leavesCurvedFace(mesh: HalfEdgeMesh, v: Vertex, p: Vector3): boolean {
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(v, mesh.loopWalkBound(), 'conicSeamEnds');
    } catch {
        return false;
    }
    const band = curveEndTolerance([v.position, p]);
    const faces = new Set(ring.flatMap((h) => [h.face, h.twin?.face]).filter((f): f is NonNullable<HalfEdge['face']> => !!f));
    for (const f of faces) {
        if (f.surface.kind === 'planar') continue;
        const after = distanceToRailSurface(mesh, f, p);
        if (after === null || after <= band) continue;
        const now = distanceToRailSurface(mesh, f, v.position);
        if (now !== null && after > now + band) return true;
    }
    return false;
}

/** `v` moved to `p`, its edges and faces reindexed. */
function moveVertex(mesh: HalfEdgeMesh, v: Vertex, p: Vector3): void {
    v.position.copy(p);
    mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    const faces = new Set<NonNullable<HalfEdge['face']>>();
    for (const o of collectVertexRing(v, mesh.loopWalkBound(), 'conicSeamEnds')) {
        for (const x of [o, o.twin]) {
            if (!x?.twin) continue;
            const start = x.twin.vertex.position;
            mesh.spatialIndex.update({ id: x.id, position: start, type: 'edge', start, end: x.vertex.position });
            if (x.face) { x.face.isSimpleCache = null; faces.add(x.face); }
        }
    }
    for (const f of faces) mesh.reindexFace(f);
}

/**
 * Moves each such vertex onto its conic seam's end, in `a` and `b`;
 * returns how many ends it moved. `band`: the imprint's band, the farthest
 * a vertex moves.
 * @internal
 */
export function conicSeamEndsOntoVertices(a: HalfEdgeMesh, b: HalfEdgeMesh, partners: readonly Pair[], band: number): number {
    let moved = 0;
    for (const p of partners) {
        moved += arcAlongOntoVertices(p.a, band) + (p.b.curve === p.a.curve ? 0 : arcAlongOntoVertices(p.b, band));
        const c = p.a.curve;
        if (c !== p.b.curve) {
            moved += ownConicEndOntoVertex(a, p.a, band) + ownConicEndOntoVertex(b, p.b, band);
            continue;
        }
        const ends = conicEnds(c) ?? chartEnds(c);
        if (!ends) continue;
        if (originOf(p.a) === p.a.vertex) continue; // a whole circle: no end to move
        for (const e of ends) {
            const near = (h: HalfEdge): Vertex => (originOf(h).position.distanceToSquared(e) <= h.vertex.position.distanceToSquared(e) ? originOf(h) : h.vertex);
            const va = near(p.a), vb = near(p.b);
            const gap = Math.max(va.position.distanceTo(e), vb.position.distanceTo(e));
            if (gap <= curveEndTolerance([va.position, vb.position, e]) || gap > band) continue;
            if (!othersStraight(a, va, p.a) || !othersStraight(b, vb, p.b)) continue;
            // A vertex the move would take off a curved face at it stays,
            // the gap its own tolerance (ADR-126 D8), as a vertex another
            // conic ends at does (`ownConicEndOntoVertex`).
            for (const [mesh, v] of [[a, va], [b, vb]] as const) {
                if (leavesCurvedFace(mesh, v, e)) setVertexTolerance(v, Math.max(v.tol ?? 0, v.position.distanceTo(e)));
                else moveVertex(mesh, v, e);
            }
            moved++;
        }
    }
    return moved;
}

/**
 * A seam whose two halves carry curves of their own (a face lying on the
 * other solid's face within the band, so each side's section is solved on
 * its own plane): in `mesh`, each end of `h`'s conic whose vertex is off
 * it within `band`, where every other edge at the vertex follows a move,
 * moves the vertex onto the end; one off it by up to twice `band` keeps
 * the gap as its tolerance. The two halves' vertices were matched in
 * the band already; the other side's are its own. The verb fuzzer (fuzz
 * hunt 2af00a2824): a quarter cylinder 1e-6 inside the end cap of a
 * larger one, its top edge 3e-7 off the larger wall; the cap's circle cut
 * on the quarter's side ended on the wall, 3e-7 below the quarter's corner
 * the imprint matched it to, past validator rule 26's band of 1e-8.
 * Returns how many ends it moved.
 */
function ownConicEndOntoVertex(mesh: HalfEdgeMesh, h: HalfEdge, band: number): number {
    const ends = conicEnds(h.curve) ?? chartEnds(h.curve);
    if (!ends || originOf(h) === h.vertex) return 0;
    let moved = 0;
    const held: Array<[Vertex, number]> = [];
    for (const e of ends) {
        const v = originOf(h).position.distanceToSquared(e) <= h.vertex.position.distanceToSquared(e) ? originOf(h) : h.vertex;
        const gap = v.position.distanceTo(e);
        if (gap <= curveEndTolerance([v.position, e]) || gap > 2 * band) continue;
        // Past the band, the vertex and the end are each within it of
        // the point they stand for, on either side of it: the vertex
        // stays, the gap its tolerance (below), and nothing moves farther
        // than the band. The verb fuzzer (fuzz hunt fb9ff3ce53, run 88):
        // a box's upright corner edge 1e-6 outside a cylinder's end cap,
        // within the weld; one box face's ellipse on the wall ended on the
        // cap, 3.8e-6 (1.1 bands) from the vertex where the other face's
        // line on the cap meets the cap's circle, and the exact engine
        // refused in every frame.
        if (gap > band || !othersStraight(mesh, v, h) || leavesCurvedFace(mesh, v, e)) { held.push([v, gap]); continue; }
        moveVertex(mesh, v, e);
        moved++;
    }
    // A vertex another conic ends at stays: it takes the gap as its own
    // tolerance (ADR-126 D8), as a seam vertex the imprint solved a hair
    // off a curve does. The verb fuzzer (fuzz hunt fb9ff3ce53): two
    // revolves sharing a circle, a stretch of it 1.5e-5 long cut on each
    // side; moved, one side's corner where the circle meets a profile arc
    // was solved 1.6e-8 inside the circle (the square root of rounding, at
    // a crossing near tangent), past validator rule 26's band, so the exact
    // engine refused in that frame only.
    for (const [v, gap] of held) setVertexTolerance(v, Math.max(v.tol ?? 0, gap));
    return moved;
}


/**
 * An arc seam whose vertex lies on the arc's own circle past its end,
 * within `band`: the arc runs on along the circle to the vertex. A line
 * crossing a circle ends at the crossing, and the circle's two pieces,
 * each clipped a band short of it, are joined to that vertex (ABC
 * 00066670 push: a contact line across a face's rim arc, the arc's
 * pieces a band either side of the line's end; one vertex cannot move
 * onto both). Returns 1 when it moved the arc.
 */
function arcAlongOntoVertices(h: HalfEdge, band: number): number {
    const c = h.curve;
    if (c.type !== 'arc' || originOf(h) === h.vertex) return 0;
    const p0 = originOf(h).position, p1 = h.vertex.position;
    const ends = conicEnds(c)!;
    const gap = Math.min(ends[0].distanceTo(p0) + ends[1].distanceTo(p1), ends[0].distanceTo(p1) + ends[1].distanceTo(p0));
    if (gap <= curveEndTolerance([p0, p1]) || gap > 2 * band) return 0;
    const next = arcOntoVertices(c, p0, p1, 2 * band);
    if (next === c) return 0;
    const [q0, q1] = conicEnds(next)!;
    if (Math.min(q0.distanceTo(p0) + q1.distanceTo(p1), q0.distanceTo(p1) + q1.distanceTo(p0)) > curveEndTolerance([p0, p1])) return 0;
    for (const x of [h, h.twin]) if (x && x.curve === c) x.curve = next;
    return 1;
}
