/**
 * ADR-108 D8, Layer 4 — faces an operation brought together are welded,
 * on commit (`CommitJoin.joinAtCommit` runs this after the wire joins).
 *
 * A Move, Rotate, Scale or copy that brings a corner of one face onto a
 * corner of another face, onto an edge of another face, or an edge onto
 * an edge (within the weld band, `activeWeldTolerance`), leaves them
 * sharing vertices and edges, in the same command:
 *
 * - **A corner onto a corner.** The two vertices become one. Each was
 *   the corner of an open fan (its faces turn less than a full turn
 *   round it, so its ring has one gap, ADR-109), and the fan that goes
 *   is put in the gap of the fan that stays: one ring, two fans, each
 *   gap now between them. Two sheets meeting at one point are a pinch;
 *   the stored ring holds it.
 * - **A corner onto an edge.** The edge is split under the corner, then
 *   as above.
 * - **An edge onto an edge.** With both ends welded, the two edges run
 *   side by side across one gap at each end. They become one edge (one
 *   use, ADR-110 D1): each face keeps its own half, the two free halves
 *   go. Two sheets brought edge to edge are one sheet with a fold or a
 *   seam there; a lid brought onto an open box closes it.
 *
 * A half-edge pair can hold two faces only when they run opposite ways
 * along it. A one-face sheet whose every coincident edge runs the wrong
 * way is turned over first (`reverseFaceWinding`), as a face drawn
 * against an edge takes the edge's free half; otherwise the corners of
 * such an edge are left apart.
 *
 * Not welded, and left coincident as before:
 * - a corner of a closed fan (a closed solid's corner, a vertex inside a
 *   sheet): there is no gap to put the other fan in. Two closed solids
 *   touching only at a corner stay apart (ADR-110 ruling 5);
 * - a corner with a wire in its gap, and a vertex whose edge stores a
 *   radial ring (ADR-110);
 * - an edge of a closed solid or between two faces of a sheet: a face
 *   joining it would be a third face on the edge, which the commit
 *   imprint's ADR-110 phase 4 landing (`CommitImprint.landSheetEdges`)
 *   joins as a new use after this pass;
 * - two vertices of one face (the face would visit the point twice);
 * - two faces that would fold onto each other along the edge.
 *
 * Only vertices on one mesh are welded: geometry in two Contexts is two
 * meshes (ADR-090 composites the solids live; Solidify and the Bake tools
 * join them).
 *
 * Lazy: reached through `CommitImprint.ts`.
 * @internal
 */
import { noteVertexMerged } from './FaceLineage';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { activeWeldTolerance } from './Cutter';
import { collectVertexRing, detachWire, removeFromRing, ringPredecessor, threadVertexFromRing, VertexRingCorruption } from './VertexRing';
import { relinkVertexRotation } from './VertexFanSort';
import { TOLERANCES } from '../math/KernelTolerances';
import { flatFaceNormal } from './FaceRegion';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { pointOnFreeformEdgeInterior } from './CurvedEdgeOps';
import { relativeCoincidenceTolerance, scaleFor, magnitudeFor } from '../math/ScaleRelativeTolerance';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { isSurfaceBorne } from './CurveCarrier';

/**
 * What {@link weldFaces} did.
 * @internal
 */
export interface FaceWeldReport {
    /** Edges split under a corner. */
    splits: number;
    /** Vertices welded into another. */
    welds: number;
    /** Edge pairs made one edge. */
    merges: number;
    /** One-face sheets turned over to run against the edge they meet. */
    flips: number;
}

/**
 * What the operation made or moved, resolved on the mesh.
 * @internal
 */
export interface FaceWeldSubject {
    faces: readonly Face[];
    /** Vertices the operation made or moved. */
    vertices: ReadonlySet<Vertex>;
}

const SITE = 'faceWeld';

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/** Curve kinds whose ends a weld can bring onto the vertex that stays. */
function weldableCurve(c: EdgeCurve): boolean {
    return c.type === 'line' || c.type === 'arc' || c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic'
        || c.type === 'bezier-general' || c.type === 'rational-bezier-general';
}

