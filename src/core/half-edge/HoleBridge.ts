/**
 * ADR-108 K9 row 2 — a straight line drawn across an opening of a flat face,
 * from one vertex of the opening's boundary to another, divides the opening.
 * Neither side of the line is face, and neither side becomes face.
 *
 * The cases:
 *
 * - **Across a hole** (the hole's ring is an inner loop of the face: a
 *   tunnel's mouth, a pocket's opening). The ring is cut into two cycles
 *   that share the line, and both stay inner loops of the face: two holes
 *   sharing an edge. Before this, the non-manifold sanitizer refused the
 *   line, because the ring's vertices are closed corners of the solid.
 * - **Across an opening that is part of the outline** (a mouth already
 *   joined to the face's outline by a line, or the notch of an L-shaped
 *   face of a solid). The outline is cut into two cycles: the one that runs
 *   counter-clockwise about the face stays the outline, the clockwise one
 *   (the part of the opening the line closes off) becomes an inner loop.
 *   Before this, `splitFace` took the line for a chord of the face and made
 *   a second face over the opening, wound against the first (a zero-dihedral
 *   fold that only the opt-in validator rule 20 reports).
 *
 * In both, the face as a point set is unchanged: the two new cycles sum to
 * the old one as chains (the line cancels), so the face is still the outline
 * less its holes, and the line lies in no face. ΔV = 0, ΔE = +1, ΔF = 0,
 * ΔH = +1; χ and the shell count are kept, and the formal genus of the cell
 * complex goes up by one (the line is a strip of no width across the
 * opening). The composed solid, its volume and its tessellation do not
 * change.
 *
 * **When it applies.** The face is flat and the line lies in its plane; both
 * ends are on one loop of the face; cutting that loop at the two ends gives
 * two cycles of which each one the line closes off is clockwise about the
 * face (the opening side) and vertex-simple, and is bounded on its far side
 * by faces (every twin has a face: the opening is in a solid, not the open
 * edge of a sheet); and a point just either side of the line's midpoint is
 * outside the face. Where more than one way of cutting the loop qualifies
 * (an end the loop visits twice), all describe the same face and the first
 * is taken. In an
 * open sheet the same line closes a loop whose other side is open, and the
 * ordinary draw path fills it with a face (the line drawn across a deleted
 * pane re-makes two panes): that is unchanged.
 *
 * **Placing new edges at an end.** The line has the face on both sides (in
 * two of its loops), so at each end the face has two corners that the fan
 * sort cannot tell apart, although the line points into the opening. So new
 * edges at such an end are placed here, not by the sort: a line joining the
 * divided opening to another loop of the face ({@link planLoopJoin}), a line
 * into the face to a free point or to loose lines ({@link
 * planDividedVertexWire}), and a line in no face (through the tunnel, into
 * space, or in the opening: {@link dividedVertexWireInNoFace}), which is
 * detached. Any other is refused by `makeFaceEdge` step 2c: a line to lines
 * that reach a face, which would close a loop at the divided corner. A line
 * across an opening of a curved face that runs along the opening is refused
 * by the sanitizer.
 *
 * Kernel-internal: called by `HalfEdgeMesh.makeFaceEdge` before
 * `splitFace` and before the sanitizer.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { arcTangentAt, pointOnArc } from '../math/ArcMath';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { tessellateHalfEdge } from './EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import { hasRails, makeQuadRuledSurface } from './FaceSurface';
import { collectVertexRing, releaseFromRing, ringNext, writeRingFromThreading } from './VertexRing';
import { collectVertexFans, facesAroundEdge, isRingCorruption } from './RadialRingCore';
import { isCurvedFaceForFanSort } from './CurvedFanSort';
import { leavesEveryFaceAt } from './NonManifoldSanitizer';
import { deviationOf } from './RenderDeviation';
import { planarityBand } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { linkEdgePairAtVertex } from './VertexFanSort';

/**
 * Where a line across an opening goes: the face, the loop both ends are on
 * (`-1` for the outline, else the index into `innerLoops`), and the loop
 * half-edge arriving at each end that the line is spliced after.
 * @internal
 */
export interface HoleBridgePlan {
    face: Face;
    loopIndex: number;
    /** The loop half-edge arriving at `v1`. */
    arrivalAt1: HalfEdge;
    /** The loop half-edge arriving at `v2`. */
    arrivalAt2: HalfEdge;
}

/** The half-edges of a closed `.next` cycle from `start`, or `null` if it does not close. */
function cycleOf(mesh: HalfEdgeMesh, start: HalfEdge | null): HalfEdge[] | null {
    if (!start) return null;
    const out: HalfEdge[] = [];
    const maxSteps = mesh.halfEdges.size + 1;
    let h: HalfEdge | null = start;
    do {
        if (!h) return null;
        out.push(h);
        h = h.next;
        if (out.length > maxSteps) return null;
    } while (h !== start);
    return out;
}

/**
 * The faces whose loops pass through `v`, via `v`'s stored ring (bounded,
 * ADR-109): every fan at `v` and every face on each of its edges (ADR-110
 * phase 2); none when a ring does not close.
 */
function facesAround(mesh: HalfEdgeMesh, v: Vertex): Set<Face> {
    const faces = new Set<Face>();
    if (!v.halfEdge) return faces;
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, mesh.loopWalkBound(), 'HoleBridge.facesAround');
    } catch (e) {
        if (isRingCorruption(e)) return faces;
        throw e;
    }
    for (const fan of fans) for (const h of fan) for (const f of facesAroundEdge(h)) faces.add(f);
    return faces;
}

