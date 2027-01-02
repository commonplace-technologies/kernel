/**
 * A loose line's vertex standing on a straight side of a flat face, where
 * the face has no corner: placed there through the edit layer, which does not
 * split the side as the drawing verbs do. A line that would split the face
 * through it has no corner to start from, or would leave the face's new loops
 * touching there. The side is split at the vertex first, which becomes a
 * corner of the face, and the line is a chord like any other.
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { segmentCrossing } from '../math/CurveIntersection';
import { bandScale, scaleFor } from '../math/ScaleRelativeTolerance';
import { segmentDistance } from './FaceOutlineMeasure';
import { facesAroundVertexRegion, flatFaceNormal, rebuildFaceRegion, wireInFaceAt } from './FaceRegion';
import { spliceFans } from './FaceWeld';
import { looseVertexOnStraightSide } from './FlatFaceChord';
import { edgeStoresRadialRing } from './RadialRingCore';
import { getLinearRel } from './useExactTopology';
import { relinkVertexRotation } from './VertexFanSort';
import { collectVertexRing, isDetachedWire } from './VertexRing';

const SITE = 'cornersOnSides';
const LINE = { type: 'line' } as const;

/** A straight line between two vertices. */
type Ends = readonly [Vertex, Vertex];
const endsOf = (h: HalfEdge): Ends => [h.twin!.vertex, h.vertex];

/** The loose lines joined to `v1`, `v2` and the corners of `face`, through each other: those a split can take into its loops. */
function looseLinesAt(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): HalfEdge[] {
    const lines = new Set<HalfEdge>();
    const seen = new Set<Vertex>();
    const queue = [v1, v2, ...mesh.getFaceVertices(face, 'all')];
    while (queue.length > 0) {
        const v = queue.pop()!;
        if (seen.has(v) || !v.halfEdge) continue;
        seen.add(v);
        for (const h of collectVertexRing(v, mesh.loopWalkBound(), SITE)) {
            if (h.face || h.twin!.face) continue;
            if (!lines.has(h.twin!)) lines.add(h);
            queue.push(h.vertex);
        }
    }
    return [...lines];
}

/** Whether two lines meet anywhere but at a vertex they share: crossing, touching, or running along each other. */
function meet(a: Ends, b: Ends, tol: number): boolean {
    const shared = a.filter((v) => b.includes(v));
    if (shared.length === 2) return false;
    if (shared.length === 1) {
        const from = shared[0].position;
        const far = (e: Ends) => (e[0] === shared[0] ? e[1] : e[0]).position;
        return segmentDistance(far(a), from, far(b)) <= tol || segmentDistance(far(b), from, far(a)) <= tol;
    }
    const [p, q] = a.map((v) => v.position), [r, s] = b.map((v) => v.position);
    if (segmentDistance(p, r, s) <= tol || segmentDistance(q, r, s) <= tol || segmentDistance(r, p, q) <= tol || segmentDistance(s, p, q) <= tol) return true;
    return segmentCrossing({ curve: LINE, start: p, end: q }, { curve: LINE, start: r, end: s }, tol) !== null;
}

/** Whether `face` is flat with only straight sides. */
function straightSided(mesh: HalfEdgeMesh, face: Face): boolean {
    return !!flatFaceNormal(mesh, face) && mesh.getFaceHalfEdges(face, 'all').every((h) => h.curve.type === 'line');
}

/** The flat faces the loose lines at `v` lie in, each with its line. */
function hostsAt(mesh: HalfEdgeMesh, v: Vertex): [HalfEdge, Face][] {
    const flat = facesAroundVertexRegion(mesh, v, SITE).filter((f) => flatFaceNormal(mesh, f));
    return collectVertexRing(v, mesh.loopWalkBound(), SITE).filter(isDetachedWire)
        .flatMap((h) => flat.filter((f) => wireInFaceAt(mesh, h, f)).map((f): [HalfEdge, Face] => [h, f]));
}

/**
 * Make the loose vertices on the sides of `face` corners of it, and return
 * them; `null` when a loose line joined to the face, or the line to draw,
 * meets another line with no vertex there or runs along one.
 */
function makeCorners(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): Vertex[] | null {
    if (!straightSided(mesh, face)) return null;
    const lines = looseLinesAt(mesh, face, v1, v2);
    if (lines.some((h) => h.curve.type !== 'line')) return null;
    const loose = new Set([v1, v2, ...lines.flatMap(endsOf)]);
    for (const v of mesh.getFaceVertices(face, 'all')) loose.delete(v);
    const tol = getLinearRel() * bandScale(scaleFor([...mesh.getFaceVertices(face, 'outer'), ...loose].map((v) => v.position)));
    const made: Vertex[] = [];
    for (const v of loose) {
        const ring = collectVertexRing(v, mesh.loopWalkBound(), SITE);
        if (!ring.every((h) => !h.face && !h.twin!.face) || !looseVertexOnStraightSide(mesh, face, v)) continue;
        const side = mesh.getFaceHalfEdges(face, 'all').find((h) => segmentDistance(v.position, h.twin!.vertex.position, h.vertex.position) <= tol);
        if (!side || edgeStoresRadialRing(side)) continue;
        const split = mesh.splitEdge(side, v.position.clone());
        spliceFans(mesh, split, v, collectVertexRing(split, mesh.loopWalkBound(), SITE), ring);
        relinkVertexRotation(mesh, v);
        made.push(v);
    }
    const sides = mesh.getFaceHalfEdges(face, 'all').map(endsOf);
    const drawn: Ends[] = [[v1, v2], ...lines.map(endsOf)];
    // (The line to draw may be a piece of the side by now. A loose line that is one doubles it.)
    if (lines.some((h) => sides.some((b) => endsOf(h).every((v) => b.includes(v))))) return null;
    if (drawn.some((a, i) => sides.some((b) => meet(a, b, tol)) || drawn.some((b, j) => j > i && meet(a, b, tol)))) return null;
    return made;
}

/**
 * Make each loose vertex on a straight side of the flat face `face` of
 * straight sides a corner of it, on the way to drawing a line from `v1` to
 * `v2`, and of a face across that side which loose lines there lie in.
 * Whether there was one; a vertex on a side with more than two faces stays
 * as it is. `false` partway, for the caller to take back, when a split
 * would take lines that meet with no vertex there into one loop.
 * @internal
 */
export function cornersOnSides(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const faces = new Set([face]);
    const made: Vertex[] = [];
    for (const f of faces) {
        const corners = makeCorners(mesh, f, v1, v2);
        if (!corners || (f === face && corners.length === 0)) return false;
        made.push(...corners);
        for (const v of corners) for (const [, host] of hostsAt(mesh, v)) faces.add(host);
    }
    // (A line from another corner that ends at a new one divides the face already.)
    for (const v of made) {
        for (const [h] of hostsAt(mesh, v)) {
            const host = hostsAt(mesh, v).find(([g]) => g === h)?.[1];
            if (host) rebuildFaceRegion(mesh, host, { chord: h });
        }
    }
    return true;
}