/** Kinds that lie on a surface already (a trim, an intersection curve): never joined. */
function onSurfaceCurve(c: EdgeCurve): boolean {
    return isSurfaceBorne(c);
}

/** A boundary edge: a face on exactly one side. */
const isBoundary = (h: HalfEdge): boolean => !!h.twin && (!!h.face !== !!h.twin.face);

/** A wire: no face on either half. */
const isWire = (h: HalfEdge): boolean => !h.face && !h.twin?.face;

/**
 * The ring of `v` cut at its one gap: `main` runs from the edge after the
 * gap round to the edge before it, so the sector after its last entry is
 * the gap. `null` when the ring has no face, more than one gap, a wire in
 * its gap, a stored radial ring, a corrupt ring, or a curve that lies on a
 * surface.
 */
function openFan(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] | null {
    const fan = openFanWithGapWires(mesh, v);
    return fan && fan.gapWires.length === 0 ? fan.main : null;
}

/**
 * {@link openFan}, taking wires that lie in the gap too: `main` is the
 * ring cut at the gap without them, `gapWires` the wires in the gap (in
 * ring order). Every other wire must lie in a face's sector.
 */
function openFanWithGapWires(mesh: HalfEdgeMesh, v: Vertex): { main: HalfEdge[]; gapWires: HalfEdge[] } | null {
    if (!v.halfEdge) return null;
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(v, mesh.loopWalkBound(), SITE);
    } catch (e) {
        if (e instanceof VertexRingCorruption) return null;
        throw e;
    }
    const n = ring.length;
    if (n < 2) return null;
    // A detached wire (no face either side) lies in a face's sector: the
    // face edges before and after it bound the same face. One lying in
    // the gap is returned apart; one between two faces leaves the corner
    // unwelded.
    let gap = -1;
    for (let i = 0; i < n; i++) {
        const h = ring[i];
        if (h.radialNext || h.twin?.radialNext || onSurfaceCurve(h.curve)) return null;
        if (isWire(h)) continue;
        // The sector after ring[i] is ring[i].twin.face.
        if (h.twin!.face) continue;
        if (gap >= 0) return null;
        gap = i;
    }
    if (gap < 0) return null;
    // One sector without a face, and it is bounded by two faces' edges.
    let a = (gap + 1) % n;
    const gapWires: HalfEdge[] = [];
    while (isWire(ring[a])) { gapWires.push(ring[a]); a = (a + 1) % n; }
    const after = ring[a];
    if (!ring[gap].face || after.face) return null;
    for (let i = 0; i < n; i++) {
        if (!isWire(ring[i]) || gapWires.includes(ring[i])) continue;
        let p = (i + n - 1) % n;
        while (isWire(ring[p])) p = (p + n - 1) % n;
        let q = (i + 1) % n;
        while (isWire(ring[q])) q = (q + 1) % n;
        if (!ring[p].twin!.face || ring[p].twin!.face !== ring[q].face) return null;
    }
    const main: HalfEdge[] = [];
    for (let k = 1; k <= n; k++) {
        const h = ring[(gap + k) % n];
        if (!gapWires.includes(h)) main.push(h);
    }
    return { main, gapWires };
}

/** Faces around `v`, read off its ring. */
function facesAt(ring: readonly HalfEdge[]): Set<Face> {
    const out = new Set<Face>();
    for (const h of ring) {
        if (h.face) out.add(h.face);
        if (h.twin?.face) out.add(h.twin.face);
    }
    return out;
}

/** Is `p` on the interior of `h` (not at its ends), within `tol`? */
function onInterior(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3, tol: number): boolean {
    const a = originOf(h).position, b = h.vertex.position;
    if (a.distanceTo(p) <= tol || b.distanceTo(p) <= tol) return false;
    const c = h.curve;
    if (c.type === 'line') {
        const ab = b.clone().sub(a);
        const len = ab.lengthSq();
        if (!(len > 0)) return false;
        const t = p.clone().sub(a).dot(ab) / len;
        if (!(t > 0 && t < 1)) return false;
        return p.distanceTo(ab.multiplyScalar(t).add(a)) <= tol;
    }
    if (c.type === 'arc') return nearestPointOnArc(c, p).distance <= tol;
    if (c.type === 'ellipse') return nearestPointOnEllipse(c, p).distance <= tol;
    const hit = pointOnFreeformEdgeInterior(h, p, tol, mesh);
    return !!hit && hit.distance <= tol;
}