/** The boundary of a run of half-edges as drawn (curved edges densified), as a closed polyline. */
function densified(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): Vector3[] {
    const out: Vector3[] = [];
    for (const h of loop) {
        const origin = h.twin?.vertex.position;
        if (!origin) continue;
        if (!h.curve || h.curve.type === 'line') {
            out.push(origin);
            continue;
        }
        const dense = tessellateHalfEdge(h, deviationOf(h), mesh);
        for (let i = 0; i < dense.length - 1; i++) out.push(dense[i]);
    }
    return out;
}

/** Newell vector (twice the vector area) of a closed polyline. */
function newell(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}

function extentOf(points: readonly Vector3[]): number {
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of points) {
        lo.min(p);
        hi.max(p);
    }
    return points.length > 0 ? hi.distanceTo(lo) : 0;
}

/** Even-odd containment of `p` in the closed polyline `ring`, projected along `n`'s dominant axis. */
function insideRing(p: Vector3, ring: readonly Vector3[], n: Vector3): boolean {
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    const az = Math.abs(n.z);
    const uv = (q: Vector3): [number, number] => (az >= ax && az >= ay ? [q.x, q.y] : ay >= ax ? [q.z, q.x] : [q.y, q.z]);
    const [px, py] = uv(p);
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = uv(ring[i]);
        const [xj, yj] = uv(ring[j]);
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** The distance from `p` to the nearest point of the closed polyline `ring`. */
function ringDistance(p: Vector3, ring: readonly Vector3[]): number {
    let best = Infinity;
    const ab = new Vector3();
    const ap = new Vector3();
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j];
        ab.subVectors(ring[i], a);
        ap.subVectors(p, a);
        const len2 = ab.lengthSq();
        const t = len2 > 0 ? Math.min(1, Math.max(0, ap.dot(ab) / len2)) : 0;
        best = Math.min(best, ap.addScaledVector(ab, -t).length());
    }
    return best;
}

/**
 * The plane of a flat face — its outline's unit Newell normal and a point
 * on it — or `null` when the face is not flat: a descriptor that is neither
 * `planar` nor a rail pair, or any boundary point (curved edges densified)
 * off its outline's plane by more than `TOLERANCES.facePlanarity` of the
 * face's extent. A ruled face between two curves in one plane lies in it.
 */
function flatPlane(mesh: HalfEdgeMesh, face: Face): { normal: Vector3; origin: Vector3; extent: number } | null {
    if (face.surface.kind !== 'planar' && !hasRails(face.surface)) return null;
    const outline = cycleOf(mesh, face.outerLoop);
    if (!outline) return null;
    const pts = densified(mesh, outline);
    const extent = extentOf(pts);
    if (!(extent > 0) || pts.length < 3) return null;
    const band = TOLERANCES.facePlanarity * extent;
    // A rail pair is read flat by its whole outline below, not by its
    // corners: a long, thin sheet's corners lie nearly on one line, and
    // the plane they span tilts by its height's rounding over its width,
    // enough to put a rail bulging far from them out of the band.
    const n = newell(pts);
    const len = n.length();
    if (!(len > 0)) return null;
    const normal = n.multiplyScalar(1 / len);
    const origin = pts.reduce((acc, p) => acc.add(p), new Vector3()).multiplyScalar(1 / pts.length);
    const all = [...pts];
    for (const start of face.innerLoops) {
        const ring = cycleOf(mesh, start);
        if (!ring) return null;
        all.push(...densified(mesh, ring));
    }
    for (const p of all) {
        if (Math.abs(p.clone().sub(origin).dot(normal)) > band) return null;
    }
    return { normal, origin, extent };
}

/**
 * Two points in the face's plane, a hair either side of the segment's
 * midpoint: `[left, right]` about `normal`.
 */
function sideProbes(a: Vector3, b: Vector3, normal: Vector3): [Vector3, Vector3] {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const across = normal.clone().cross(dir).normalize().multiplyScalar(len * TOLERANCES.facePlanarity);
    return [mid.clone().add(across), mid.clone().sub(across)];
}

/**
 * Even-odd containment of `p` in a flat face, over every loop as threaded
 * (curved edges densified): a wire or a bridge that a loop runs out and
 * back along cancels itself, so this reads the face's true region even
 * where a bridge is labeled as a slit and the simple outer loop is not
 * the face's outline (a known limitation).
 */
function insideFlatFace(mesh: HalfEdgeMesh, face: Face, normal: Vector3, p: Vector3): boolean | null {
    let inside = false;
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        const loop = cycleOf(mesh, start);
        if (!loop) return null;
        if (insideRing(p, densified(mesh, loop), normal)) inside = !inside;
    }
    return inside;
}

/**
 * Does a straight segment from `v1` to `v2`, both on the flat face `face`,
 * run outside the face on both of its sides? Then the segment is not a
 * chord of the face (`splitFace` would make a face over the opening it
 * crosses). `false` for a face that is not flat, a segment out of its plane,
 * or anything undecided.
 * @internal
 */
export function segmentLeavesFlatFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = TOLERANCES.facePlanarity * plane.extent;
    for (const v of [v1, v2]) {
        if (Math.abs(v.position.clone().sub(plane.origin).dot(plane.normal)) > band) return false;
    }
    const [left, right] = sideProbes(v1.position, v2.position, plane.normal);
    return insideFlatFace(mesh, face, plane.normal, left) === false
        && insideFlatFace(mesh, face, plane.normal, right) === false;
}

/**
 * The arc sibling of {@link segmentLeavesFlatFace}: does `arc`, from `v1`
 * to `v2` (both on the flat face `face`) and in its plane, run outside the
 * face, on both of its sides at its middle and at its quarters? Then it is not a chord of the
 * face: an arc of a circle drawn past the face's edge, between the two
 * points where it crosses that edge, bulges outside, and `splitFace` would
 * give the face the bulge and the bulge the face's side of the edge (a
 * face wound against the face beside it, tool soak seed 4). `false` for a
 * face that is not flat, an arc out of its plane, or anything undecided.
 * @internal
 */
export function arcLeavesFlatFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex, arc: ArcCurve): boolean {
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = TOLERANCES.facePlanarity * plane.extent;
    const mid = pointOnArc(arc, 0.5);
    for (const p of [v1.position, v2.position, mid]) {
        if (Math.abs(p.clone().sub(plane.origin).dot(plane.normal)) > band) return false;
    }
    // Probes either side of the arc's middle, as a segment's: a chord of
    // the arc's length centered there, along its tangent.
    const tangent = arcTangentAt(arc, 0.5);
    if (!(tangent.lengthSq() > 0)) return false;
    const half = tangent.normalize().multiplyScalar(arc.radius * Math.abs(arc.sweepAngle) / 2);
    const [left, right] = sideProbes(mid.clone().sub(half), mid.clone().add(half), plane.normal);
    // And outside at its quarters: an arc that only bulges out of the face
    // at its middle, running inside it elsewhere, crosses the face's edge
    // and is left to the split as before.
    return insideFlatFace(mesh, face, plane.normal, left) === false
        && insideFlatFace(mesh, face, plane.normal, right) === false
        && [0.25, 0.75].every((t) => insideFlatFace(mesh, face, plane.normal, pointOnArc(arc, t)) === false);
}

/**
 * Does a straight segment from `v1` to `v2`, both in the plane of the face
 * `face`, cross one of its loops between its ends? Then it is not a
 * chord of the face: part of it runs outside (a rail of a flat patch
 * bulging across it, a hole it passes over), and `splitFace` would wind
 * the piece between the segment and the loop backward (found by a fuzz run). A crossing is a run of the loop (curved edges densified) that
 * goes from more than the outline band (rule 8g's) on one side of the
 * segment's line to more than it on the other, at a point inside the segment by
 * more than the band from either end; a loop that touches the segment or
 * runs along it without changing side does not cross. The face is any kind
 * whose outline lies within the kernel's planarity band of one plane (a
 * patch a hair off flat folds just the same: validator rule 20 reads that
 * band too); `false` for any other, or a segment out of its plane.
 * @internal
 */
export function segmentCrossesFlatFaceLoop(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const outline = cycleOf(mesh, face.outerLoop);
    if (!outline) return false;
    const pts = densified(mesh, outline);
    const n = newell(pts);
    const extent = extentOf(pts);
    if (!(n.length() > 0) || !(extent > 0)) return false;
    const plane = { normal: n.normalize(), origin: pts.reduce((acc, p) => acc.add(p), new Vector3()).multiplyScalar(1 / pts.length) };
    const flat = planarityBand(extent, getPlanarityRel());
    for (const p of pts) if (Math.abs(p.clone().sub(plane.origin).dot(plane.normal)) > flat) return false;
    for (const v of [v1, v2]) {
        if (Math.abs(v.position.clone().sub(plane.origin).dot(plane.normal)) > flat) return false;
    }
    // In the plane, the loop's side of the line is read with the band
    // rule 8g reads the face's outline with, not the planarity band (1% of
    // the face): a corner 0.7% of the face off the line, between the
    // segment's own end and the far side of the line, was read as on it,
    // run into that end, and the crossing beside it taken for the loop
    // passing its own vertex; the split left a figure eight (fuzz hunt
    // bucket 2f372b6604).
    const band = LOOP_BOX_PAD_REL * extent;
    const a = v1.position;
    const dir = v2.position.clone().sub(a);
    const len = dir.length();
    if (!(len > 2 * band)) return false;
    dir.multiplyScalar(1 / len);
    const across = plane.normal.clone().cross(dir);
    const side = (q: Vector3): number => q.clone().sub(a).dot(across);
    const along = (q: Vector3): number => q.clone().sub(a).dot(dir);
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        const loop = cycleOf(mesh, start);
        if (!loop) return false;
        const ring = densified(mesh, loop);
        // Start the walk at a point clear of the line, so every change of
        // side is seen between two clear points.
        const k0 = ring.findIndex((q) => Math.abs(side(q)) > band);
        if (k0 < 0) continue;
        let prev = ring[k0];
        // The points on the line since `prev`: a change of side through
        // them is where they are (inside the segment: a crossing; past it:
        // none), and through an end of the segment (the loop passing its
        // own vertex) is no crossing.
        let atEnd = false;
        let onLine = false;
        let skipped = false;
        for (let i = 1; i <= ring.length; i++) {
            const q = ring[(k0 + i) % ring.length];
            const sq = side(q);
            if (Math.abs(sq) <= band) {
                const t = along(q);
                skipped = true;
                if (t > -band && t < len + band) onLine = true;
                if (Math.abs(t) <= band || Math.abs(t - len) <= band) atEnd = true;
                continue;
            }
            const sp = side(prev);
            if (Math.sign(sq) !== Math.sign(sp) && !atEnd) {
                const t = along(prev) + (along(q) - along(prev)) * (sp / (sp - sq));
                if (skipped ? onLine : t > band && t < len - band) return true;
            }
            prev = q;
            atEnd = false;
            onLine = false;
            skipped = false;
        }
    }
    return false;
}