/** Do `a` and `b` (same two ends) run along one curve, within `tol`? */
function sameCurve(mesh: HalfEdgeMesh, a: HalfEdge, b: HalfEdge, tol: number): boolean {
    if (a.curve.type === 'line' && b.curve.type === 'line') return true;
    if (a.curve.type === 'line' || b.curve.type === 'line') {
        // A line and a curve between the same ends coincide only when the
        // curve is straight: test the curve's samples against the line.
        const curved = a.curve.type === 'line' ? b : a;
        const line = curved === a ? b : a;
        const pts = sampleHalfEdgeUniform(curved, 9, mesh);
        return pts.slice(1, -1).every((p) => onInterior(mesh, line, p, tol));
    }
    const pts = sampleHalfEdgeUniform(a, 9, mesh);
    return pts.slice(1, -1).every((p) => onInterior(mesh, b, p, tol));
}

/** The direction a face's interior leaves edge `h` (on its loop), at the edge's middle. `null` for a curved face. */
function inward(mesh: HalfEdgeMesh, h: HalfEdge): Vector3 | null {
    if (!h.face) return null;
    const n = flatFaceNormal(mesh, h.face);
    if (!n) return null;
    const pts = sampleHalfEdgeUniform(h, 3, mesh);
    const d = pts[2].clone().sub(pts[0]);
    if (!(d.lengthSq() > 0)) return null;
    return n.clone().cross(d.normalize());
}

/**
 * Would the faces of `k` and `g` (each a face's half of one edge, or of
 * two coincident edges) lie on one side of it, in one plane: one folded
 * onto the other? The inward direction does not depend on which way a
 * face is wound.
 */
function foldsOnto(mesh: HalfEdgeMesh, k: HalfEdge, g: HalfEdge): boolean {
    const a = inward(mesh, k), b = inward(mesh, g);
    if (!a || !b) return false;
    return a.dot(b) > 1 - TOLERANCES.tangentParallelism;
}

/**
 * The coincident boundary-edge pairs at `v` and `u` (same far end, one
 * curve), each as [edge at `v`, edge at `u`], and whether each runs the
 * right way for one pair of half-edges (the faces on halves running
 * opposite ways).
 */
function coincidentEdges(
    mesh: HalfEdgeMesh, v: Vertex, vRing: readonly HalfEdge[], u: Vertex, uRing: readonly HalfEdge[], tol: number,
): Array<{ a: HalfEdge; b: HalfEdge; consistent: boolean; folds: boolean }> {
    const out: Array<{ a: HalfEdge; b: HalfEdge; consistent: boolean; folds: boolean }> = [];
    for (const a of vRing) {
        if (!isBoundary(a)) continue;
        for (const b of uRing) {
            if (!isBoundary(b)) continue;
            if (a.vertex.position.distanceTo(b.vertex.position) > tol) continue;
            if (a.vertex === u || b.vertex === v) continue;
            if (!sameCurve(mesh, a, b, tol)) continue;
            // `a` and `b` both leave the welded point: one pair of halves
            // when exactly one of them carries its face on that half.
            out.push({
                a, b,
                consistent: !!a.face !== !!b.face,
                folds: foldsOnto(mesh, a.face ? a : a.twin!, b.face ? b : b.twin!),
            });
        }
    }
    return out;
}

/**
 * Bring the ends of `gone`'s Bézier edges onto `keep`; an arc whose end
 * moved is re-fitted by the curve reconciler at the command boundary.
 */