/**
 * Does a straight segment from `v1` to `v2` lie in the flat face `face`:
 * both ends in its plane, and the face on at least one side of the
 * segment's middle? `false` for a face that is not flat, or anything
 * undecided.
 * @internal
 */
export function segmentLiesInFlatFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = TOLERANCES.facePlanarity * plane.extent;
    for (const v of [v1, v2]) {
        if (Math.abs(v.position.clone().sub(plane.origin).dot(plane.normal)) > band) return false;
    }
    const [left, right] = sideProbes(v1.position, v2.position, plane.normal);
    return insideFlatFace(mesh, face, plane.normal, left) === true
        || insideFlatFace(mesh, face, plane.normal, right) === true;
}

/**
 * The face a straight segment between two vertices of `host` should split
 * when `host` is curved and a flat face holds both vertices too (two
 * points of a cylinder's rim are on its wall and on its top): the flat
 * face the segment lies in. A straight segment between two points of a
 * curved face's boundary runs off that face, through the flat one.
 * `host` itself otherwise.
 * @internal
 */
export function flatFaceHoldingSegment(
    mesh: HalfEdgeMesh, host: Face, candidates: () => readonly Face[], v1: Vertex, v2: Vertex,
): Face {
    if (!isCurvedFaceForFanSort(host)) return host;
    return candidates().find((f) => f !== host && segmentLiesInFlatFace(mesh, f, v1, v2)) ?? host;
}

/** The run of `loop` from `from` (inclusive) round to `to` (inclusive). */
function runOf(loop: readonly HalfEdge[], from: HalfEdge, to: HalfEdge): HalfEdge[] | null {
    const i0 = loop.indexOf(from);
    const i1 = loop.indexOf(to);
    if (i0 < 0 || i1 < 0) return null;
    const out: HalfEdge[] = [];
    for (let k = i0; ; k = (k + 1) % loop.length) {
        out.push(loop[k]);
        if (k === i1) break;
        if (out.length > loop.length) return null;
    }
    return out;
}

/** No vertex visited twice. */
function vertexSimple(run: readonly HalfEdge[]): boolean {
    const seen = new Set<Vertex>();
    for (const h of run) {
        if (seen.has(h.vertex)) return false;
        seen.add(h.vertex);
    }
    return true;
}

/**
 * The plan for a straight line from `v1` to `v2` across an opening of a
 * flat face, or `null` when the line is not one (see the module comment).
 * @internal
 */
export function planHoleBridge(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HoleBridgePlan | null {
    if (v1 === v2 || !v1.halfEdge || !v2.halfEdge) return null;
    const around2 = facesAround(mesh, v2);
    const found: HoleBridgePlan[] = [];
    for (const face of facesAround(mesh, v1)) {
        if (!around2.has(face)) continue;
        // Cheap topological screen first: some loop of the face visits both.
        const loops: { index: number; edges: HalfEdge[] }[] = [];
        const outline = cycleOf(mesh, face.outerLoop);
        if (!outline) continue;
        loops.push({ index: -1, edges: outline });
        for (let i = 0; i < face.innerLoops.length; i++) {
            const ring = cycleOf(mesh, face.innerLoops[i]);
            if (!ring) return null;
            loops.push({ index: i, edges: ring });
        }
        const candidates = loops.filter((l) => l.edges.some((h) => h.vertex === v1) && l.edges.some((h) => h.vertex === v2));
        if (candidates.length === 0) continue;
        if (!segmentLeavesFlatFace(mesh, face, v1, v2)) continue;
        // Outside the face at its middle is not enough: a line that leaves
        // the opening through one of the face's loops runs on inside the
        // face, and cutting the loop at its ends would hang the rest of the
        // face off it (an outline crossing the hole it made). It is no line
        // across an opening; `makeFaceEdge` refuses it as a line crossing
        // the face's edge.
        if (segmentCrossesFlatFaceLoop(mesh, face, v1, v2)) continue;
        const plane = flatPlane(mesh, face)!;
        const [left, right] = sideProbes(v1.position, v2.position, plane.normal);
        for (const { index, edges } of candidates) {
            const otherLoopVertices = new Set<Vertex>();
            for (const l of loops) if (l.index !== index) for (const h of l.edges) otherLoopVertices.add(h.vertex);
            for (const p1 of edges.filter((h) => h.vertex === v1)) {
                for (const p2 of edges.filter((h) => h.vertex === v2)) {
                    // Cycle A: the line v1 → v2, then the loop from p2.next round to p1.
                    // Cycle B: the line v2 → v1, then the loop from p1.next round to p2.
                    const runA = runOf(edges, p2.next!, p1);
                    const runB = runOf(edges, p1.next!, p2);
                    if (!runA || !runB || runA.length + runB.length !== edges.length) continue;
                    const ringA = [v1.position, ...densified(mesh, runA)];
                    const ringB = [v2.position, ...densified(mesh, runB)];
                    const areaA = newell(ringA).dot(plane.normal);
                    const areaB = newell(ringB).dot(plane.normal);
                    // Each opening side is clockwise about the face; on the
                    // outline, the other side is the new outline (counter-
                    // clockwise).
                    const openA = areaA < 0;
                    const openB = areaB < 0;
                    if (index >= 0 ? !(openA && openB) : openA === openB) continue;
                    const sides: { run: HalfEdge[]; ring: Vector3[] }[] = [];
                    if (openA) sides.push({ run: runA, ring: ringA });
                    if (openB) sides.push({ run: runB, ring: ringB });
                    // An opening side closes off empty space with faces beyond
                    // it: a simple ring, every half-edge with a face across it,
                    // and none of them a wire of this loop (its twin on the same
                    // loop: a slit, or a bridge the loop runs out and back along).
                    // A wire hanging off the ring into the face (both halves in
                    // one run) rides along with its side; a wire whose halves the
                    // cut would separate (one in each run) means the line crosses
                    // it, and is declined.
                    const sideOk = (run: HalfEdge[], other: HalfEdge[]) => {
                        const inRun = new Set(run);
                        const otherSet = new Set(other);
                        const wires = run.filter((h) => h.twin && inRun.has(h.twin));
                        const ring = run.filter((h) => !(h.twin && inRun.has(h.twin)));
                        // A hanging wire is a dead end in the face: none of its
                        // vertices is on another loop of the face (a wire the
                        // legacy draw threaded from the outline to a ring is not).
                        if (wires.some((h) => otherLoopVertices.has(h.vertex) || otherLoopVertices.has(h.twin!.vertex))) {
                            return false;
                        }
                        return vertexSimple(ring)
                            && ring.every((h) => h.twin?.face && !otherSet.has(h.twin));
                    };
                    if (!sides.every(({ run }) => sideOk(run, run === runA ? runB : runA))) continue;
                    // On the outline, the part closed off lies inside what stays
                    // the outline (a wire threaded into the wrong face's loop can
                    // otherwise make the two cycles look like an outline and a
                    // hole beside it).
                    // Every corner of it off the outline lies inside, clear
                    // of the outline's edges: one lying on an edge (a corner
                    // moved onto the face's far side) would leave a hole
                    // touching the outline at a point that is no vertex of
                    // it (fuzz hunt bucket eadf787efa). The face is not
                    // divided there; the line goes on to the other paths.
                    if (index < 0) {
                        const kept = openA ? ringB : ringA;
                        const keptVertices = new Set((openA ? runB : runA).map((h) => h.vertex));
                        const probes = (openA ? runA : runB).filter((h) => h.vertex !== v1 && h.vertex !== v2 && !keptVertices.has(h.vertex));
                        const clear = TOLERANCES.facePlanarity * plane.extent;
                        if (probes.length === 0 || !probes.every((h) => insideRing(h.vertex.position, kept, plane.normal)
                            && ringDistance(h.vertex.position, kept) > clear)) continue;
                    }
                    // A hair either side of the line lies in an opening side,
                    // or (on the outline) outside the new outline.
                    const inOpening = (p: Vector3) => sides.some(({ ring }) => insideRing(p, ring, plane.normal));
                    const outsideKept = (p: Vector3) => {
                        if (index >= 0) return false;
                        const kept = openA ? ringB : ringA;
                        return !insideRing(p, kept, plane.normal);
                    };
                    if (!(inOpening(left) || outsideKept(left)) || !(inOpening(right) || outsideKept(right))) continue;
                    found.push({ face, loopIndex: index, arrivalAt1: p1, arrivalAt2: p2 });
                }
            }
        }
    }
    // More than one way of cutting the loop can qualify when an end is
    // visited twice by it (a mouth joined to the outline at that corner):
    // each leaves one side of the line in the outline and closes the other
    // off as a hole, and every one that passes the checks above describes
    // the same face. Take the first, in loop order.
    if (found.length === 0) return null;
    // The opening must be empty: a line lying inside another face the two
    // ends share (a pane in the hole) is a chord of that face.
    const plan = found[0];
    for (const other of facesAround(mesh, v1)) {
        if (other === plan.face || !around2.has(other)) continue;
        const otherPlane = flatPlane(mesh, other);
        if (otherPlane) {
            const [l, r] = sideProbes(v1.position, v2.position, otherPlane.normal);
            if (insideFlatFace(mesh, other, otherPlane.normal, l) !== false
                || insideFlatFace(mesh, other, otherPlane.normal, r) !== false) return null;
            continue;
        }
        const mid = v1.position.clone().add(v2.position).multiplyScalar(0.5);
        if (pointInFaceTrimmedTriState(mesh, mid, other) !== 'outside') return null;
    }
    return plan;
}

/**
 * Name each hole of `face` by a half-edge arriving at a vertex its outline
 * does not pass through, where it has one. The validator's containment
 * check (rule 8d) samples an inner loop's first vertex; a hole that shares
 * the line across an opening with the outline also shares its two ends.
 */
function nameHolesOffOutline(mesh: HalfEdgeMesh, face: Face): void {
    const outline = cycleOf(mesh, face.outerLoop);
    if (!outline) return;
    const onOutline = new Set(outline.map((h) => h.vertex));
    face.innerLoops = face.innerLoops.map((start) => {
        if (!onOutline.has(start.vertex)) return start;
        return cycleOf(mesh, start)?.find((h) => !onOutline.has(h.vertex)) ?? start;
    });
}

/**
 * Splice a straight edge from `v1` to `v2` into the planned loop, cutting it
 * in two (see the module comment). Returns the half-edge from `v1` to `v2`.
 * @internal
 */
export function bridgeHole(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, plan: HoleBridgePlan): HalfEdge {
    const { face, loopIndex, arrivalAt1, arrivalAt2 } = plan;
    const plane = flatPlane(mesh, face);
    const leave1 = arrivalAt1.next!;
    const leave2 = arrivalAt2.next!;
    const { h1, h2 } = mesh.createHalfEdgePair(v1, v2);
    // Cycle A: v1 → v2 along the line, then the loop from v2 round to v1.
    arrivalAt1.next = h1;
    h1.prev = arrivalAt1;
    h1.next = leave2;
    leave2.prev = h1;
    // Cycle B: v2 → v1 along the line, then the loop from v1 round to v2.
    arrivalAt2.next = h2;
    h2.prev = arrivalAt2;
    h2.next = leave1;
    leave1.prev = h2;
    writeRingFromThreading([arrivalAt1, h1, arrivalAt2, h2]); // ADR-109: the ring follows the threading
    h1.face = face;
    h2.face = face;
    if (loopIndex >= 0) {
        face.innerLoops[loopIndex] = h1;
        face.innerLoops.push(h2);
    } else {
        // The counter-clockwise cycle stays the outline.
        const area = (h: HalfEdge) => newell(densified(mesh, cycleOf(mesh, h)!)).dot(plane!.normal);
        const [kept, opening] = area(h1) > 0 ? [h1, h2] : [h2, h1];
        face.outerLoop = kept;
        face.innerLoops.push(opening);
        nameHolesOffOutline(mesh, face);
        if (face.surface.kind === 'planar' || face.surface.kind === 'ruled') {
            face.surface = makeQuadRuledSurface(mesh.getFaceEdges(face, 'outer'));
        }
    }
    face.isSimpleCache = null;
    return h1;
}

/**
 * The two loops of `face` that `he` and its twin lie on, when they lie on two
 * DIFFERENT loops of it (`-1` is the outline): the edge a line across an
 * opening made. Erasing it joins the two loops back into one.
 * @internal
 */
export function bridgedHoleLoops(mesh: HalfEdgeMesh, face: Face, he: HalfEdge): [number, number] | null {
    const twin = he.twin;
    if (!twin || he.face !== face || twin.face !== face) return null;
    let a: number | null = null;
    let b: number | null = null;
    const starts: [number, HalfEdge | null][] = [[-1, face.outerLoop], ...face.innerLoops.map((h, i): [number, HalfEdge] => [i, h])];
    for (const [i, start] of starts) {
        const loop = cycleOf(mesh, start);
        if (!loop) return null;
        if (loop.includes(he)) a = i;
        if (loop.includes(twin)) b = i;
    }
    return a !== null && b !== null && a !== b ? [a, b] : null;
}

/**
 * Join the two loops `bridgedHoleLoops` found, taking out `he` and its twin's
 * places in them (the caller deletes the pair). The joined loop is the
 * outline if either was; otherwise one inner loop.
 * @internal
 */
export function unbridgeLoops(mesh: HalfEdgeMesh, face: Face, he: HalfEdge, loops: [number, number]): void {
    const twin = he.twin!;
    // A detached wire next to the line in the ring at either end is not
    // rewritten from the threading (as in `killEdge`).
    releaseFromRing(he);
    releaseFromRing(twin);
    const keep = he.next!;
    const p = he.prev!;
    const s = twin.next!;
    p.next = s;
    s.prev = p;
    const q = twin.prev!;
    q.next = keep;
    keep.prev = q;
    writeRingFromThreading([p, q]); // ADR-109: the ring follows the threading
    const inner = face.innerLoops.filter((_, i) => i !== loops[0] && i !== loops[1]);
    if (loops.includes(-1)) {
        face.outerLoop = keep;
        face.innerLoops = inner;
        nameHolesOffOutline(mesh, face);
    } else {
        face.innerLoops = [...inner, keep];
    }
    face.isSimpleCache = null;
}

/**
 * Where a line inside a flat face, joining an opening divided by
 * {@link bridgeHole} to another loop of the face, goes: the face, the two
 * loops (`-1` is the outline) and the arrival on each that the line is
 * spliced after.
 * @internal
 */
export interface LoopJoinPlan {
    face: Face;
    loop1: number;
    loop2: number;
    arrivalAt1: HalfEdge;
    arrivalAt2: HalfEdge;
}

/** Is `dir` strictly inside the face's corner at the vertex `arrival` arrives at, about `normal`? */
function inCorner(arrival: HalfEdge, dir: Vector3, normal: Vector3): boolean {
    const v = arrival.vertex.position;
    const leave = arrival.next!.vertex.position.clone().sub(v);
    const back = arrival.twin!.vertex.position.clone().sub(v);
    // The face lies to the left of its half-edges: its corner sweeps
    // counter-clockwise about `normal` from the leaving edge round to the
    // arriving one (reversed).
    const angle = (from: Vector3, to: Vector3) => {
        const a = Math.atan2(from.clone().cross(to).dot(normal), from.dot(to));
        return a <= 0 ? a + 2 * Math.PI : a;
    };
    const sweep = angle(leave, back);
    const at = angle(leave, dir);
    return at > 0 && at < sweep && at < 2 * Math.PI;
}

/**
 * The plan for a straight line inside a flat face from `v1` to `v2` that
 * joins two loops of it, at least one of them part of an opening divided by
 * {@link bridgeHole} (a hole that shares an edge with another loop of the
 * face). `null` otherwise: an ordinary line from the outline to a hole's
 * ring keeps the draw path it has always had.
 *
 * Why it is needed: at a vertex of the line across an opening the face has
 * two corners, one on each side of that line, and both reach over the face
 * around it (see the module comment: the line sits in the face's sector).
 * The legacy draw path and the ADR-080 cluster sync cannot place a new edge
 * at such a vertex; this joins it to the first loop whose corner holds the
 * line, which gives the same face either way.
 * @internal
 */
export function planLoopJoin(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): LoopJoinPlan | null {
    if (v1 === v2 || !v1.halfEdge || !v2.halfEdge) return null;
    const around2 = facesAround(mesh, v2);
    for (const face of facesAround(mesh, v1)) {
        if (!around2.has(face) || face.innerLoops.length === 0) continue;
        const loops: { index: number; edges: HalfEdge[] }[] = [];
        const outline = cycleOf(mesh, face.outerLoop);
        if (!outline) continue;
        loops.push({ index: -1, edges: outline });
        for (let i = 0; i < face.innerLoops.length; i++) {
            const ring = cycleOf(mesh, face.innerLoops[i]);
            if (!ring) return null;
            loops.push({ index: i, edges: ring });
        }
        const loopOf = new Map<HalfEdge, number>();
        for (const l of loops) for (const h of l.edges) loopOf.set(h, l.index);
        const divided = new Set<number>();
        for (const l of loops) {
            for (const h of l.edges) {
                const other = h.twin ? loopOf.get(h.twin) : undefined;
                if (other !== undefined && other !== l.index) {
                    divided.add(l.index);
                    divided.add(other);
                }
            }
        }
        if (divided.size === 0) continue;
        const ends1 = loops.filter((l) => l.edges.some((h) => h.vertex === v1));
        const ends2 = loops.filter((l) => l.edges.some((h) => h.vertex === v2));
        if (!ends1.some((l) => divided.has(l.index)) && !ends2.some((l) => divided.has(l.index))) continue;
        const plane = flatPlane(mesh, face);
        if (!plane) continue;
        const [left, right] = sideProbes(v1.position, v2.position, plane.normal);
        if (insideFlatFace(mesh, face, plane.normal, left) !== true
            || insideFlatFace(mesh, face, plane.normal, right) !== true) continue;
        const d12 = v2.position.clone().sub(v1.position);
        const d21 = d12.clone().negate();
        for (const l1 of ends1) {
            for (const l2 of ends2) {
                if (l1.index === l2.index) continue;
                const p1s = l1.edges.filter((h) => h.vertex === v1 && inCorner(h, d12, plane.normal));
                const p2s = l2.edges.filter((h) => h.vertex === v2 && inCorner(h, d21, plane.normal));
                if (p1s.length !== 1 || p2s.length !== 1) continue;
                return { face, loop1: l1.index, loop2: l2.index, arrivalAt1: p1s[0], arrivalAt2: p2s[0] };
            }
        }
    }
    return null;
}

/**
 * Add a straight edge from `v1` to `v2` joining the two planned loops. ADR-109
 * phase 4: it is a wire lying in the face (a bridge), in the vertex rings
 * and in no face loop, so it goes into each end's ring in the planned
 * corner of the face (between the arrival's twin and the loop's way out of
 * that corner) and the face's loops are untouched; the Euler count skips
 * the loop it joins to the other (`FaceRegion.effectiveHoleCount`), as it
 * counted the two as one while the line was threaded. Returns the
 * half-edge from `v1` to `v2`.
 * @internal
 */
export function joinLoops(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, plan: LoopJoinPlan): HalfEdge {
    const { face, arrivalAt1, arrivalAt2 } = plan;
    const { h1, h2 } = mesh.createHalfEdgePair(v1, v2);
    const t1 = arrivalAt1.twin!;
    const t2 = arrivalAt2.twin!;
    h1.rotationNext = t1.rotationNext;
    t1.rotationNext = h1;
    h2.rotationNext = t2.rotationNext;
    t2.rotationNext = h2;
    face.isSimpleCache = null;
    return h1;
}

/**
 * The flat face that has two corners at `v` because a line drawn across one
 * of its openings ends there (an edge at `v` whose halves are on two
 * different loops of the face), or `null`. At such a vertex the line sits
 * in the face's sector of the rotation although it points into the
 * opening, so the fan sort cannot place a new edge there (see the module
 * comment); new edges at it go through {@link planDividedVertexWire} or
 * are refused.
 * @internal
 */
export function dividedFaceAt(mesh: HalfEdgeMesh, v: Vertex): Face | null {
    for (const face of facesAround(mesh, v)) {
        if (face.innerLoops.length === 0) continue;
        const start = v.halfEdge;
        if (!start) return null;
        let h: HalfEdge = start;
        let steps = 0;
        const maxSteps = mesh.halfEdges.size + 1;
        do {
            if (h.face === face && h.twin?.face === face && bridgedHoleLoops(mesh, face, h)) return face;
            const next: HalfEdge | null | undefined = ringNext(h);
            if (!next) break;
            h = next;
            if (++steps > maxSteps) break;
        } while (h !== start);
    }
    return null;
}

/**
 * Where a straight wire from a divided vertex `v` (see {@link dividedFaceAt})
 * to a vertex `w` inside the face goes: the loop half-edge arriving at `v`
 * whose corner of the face holds the wire. `w` is free, or the end of loose
 * wires only ({@link isLooseWireEnd}). `null` otherwise, or when the wire
 * does not run into the face from `v`.
 * @internal
 */
export function planDividedVertexWire(mesh: HalfEdgeMesh, v: Vertex, w: Vertex, face: Face): HalfEdge | null {
    if (!isLooseWireEnd(mesh, w, v)) return null;
    const plane = flatPlane(mesh, face);
    if (!plane) return null;
    const band = TOLERANCES.facePlanarity * plane.extent;
    if (Math.abs(w.position.clone().sub(plane.origin).dot(plane.normal)) > band) return null;
    const [left, right] = sideProbes(v.position, w.position, plane.normal);
    if (insideFlatFace(mesh, face, plane.normal, left) !== true
        || insideFlatFace(mesh, face, plane.normal, right) !== true) return null;
    const dir = w.position.clone().sub(v.position);
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        const loop = cycleOf(mesh, start);
        if (!loop) return null;
        const at = loop.find((h) => h.vertex === v && inCorner(h, dir, plane.normal));
        if (at) return at;
    }
    return null;
}