function snapCurveEnds(ring: readonly HalfEdge[], gone: Vertex, keep: Vertex, tol: number): void {
    for (const h of ring) {
        const c = h.curve;
        if (c.type !== 'bezier-cubic' && c.type !== 'rational-bezier-cubic'
            && c.type !== 'bezier-general' && c.type !== 'rational-bezier-general') continue;
        for (const e of [c.controls[0], c.controls[c.controls.length - 1]]) {
            if (e.distanceTo(gone.position) <= 2 * tol) e.copy(keep.position);
        }
    }
}

/**
 * Weld `gone` into `keep`: the ring of `gone` goes into the gap of
 * `keep`'s. `goneRing` and `keepRing` are their rings cut at the gap
 * ({@link openFan}).
 */
function spliceFans(mesh: HalfEdgeMesh, gone: Vertex, keep: Vertex, goneRing: HalfEdge[], keepRing: HalfEdge[]): void {
    snapCurveEnds(goneRing, gone, keep, activeWeldTolerance());
    for (const h of goneRing) h.twin!.vertex = keep;
    const merged = [...keepRing, ...goneRing];
    for (let i = 0; i < merged.length; i++) merged[i].rotationNext = merged[(i + 1) % merged.length];
    threadVertexFromRing(keep, mesh.loopWalkBound(), SITE);
    mesh.spatialIndex.remove(gone.id);
    mesh.vertices.delete(gone.id);
    noteVertexMerged(gone, keep);
    gone.halfEdge = null;
    for (const h of goneRing) {
        for (const x of [h, h.twin!]) {
            const start = x.twin!.vertex.position;
            mesh.spatialIndex.update({ id: x.id, position: start, type: 'edge', start, end: x.vertex.position });
        }
    }
    for (const f of facesAt(goneRing)) {
        invalidateFaceSimpleCache(mesh, f);
        mesh.reindexFace(f);
    }
}

/**
 * Make `e1` and `e2` (two edges leaving one vertex for one vertex, side by
 * side across the gap after `e1`) one edge: `e1` (its face on this half)
 * and `e2.twin` (its face on that half) become twins; the free halves go.
 */
function mergeEdges(mesh: HalfEdgeMesh, e1: HalfEdge, e2: HalfEdge): void {
    const p = originOf(e1), x = e1.vertex;
    const a = e1.twin!; // free, x → p
    const g = e2.twin!; // face, x → p
    // Side by side in one ring, the dead half is dropped from it; in two
    // fans of a vertex (ADR-110 D4), they are spliced into one there.
    for (const [keep, dead] of [[e1, e2], [g, a]] as const) {
        const before = ringPredecessor(dead, mesh.loopWalkBound());
        const after = keep.rotationNext;
        keep.rotationNext = dead.rotationNext === dead ? after : dead.rotationNext;
        if (before && before !== keep && before !== dead) before.rotationNext = after === dead ? keep.rotationNext : after;
    }
    e1.twin = g;
    g.twin = e1;
    g.curve = e1.curve;
    if (e1.isSoft) g.isSoft = true; else g.isSoft = undefined;
    if (p.halfEdge === e2) p.halfEdge = e1;
    if (x.halfEdge === a) x.halfEdge = g;
    for (const dead of [e2, a]) {
        dead.next = null; dead.prev = null; dead.twin = null; dead.rotationNext = null;
        mesh.spatialIndex.remove(dead.id);
        mesh.halfEdges.delete(dead.id);
    }
    // (From the kept halves: at a vertex with several fans, the one the
    // splice joined.)
    threadVertexFromRing(p, mesh.loopWalkBound(), SITE, e1);
    threadVertexFromRing(x, mesh.loopWalkBound(), SITE, g);
    for (const f of [e1.face, g.face]) if (f) invalidateFaceSimpleCache(mesh, f);
}

/**
 * Merge every pair of edges at `v` that the welds left side by side
 * across a gap at both ends, one curve, faces on opposite halves.
 */
/**
 * ADR-110 phase 4 — the sheet edge `c` (its face on `c`, its twin free),
 * welded onto the free side `f` of another sheet's edge between the same
 * two vertices, running the same way: one edge, `c` and `f.twin` its
 * halves. `false`, nothing changed, when they do not match so.
 * @internal
 */