/**
 * Does a straight wire from a divided vertex `v` (see {@link dividedFaceAt})
 * to a vertex `w` lie in no face? It does when it leaves every face at `v`
 * (up into space, or down into the tunnel the opening leads into), or lies
 * in the face's plane in the opening the line across it divided (outside
 * the face on both of its sides). `w` is free, or the end of loose wires
 * only ({@link isLooseWireEnd}): a line drawn in the opening, or one the
 * new wire crosses there. Such a wire is held detached, in both rings and
 * in no loop.
 * @internal
 */
export function dividedVertexWireInNoFace(mesh: HalfEdgeMesh, v: Vertex, w: Vertex, face: Face): boolean {
    if (!isLooseWireEnd(mesh, w, v)) return false;
    if (leavesEveryFaceAt(mesh, v, w, facesAround(mesh, v))) return true;
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = TOLERANCES.facePlanarity * plane.extent;
    if (Math.abs(w.position.clone().sub(plane.origin).dot(plane.normal)) > band) return false;
    const [left, right] = sideProbes(v.position, w.position, plane.normal);
    return insideFlatFace(mesh, face, plane.normal, left) === false
        && insideFlatFace(mesh, face, plane.normal, right) === false;
}

/**
 * Add a wire from `v` to the free vertex `w`, lying in the face's corner
 * after `arrival`: ADR-109 phase 4, a wire drawn in a face is in the vertex
 * rings and in no face loop, so it goes into `v`'s ring between
 * `arrival.twin` and the loop's way out of that corner (`arrival.next`),
 * which is that corner's sector, and the face's loops are untouched. The
 * fan sort is not asked: it cannot tell the face's two corners at `v`
 * apart (see the module comment). Returns the half-edge from `v` to `w`.
 * @internal
 */