export function fuseOntoFreeSide(mesh: HalfEdgeMesh, c: HalfEdge, f: HalfEdge): boolean {
    if (!c.face || !c.twin || c.twin.face || f.face || !f.twin?.face || c === f) return false;
    if (originOf(c) !== originOf(f) || c.vertex !== f.vertex || c.face === f.twin.face) return false;
    // In one ring at an end, they must be side by side there (a splice of
    // one ring with itself would cut it in two).
    for (const [k, d] of [[c, f], [f.twin, c.twin]] as const) {
        if (k.rotationNext !== d && inRing(k, d)) return false;
    }
    mergeEdges(mesh, c, f);
    return true;
}

/** Is `d` in the `rotationNext` cycle of `k`? */
function inRing(k: HalfEdge, d: HalfEdge): boolean {
    let x = k.rotationNext;
    for (let n = 0; x && x !== k && n < 1 << 20; n++, x = x.rotationNext) if (x === d) return true;
    return false;
}

function mergeAt(mesh: HalfEdgeMesh, v: Vertex, tol: number): number {
    let merged = 0;
    for (let guard = 0; guard < 64; guard++) {
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(v, mesh.loopWalkBound(), SITE);
        } catch (e) {
            if (e instanceof VertexRingCorruption) return merged;
            throw e;
        }
        const pair = ring.map((e1) => [e1, e1.rotationNext!] as const).find(([e1, e2]) =>
            e1 !== e2 && e1.vertex === e2.vertex && e1.vertex !== v
            && !!e1.face && !e1.twin!.face && !e2.face && !!e2.twin!.face
            && e1.face !== e2.twin!.face
            && e2.twin!.rotationNext === e1.twin
            && !onSurfaceCurve(e1.curve) && !onSurfaceCurve(e2.curve)
            && sameCurve(mesh, e1, e2, tol)
            && !foldsOnto(mesh, e1, e2.twin!));
        if (!pair) return merged;
        mergeEdges(mesh, pair[0], pair[1]);
        merged++;
    }
    return merged;
}

interface Candidates {
    /** [subject vertex, other vertex], both open corners. */
    pairs: Array<[Vertex, Vertex]>;
    /** A corner on the interior of a boundary edge: [corner, edge]. */
    onEdges: Array<[Vertex, HalfEdge]>;
}

/** The subject's vertices: the operation's own, and every corner of its faces. */
function subjectVertices(mesh: HalfEdgeMesh, s: FaceWeldSubject): Set<Vertex> {
    const out = new Set<Vertex>();
    for (const v of s.vertices) if (mesh.vertices.get(v.id) === v) out.add(v);
    for (const f of s.faces) {
        if (mesh.faces.get(f.id) !== f) continue;
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) out.add(h.vertex);
        for (let i = 0; i < f.innerLoops.length; i++) for (const h of mesh.getFaceHalfEdges(f, i)) out.add(h.vertex);
    }
    return out;
}

/** Boundary edges round `v` (both halves), for "is this corner on an edge". */
function candidates(mesh: HalfEdgeMesh, s: FaceWeldSubject, first: boolean, skip: ReadonlySet<Vertex>, gapWires = false): Candidates {
    const tol = activeWeldTolerance();
    const out: Candidates = { pairs: [], onEdges: [] };
    const subject = subjectVertices(mesh, s);
    const fans = new Map<Vertex, HalfEdge[] | null>();
    const fanOf = (v: Vertex): HalfEdge[] | null => {
        if (!fans.has(v)) fans.set(v, openFan(mesh, v));
        return fans.get(v)!;
    };
    const taken = new Set<Vertex>(skip);
    // A corner on a corner.
    for (const v of subject) {
        if (taken.has(v)) continue;
        const vRing = fanOf(v);
        if (!vRing) continue;
        for (const c of mesh.spatialIndex.query(v.position, tol)) {
            if (c.type !== 'vertex') continue;
            const u = mesh.vertices.get(c.id);
            // Two of the subject's own corners may meet too: the copies of
            // an array, placed side by side by one operation.
            if (!u || u === v || taken.has(u)) continue;
            if (u.position.distanceTo(v.position) > tol || mesh.findHalfEdge(v, u)) continue;
            const uRing = gapWires ? openFanWithGapWires(mesh, u)?.main ?? null : fanOf(u);
            if (!uRing) continue;
            const fv = facesAt(vRing);
            if ([...facesAt(uRing)].some((f) => fv.has(f))) continue;
            out.pairs.push([v, u]);
            taken.add(v); taken.add(u);
            if (first) return out;
            break;
        }
    }
    // A corner on an edge: the subject's corners on others' edges, and
    // others' corners on the subject's edges.
    const subjectEdges = new Set<HalfEdge>();
    for (const v of subject) {
        const ring = fanOf(v);
        if (ring) for (const h of ring) if (isBoundary(h)) { subjectEdges.add(h); subjectEdges.add(h.twin!); }
    }
    for (const f of s.faces) {
        if (mesh.faces.get(f.id) !== f) continue;
        for (const h of mesh.getFaceHalfEdges(f, 'outer')) if (isBoundary(h)) { subjectEdges.add(h); subjectEdges.add(h.twin!); }
    }
    const seenEdge = new Set<HalfEdge>();
    const tryCorner = (v: Vertex, h: HalfEdge): boolean => {
        if (taken.has(v) || h.vertex === v || originOf(h) === v) return false;
        if (!isBoundary(h) || onSurfaceCurve(h.curve)) return false;
        const vRing = fanOf(v);
        if (!vRing) return false;
        const fv = facesAt(vRing);
        if ((h.face && fv.has(h.face)) || (h.twin!.face && fv.has(h.twin!.face))) return false;
        if (!onInterior(mesh, h, v.position, tol)) return false;
        out.onEdges.push([v, h]);
        taken.add(v);
        return true;
    };
    for (const v of subject) {
        if (taken.has(v) || !fanOf(v)) continue;
        for (const c of mesh.spatialIndex.query(v.position, tol)) {
            if (c.type !== 'edge') continue;
            const h = mesh.halfEdges.get(c.id);
            if (!h || seenEdge.has(h)) continue;
            if (tryCorner(v, h)) {
                seenEdge.add(h); seenEdge.add(h.twin!);
                if (first) return out;
                break;
            }
        }
    }
    const done = new Set<HalfEdge>();
    for (const h of subjectEdges) {
        if (done.has(h) || seenEdge.has(h)) continue;
        done.add(h); done.add(h.twin!);
        const pts = h.curve.type === 'line'
            ? [originOf(h).position, h.vertex.position]
            : sampleHalfEdgeUniform(h, 17, mesh);
        const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        let step = 0;
        for (let i = 0; i < pts.length; i++) {
            lo.min(pts[i]); hi.max(pts[i]);
            if (i > 0) step = Math.max(step, pts[i].distanceTo(pts[i - 1]));
        }
        const pad = tol + (h.curve.type === 'line' ? 0 : step);
        lo.subScalar(pad); hi.addScalar(pad);
        for (const c of mesh.spatialIndex.queryBox(lo, hi)) {
            if (c.type !== 'vertex') continue;
            const u = mesh.vertices.get(c.id);
            if (!u) continue;
            if (tryCorner(u, h)) {
                seenEdge.add(h); seenEdge.add(h.twin!);
                if (first) return out;
                break;
            }
        }
    }
    return out;
}

/**
 * Whether {@link weldFaces} would change anything.
 * @internal
 */
export function hasFaceWelds(mesh: HalfEdgeMesh, s: FaceWeldSubject): boolean {
    const c = candidates(mesh, s, true, new Set());
    return c.pairs.length > 0 || c.onEdges.length > 0;
}

/** Rounds at most (each splits or welds at least once). */
const MAX_ROUNDS = 256;