export function threadDividedVertexWire(mesh: HalfEdgeMesh, v: Vertex, w: Vertex, arrival: HalfEdge): HalfEdge {
    const face = arrival.face!;
    const out = arrival.twin!;
    const { h1, h2 } = mesh.createHalfEdgePair(v, w);
    h1.rotationNext = out.rotationNext;
    out.rotationNext = h1;
    if (w.halfEdge) {
        // The end of loose wires: the ring at `w` holds wires only, so the
        // sort places the new one among them.
        linkEdgePairAtVertex(mesh, w, h2, h1, true);
    } else {
        h2.rotationNext = h2;
        w.halfEdge = h2;
    }
    face.isSimpleCache = null;
    return h1;
}

/**
 * Is `w` free, or an end of loose wires only? Loose: every edge reachable
 * from `w` along edges is a wire (no face on either side), and none reaches
 * `v` or a vertex with a face. A wire from `v` to such a `w` closes no loop,
 * so it divides no face and needs no face found: it can be placed at `v` by
 * the corner that holds it, and at `w` by the sort.
 * @internal
 */
export function isLooseWireEnd(mesh: HalfEdgeMesh, w: Vertex, v: Vertex): boolean {
    if (!w.halfEdge) return true;
    const bound = mesh.loopWalkBound();
    const seen = new Set<Vertex>([w]);
    const stack: Vertex[] = [w];
    while (stack.length > 0) {
        const u = stack.pop()!;
        if (u === v) return false;
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(u, bound, 'isLooseWireEnd');
        } catch {
            return false;
        }
        for (const e of ring) {
            if (e.face || e.twin?.face || !e.twin) return false;
            if (!seen.has(e.vertex)) {
                if (seen.size > bound) return false;
                seen.add(e.vertex);
                stack.push(e.vertex);
            }
        }
    }
    return true;
}