/**
 * Weld what the operation brought together (see the module header).
 * Changes the mesh; throws what `splitEdge` throws (the caller puts the
 * mesh back). `track(v)` is told of each vertex that joins the subject
 * (a split of one of its edges, a vertex it was welded into).
 *
 * With `gapWires`, a corner of another face with wires in its gap is
 * welded too (a wire drawn out of a solid's corner into space, where a
 * hinge turn takes the face away): the wires leave its ring while the
 * welds and merges run, and go back in once they are done, detached and
 * placed by the vertex sort.
 * @internal
 */
export function weldFaces(
    mesh: HalfEdgeMesh,
    s: FaceWeldSubject,
    track: (v: Vertex) => void = () => {},
    { gapWires = false }: { gapWires?: boolean } = {},
): FaceWeldReport {
    const parked: HalfEdge[] = [];
    try {
        return weldRounds(mesh, s, track, gapWires ? parked : null);
    } finally {
        if (parked.length > 0) unparkWires(mesh, parked);
    }
}

/**
 * The rounds of {@link weldFaces}. `parked` is where a corner's gap
 * wires go when it is welded, or `null` to leave such corners apart.
 */
function weldRounds(mesh: HalfEdgeMesh, s: FaceWeldSubject, track: (v: Vertex) => void, parked: HalfEdge[] | null): FaceWeldReport {
    const report: FaceWeldReport = { splits: 0, welds: 0, merges: 0, flips: 0 };
    const tol = activeWeldTolerance();
    const subject: FaceWeldSubject = { faces: s.faces, vertices: new Set(s.vertices) };
    const addSubject = (v: Vertex): void => { (subject.vertices as Set<Vertex>).add(v); track(v); };
    const skip = new Set<Vertex>();
    const flipped = new Set<Face>();
    for (let round = 0; round < MAX_ROUNDS; round++) {
        const c = candidates(mesh, subject, true, skip, parked !== null);
        const [onEdge] = c.onEdges;
        const [pair] = c.pairs;
        if (pair) {
            const [v, u] = pair;
            const uFan = openFanWithGapWires(mesh, u)!;
            const vRing = openFan(mesh, v)!, uRing = uFan.main;
            const edges = coincidentEdges(mesh, v, vRing, u, uRing, tol);
            // Two faces lying on each other along an edge overlap: that
            // is the coplanar imprint's (ADR-108 D3), not a weld.
            if (edges.some((e) => e.folds)) { skip.add(v); skip.add(u); continue; }
            const wrong = edges.filter((e) => !e.consistent);
            if (wrong.length > 0) {
                // Turn a one-face sheet over when every edge it meets here
                // runs the wrong way; else leave the two corners apart.
                const face = wrong.length === edges.length ? oneFaceSheetOf(mesh, wrong[0].a) : null;
                if (face && !flipped.has(face) && turnOver(mesh, face)) {
                    flipped.add(face);
                    report.flips++;
                    continue;
                }
                skip.add(v); skip.add(u);
                continue;
            }
            if (!curvesFollow(vRing, v, u)) { skip.add(v); skip.add(u); continue; }
            if (uFan.gapWires.length > 0) parkWires(u, uFan.gapWires, uRing, parked!);
            spliceFans(mesh, v, u, vRing, uRing);
            report.welds++;
            addSubject(u);
            report.merges += mergeAt(mesh, u, tol);
            continue;
        }
        if (onEdge) {
            const [v, h] = onEdge;
            const inSubjectEdge = !subjectVertices(mesh, subject).has(v);
            const m = mesh.splitEdge(h, v.position.clone());
            report.splits++;
            if (inSubjectEdge) addSubject(m);
            continue;
        }
        break;
    }
    return report;
}

/**
 * Take `wires` (in the gap of `v`, whose ring without them is `main`) out
 * of its ring until {@link unparkWires}: the welds and merges at `v` then
 * see an open fan with nothing in its gap.
 */
function parkWires(v: Vertex, wires: readonly HalfEdge[], main: readonly HalfEdge[], parked: HalfEdge[]): void {
    for (const w of wires) {
        removeFromRing(w);
        parked.push(w);
    }
    if (v.halfEdge && wires.includes(v.halfEdge)) v.halfEdge = main[0];
}

/**
 * Put each parked wire back in the ring at its origin, detached (it
 * leaves the corner into no face), and sort each such ring again.
 */
function unparkWires(mesh: HalfEdgeMesh, parked: readonly HalfEdge[]): void {
    const bound = mesh.loopWalkBound();
    const at = new Set<Vertex>();
    for (const w of parked) {
        const v = originOf(w);
        if (mesh.halfEdges.get(w.id) !== w || mesh.vertices.get(v.id) !== v || !v.halfEdge) continue;
        w.rotationNext = v.halfEdge.rotationNext;
        v.halfEdge.rotationNext = w;
        // Its threading at `v` is stale: the ring there was written
        // without it. Detach it, which threads both its ends again.
        // (A write of its own threading, not a walk round a vertex.)
        const back = w.twin!;
        w.prev = null;
        back.next = null;
        detachWire(w, bound, SITE);
        at.add(v);
    }
    for (const v of at) relinkVertexRotation(mesh, v);
}

/**
 * Weld the open corner `v` onto the edge of `h`, which runs through it (a
 * sheet standing across another's outline): `h` is split under `v` and
 * the split vertex goes into `v`'s gap. `false`, and nothing changed,
 * when `v` is not an open fan or `h` is not one face's free edge.
 * @internal
 */
export function weldCornerOntoEdge(mesh: HalfEdgeMesh, v: Vertex, h: HalfEdge): boolean {
    const keep = openFan(mesh, v);
    // Split, `h` is an open fan at the split vertex: one face, no radial ring.
    if (!keep || !isBoundary(h) || h.radialNext || h.twin!.radialNext || onSurfaceCurve(h.curve)) return false;
    const m = mesh.splitEdge(h, v.position.clone());
    const gone = openFan(mesh, m);
    if (!gone || !curvesFollow(gone, m, v)) return false;
    spliceFans(mesh, m, v, gone, keep);
    return true;
}

/**
 * Weld the open corner `gone` into the open corner `keep` at the same
 * point: `gone`'s fan goes into `keep`'s gap. `false`, and nothing
 * changed, when either is not an open fan.
 * @internal
 */
export function weldOpenCorners(mesh: HalfEdgeMesh, gone: Vertex, keep: Vertex): boolean {
    if (gone === keep) return false;
    const g = openFan(mesh, gone), k = openFan(mesh, keep);
    if (!g || !k || !curvesFollow(g, gone, keep)) return false;
    spliceFans(mesh, gone, keep, g, k);
    return true;
}

/** Can every curve at `gone` be brought onto `keep`? Exactly coincident points bring any curve. */
function curvesFollow(ring: readonly HalfEdge[], gone: Vertex, keep: Vertex): boolean {
    const d = gone.position.distanceTo(keep.position);
    if (d <= relativeCoincidenceTolerance(scaleFor([gone.position, keep.position]), magnitudeFor([gone.position, keep.position]))) return true;
    return ring.every((h) => weldableCurve(h.curve));
}

/**
 * The face of `h`'s edge when it is a sheet of that one face, touching no
 * other face: every loop edge free on its other side, and no other face
 * (a pinch welded earlier) at any of its corners.
 */
function oneFaceSheetOf(mesh: HalfEdgeMesh, h: HalfEdge): Face | null {
    const f = h.face ?? h.twin?.face ?? null;
    if (!f) return null;
    const loops = [mesh.getFaceHalfEdges(f, 'outer')];
    for (let i = 0; i < f.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(f, i));
    for (const loop of loops) {
        for (const e of loop) {
            if (e.twin?.face) return null;
            let ring: HalfEdge[];
            try {
                ring = collectVertexRing(e.vertex, mesh.loopWalkBound(), SITE);
            } catch (err) {
                if (err instanceof VertexRingCorruption) return null;
                throw err;
            }
            for (const g of facesAt(ring)) if (g !== f) return null;
        }
    }
    return f;
}

function turnOver(mesh: HalfEdgeMesh, face: Face): boolean {
    try {
        mesh.reverseFaceWinding(face);
        return true;
    } catch {
        return false;
    }
}
