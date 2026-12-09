/**
 * ADR-108 D8 (ruling 1(b)), Layer 4 — joining what an operation brought
 * together, on commit.
 *
 * The drawing tools join what they draw to what is there as they draw it
 * (`makeFaceEdgeWithCrossings` splits every edge a line crosses, the
 * snapping welds a click onto a vertex or an edge). Move, Rotate,
 * Scale, Offset and the copy arrays only move vertices, so a wire they
 * bring across another wire, or onto another vertex, used to stay apart
 * from it. On commit (`CommitImprint.ts` runs this first):
 *
 * - **A wire crossing a wire** (K1, `intersectCurves`): both are split at
 *   the crossing and the two new vertices are welded into one. A wire
 *   ending on the middle of another is the same with one end.
 * - **A wire crossing a flat face's edge, lying in that face's plane**:
 *   the edge is split there and the wire welded to it, so the wire lies in
 *   the face (ADR-109: detached in its sector), or divides it where it
 *   runs right across. A wire crossing an edge out of the face's plane is
 *   not joined to it (it only touches the face's boundary).
 * - **Coincident vertices** (within the weld tolerance): a vertex the
 *   operation made or moved that lands on another vertex is welded to it,
 *   when one of the two carries only wires (and both carry an edge: a
 *   plotted point on its own is left where it is).
 * - **Faces brought onto faces** (`FaceWeld.ts`, after the above): a
 *   corner of a face on a corner of another face, or on an edge of one,
 *   is welded to it (two open fans in one ring); two edges of faces that
 *   now run side by side are made one edge. Closed solids' corners and
 *   edges are not (ADR-110 ruling 5); a sheet's edge on a solid's edge is
 *   joined as a new use later, by the commit imprint's ADR-110 phase 4
 *   landing.
 *
 * A weld moves every wire of the vertex that goes onto the vertex that
 * stays, through the same edge makers a drawing tool uses (so a wire that
 * now closes a loop makes the face drawing it would make). The pass is
 * all or nothing: if any edge maker refuses (the non-manifold sanitizer),
 * the mesh is put back as it was before the pass and the caller notes it.
 *
 * Two edges are joined only when one of them is a wire; two faces' edges
 * meeting are the compositor's (solids) or the face imprint's (sheets).
 * @internal
 */
import { addedSince, markPresence, type PresenceMark } from './PresenceMark';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { intersectCurves } from '../math/CurveIntersection';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { flatFaceNormal } from './FaceRegion';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { pointOnFreeformEdgeInterior } from './CurvedEdgeOps';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { hasFaceWelds, weldFaces } from './FaceWeld';
import { CHECK_LOCAL_READS, halfEdgesNearBox, verticesNearBox } from './LocalReach';
import { makeBezierEdgeWithCrossings } from './BezierCrossings';
import { beginArrangementFill, drawIntoFill, finishArrangementFill, type ArrangementFill } from './FaceDetection';
import { linkEdgePairAtVertex } from './VertexFanSort';

/**
 * What {@link joinAtCommit} did.
 * @internal
 */
export interface JoinReport {
    /** Edges split at a crossing or under a vertex. */
    splits: number;
    /** Vertices welded into another. */
    welds: number;
    /** Edges of two faces made one edge (`FaceWeld.ts`). */
    merges: number;
    /** One-face sheets turned over to share an edge they met (`FaceWeld.ts`). */
    flips: number;
    /** The pass was refused by an edge maker and undone. */
    undone: boolean;
}

/**
 * What the operation made or moved, resolved on the mesh.
 * @internal
 */
export interface JoinSubject {
    /** One half of each subject wire. */
    wires: readonly HalfEdge[];
    faces: readonly Face[];
    /** Vertices the operation made or moved. */
    vertices: ReadonlySet<Vertex>;
}

const isWire = (h: HalfEdge): boolean => !h.face && !h.twin?.face;
const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/** Curve kinds a join reads (a trim or a surface intersection lies on its faces already). */
const joinable = (h: HalfEdge): boolean => h.curve.type !== 'surface-trim' && h.curve.type !== 'surface-intersection';

/** Every vertex of `v`'s ring is a detached wire (or `v` has no edge). */
function wireOnly(mesh: HalfEdgeMesh, v: Vertex): boolean {
    if (!v.halfEdge) return true;
    try {
        return collectVertexRing(v, mesh.loopWalkBound(), 'commitJoin').every(isDetachedWire);
    } catch {
        return false;
    }
}

/** Loop half-edges of a face, outer then inner. */
function loopEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out = mesh.getFaceHalfEdges(face, 'outer');
    for (let i = 0; i < face.innerLoops.length; i++) out.push(...mesh.getFaceHalfEdges(face, i));
    return out;
}

/** An axis-aligned box round an edge (curved edges sampled, padded by a step). */
function edgeBox(mesh: HalfEdgeMesh, h: HalfEdge): { lo: number[]; hi: number[] } {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const add = (p: Vector3): void => {
        const c = [p.x, p.y, p.z];
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], c[i]); hi[i] = Math.max(hi[i], c[i]); }
    };
    if (h.curve.type === 'line') {
        add(h.vertex.position); add(originOf(h).position);
        return { lo, hi };
    }
    const pts = sampleHalfEdgeUniform(h, 17, mesh);
    let step = 0;
    for (let i = 0; i < pts.length; i++) {
        add(pts[i]);
        if (i > 0) step = Math.max(step, pts[i].distanceTo(pts[i - 1]));
    }
    for (let i = 0; i < 3; i++) { lo[i] -= step; hi[i] += step; }
    return { lo, hi };
}

function boxesMeet(a: { lo: number[]; hi: number[] }, b: { lo: number[]; hi: number[] }, pad: number): boolean {
    for (let i = 0; i < 3; i++) if (a.lo[i] > b.hi[i] + pad || b.lo[i] > a.hi[i] + pad) return false;
    return true;
}

/** Does wire `w` lie in the plane of a flat face on either side of edge `e`? */
function wireInPlaneOfEdgeFace(mesh: HalfEdgeMesh, w: HalfEdge, e: HalfEdge): boolean {
    const pts = sampleHalfEdgeUniform(w, 9, mesh);
    for (const f of [e.face, e.twin?.face]) {
        if (!f) continue;
        const n = flatFaceNormal(mesh, f);
        if (!n) continue;
        const o = e.vertex.position;
        const band = planarityBand(scaleFor([...pts, o, originOf(e).position]), getPlanarityRel());
        if (pts.every((p) => Math.abs(p.clone().sub(o).dot(n)) <= band)) return true;
    }
    return false;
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

interface Crossing {
    p: Vector3;
    a: HalfEdge;
    b: HalfEdge;
}

/** The pairs (subject edge, other edge) to test, at least one a wire. */
function pairsOf(mesh: HalfEdgeMesh, s: JoinSubject, everyEdge = false): Array<[HalfEdge, HalfEdge]> {
    const tol = activeWeldTolerance();
    const subjectEdges: HalfEdge[] = [];
    const inSubject = new Set<HalfEdge>();
    const addSubject = (h: HalfEdge): void => {
        if (!h.twin || inSubject.has(h) || inSubject.has(h.twin) || !joinable(h)) return;
        inSubject.add(h); inSubject.add(h.twin);
        subjectEdges.push(h);
    };
    for (const w of s.wires) addSubject(w);
    for (const f of s.faces) for (const h of loopEdges(mesh, f)) addSubject(h);
    if (subjectEdges.length === 0) return [];
    const boxes = new Map<HalfEdge, { lo: number[]; hi: number[] }>();
    const boxOf = (h: HalfEdge) => {
        let b = boxes.get(h);
        if (!b) { b = edgeBox(mesh, h); boxes.set(h, b); }
        return b;
    };
    // The other edges: those the index places near the subject's edges
    // (`LocalReach`), which holds every edge a subject edge can cross
    // (a crossing lies within the weld of both), or every edge when the
    // index cannot say. A pair the index leaves out has boxes that meet
    // and no crossing, so `crossingsOf` reads the same.
    const others: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    const near = everyEdge ? null : edgesNearBoxes(mesh, subjectEdges.map(boxOf), tol);
    for (const h of near ?? mesh.halfEdges.values()) {
        if (!h.twin || seen.has(h) || inSubject.has(h) || !joinable(h)) continue;
        seen.add(h.twin);
        others.push(h);
    }
    const out: Array<[HalfEdge, HalfEdge]> = [];
    for (const a of subjectEdges) {
        for (const b of others) {
            if (!isWire(a) && !isWire(b)) continue;
            if (!boxesMeet(boxOf(a), boxOf(b), tol)) continue;
            out.push([a, b]);
        }
    }
    return out;
}

/** The half-edges the index places near any of `boxes` grown by twice `tol`, in the mesh's order; `null` when it cannot say. */
function edgesNearBoxes(mesh: HalfEdgeMesh, boxes: ReadonlyArray<{ lo: number[]; hi: number[] }>, tol: number): HalfEdge[] | null {
    if (boxes.length === 0) return [];
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const b of boxes) {
        lo.min(new Vector3(b.lo[0], b.lo[1], b.lo[2]));
        hi.max(new Vector3(b.hi[0], b.hi[1], b.hi[2]));
    }
    const pad = 2 * tol;
    return halfEdgesNearBox(mesh, lo.subScalar(pad), hi.addScalar(pad));
}

/** Where the subject's edges cross other edges, with the wire-in-plane rule for a face edge. */
function crossingsOf(mesh: HalfEdgeMesh, s: JoinSubject): Crossing[] {
    const out = crossingsAmong(mesh, pairsOf(mesh, s));
    if (CHECK_LOCAL_READS) {
        const want = crossingsAmong(mesh, pairsOf(mesh, s, true));
        if (want.length !== out.length || want.some((c, i) => c.a !== out[i].a || c.b !== out[i].b || !c.p.equals(out[i].p))) {
            throw new Error('CommitJoin: the crossings read near the subject differ from those of every edge');
        }
    }
    return out;
}

function crossingsAmong(mesh: HalfEdgeMesh, pairs: Array<[HalfEdge, HalfEdge]>): Crossing[] {
    const tol = activeWeldTolerance();
    const out: Crossing[] = [];
    for (const [a, b] of pairs) {
        if (isWire(a) !== isWire(b)) {
            const w = isWire(a) ? a : b, e = isWire(a) ? b : a;
            if (!wireInPlaneOfEdgeFace(mesh, w, e)) continue;
        }
        const r = intersectCurves(
            { curve: a.curve, start: originOf(a).position, end: a.vertex.position },
            { curve: b.curve, start: originOf(b).position, end: b.vertex.position },
            { tol, hostOf: (id) => mesh.faces.get(id) ?? null },
        );
        if (r.kind !== 'ok') continue;
        for (const c of r.crossings) {
            if (c.tangent) continue;
            const shared = [a.vertex, originOf(a)].find((v) => (v === b.vertex || v === originOf(b)) && v.position.distanceTo(c.point) <= tol);
            if (shared) continue;
            out.push({ p: c.point.clone(), a, b });
        }
    }
    return out;
}

/** The vertices the index places within twice `tol` of the box round `subject`; `null` when it cannot say. */
function verticesNearSubject(mesh: HalfEdgeMesh, subject: ReadonlySet<Vertex>, tol: number): Vertex[] | null {
    if (subject.size === 0) return [];
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of subject) { lo.min(v.position); hi.max(v.position); }
    const pad = 2 * tol * Math.max(1, lo.length(), hi.length());
    return verticesNearBox(mesh, lo.subScalar(pad), hi.addScalar(pad));
}

/** Pairs of coincident vertices: a subject vertex and another, one of them carrying only wires. */
function coincidencesOf(mesh: HalfEdgeMesh, s: JoinSubject, skip: ReadonlySet<Vertex> = new Set()): Array<[Vertex, Vertex]> {
    const tol = activeWeldTolerance();
    const subject = new Set<Vertex>(s.vertices);
    for (const w of s.wires) { subject.add(w.vertex); subject.add(originOf(w)); }
    const out: Array<[Vertex, Vertex]> = [];
    const taken = new Set<Vertex>(skip);
    // A pair needs a wire-only end with an edge. When no vertex outside
    // the subject is one, only a wire-only subject vertex can pair, and
    // the others need no query: a cut through a solid makes thousands of
    // subject vertices, each query of a small part's index (cells of at
    // least 1) returning the whole part.
    // Only the vertices a query below can return matter: those the index
    // places near the subject (`LocalReach`); every vertex when it cannot
    // say. The answer only spares queries, so a superset is enough.
    let otherWireEnd = false;
    for (const u of verticesNearSubject(mesh, subject, tol) ?? mesh.vertices.values()) {
        if (u.halfEdge && !subject.has(u) && wireOnly(mesh, u)) { otherWireEnd = true; break; }
    }
    for (const v of subject) {
        if (mesh.vertices.get(v.id) !== v || taken.has(v) || !v.halfEdge) continue;
        if (!otherWireEnd && !wireOnly(mesh, v)) continue;
        for (const c of mesh.spatialIndex.query(v.position, tol)) {
            if (c.type !== 'vertex') continue;
            const u = mesh.vertices.get(c.id);
            if (!u || u === v || subject.has(u) || taken.has(u)) continue;
            if (u.position.distanceTo(v.position) > tol || mesh.findHalfEdge(v, u)) continue;
            // A vertex with no edge (a plotted point) has nothing to join.
            if (!v.halfEdge || !u.halfEdge) continue;
            if (!wireOnly(mesh, v) && !wireOnly(mesh, u)) continue;
            out.push([v, u]);
            taken.add(v); taken.add(u);
            break;
        }
    }
    return out;
}

/**
 * Whether {@link joinAtCommit} would change anything: a crossing, or a
 * coincident pair it would weld. Cheap: bounds first, K1 only for pairs
 * whose bounds meet.
 * @internal
 */
export function hasJoins(mesh: HalfEdgeMesh, s: JoinSubject): boolean {
    return coincidencesOf(mesh, s).length > 0 || crossingsOf(mesh, s).length > 0 || hasFaceWelds(mesh, s);
}

/**
 * A new edge `a → b` carrying `curve`, through the maker a drawing tool
 * would use. A Bézier goes through `makeBezierEdgeWithCrossings` (ADR-108
 * K7): brought onto two corners of a face, it splits the face's edges where
 * it crosses them and divides the face where it runs inside it. A loop the
 * edge closes is filled from the arrangement (ADR-080 W23).
 */
function reconnect(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, curve: EdgeCurve, fill: ArrangementFill | null): void {
    const draw = (make: () => HalfEdge[], curved: boolean) => { if (fill) drawIntoFill(fill, make, curved); else make(); };
    switch (curve.type) {
        case 'line': draw(() => [mesh.makeFaceEdge(a, b)], false); return;
        case 'arc': draw(() => [mesh.makeArcEdge(a, b, curve)], true); return;
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
        case 'bezier-general':
        case 'rational-bezier-general':
            draw(() => makeBezierEdgeWithCrossings(mesh, a, b, curve), true);
            return;
        default: {
            const { h1, h2 } = mesh.createHalfEdgePair(a, b, curve);
            linkEdgePairAtVertex(mesh, a, h1, h2, true);
            linkEdgePairAtVertex(mesh, b, h2, h1, true);
        }
    }
}

/**
 * Weld `gone` (a vertex carrying only wires) into `keep`: each of its wires
 * is made again from `keep`. A wire that would join `keep` to itself, or
 * repeat a straight edge already there, is dropped. Throws what an edge
 * maker throws.
 */
function weld(mesh: HalfEdgeMesh, gone: Vertex, keep: Vertex, fill: ArrangementFill | null): boolean {
    let ring: HalfEdge[];
    try { ring = gone.halfEdge ? collectVertexRing(gone, mesh.loopWalkBound(), 'commitJoin') : []; } catch { return false; }
    if (!ring.every(isDetachedWire) || ring.some((h) => h.vertex === gone)) return false;
    const plan = ring.map((h) => ({ far: h.vertex, curve: h.curve }));
    // A straight wire that would leave `keep` along a straight edge already
    // leaving it (a copy of an edge laid beside it, its end on the edge's
    // end) would overlap that edge: two edges one way out of a vertex,
    // which no order round the vertex can hold. Left apart.
    if (overlapsEdgeAt(mesh, keep, plan)) return false;
    mesh.deleteEntities(new Set([gone.id]));
    for (const { far, curve } of plan) {
        if (far === keep) continue;
        const existing = mesh.findHalfEdge(keep, far);
        if (existing && existing.curve.type === 'line' && curve.type === 'line') continue;
        reconnect(mesh, keep, far, curve, fill);
    }
    return true;
}

/**
 * A face round one of `at` (or `at`'s edges' far ends) one of whose loops
 * does not close on its own half-edges, or `null`.
 */
function faceThreadedThroughAnother(mesh: HalfEdgeMesh, at: ReadonlySet<Vertex>): Face | null {
    const bound = mesh.loopWalkBound();
    const faces = new Set<Face>();
    const corners = new Set<Vertex>();
    for (const v of at) {
        if (mesh.vertices.get(v.id) !== v || !v.halfEdge) continue;
        corners.add(v);
        for (const h of collectVertexRing(v, bound, 'commitJoin')) corners.add(h.vertex);
    }
    for (const v of corners) {
        for (const h of collectVertexRing(v, bound, 'commitJoin')) {
            if (h.face) faces.add(h.face);
            if (h.twin?.face) faces.add(h.twin.face);
        }
    }
    for (const f of faces) {
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            if (!root) continue;
            let h: HalfEdge | null = root;
            let k = 0;
            do {
                if (!h || h.face !== f || ++k > bound) return f;
                h = h.next;
            } while (h !== root);
        }
    }
    return null;
}

/** Whether a straight edge `keep → far` of `plan` would run along a straight edge already at `keep` (other than to `far` itself). */
function overlapsEdgeAt(mesh: HalfEdgeMesh, keep: Vertex, plan: ReadonlyArray<{ far: Vertex; curve: EdgeCurve }>): boolean {
    if (!keep.halfEdge) return false;
    let ring: HalfEdge[];
    try { ring = collectVertexRing(keep, mesh.loopWalkBound(), 'commitJoin'); } catch { return false; }
    const o = keep.position;
    for (const { far, curve } of plan) {
        if (curve.type !== 'line' || far === keep) continue;
        const d = far.position.clone().sub(o).normalize();
        for (const h of ring) {
            if (h.curve.type !== 'line' || h.vertex === far) continue;
            const e = h.vertex.position.clone().sub(o).normalize();
            if (d.dot(e) > 0 && d.clone().cross(e).length() <= TOLERANCES.sinThetaDegeneracy) return true;
        }
    }
    return false;
}

/** Rounds of {@link joinAtCommit} at most (each joins at least one crossing or pair). */
const MAX_ROUNDS = 256;

/** Half-edges made between two snapshots of the mesh's half-edge ids. */
function madeSince(mesh: HalfEdgeMesh, before: PresenceMark): HalfEdge[] {
    try {
        return addedSince(mesh, 'halfEdges', before);
    } finally {
        before.release();
    }
}

/**
 * Join what the operation brought together (see the module header).
 * Changes the mesh; all or nothing. One crossing (or coincident pair) per
 * round, then the crossings are found again on the mesh as it now is, so
 * an edge split or welded in one round is read whole in the next.
 * @internal
 */
export function joinAtCommit(mesh: HalfEdgeMesh, s: JoinSubject): JoinReport {
    const report: JoinReport = { splits: 0, welds: 0, merges: 0, flips: 0, undone: false };
    if (!hasJoins(mesh, s)) return report;
    const tol = activeWeldTolerance();
    const snapshot = mesh.toJSON();
    // The subject as it is split and welded: its wires' half-edges (both
    // halves), its faces, its vertices.
    const wires = new Set<HalfEdge>();
    for (const w of s.wires) { wires.add(w); if (w.twin) wires.add(w.twin); }
    const vertices = new Set<Vertex>(s.vertices);
    for (const w of s.wires) { vertices.add(w.vertex); vertices.add(originOf(w)); }
    const current = (): JoinSubject => {
        const ws: HalfEdge[] = [];
        for (const h of wires) if (mesh.halfEdges.get(h.id) === h && isWire(h) && !ws.includes(h.twin!)) ws.push(h);
        return {
            wires: ws,
            faces: s.faces.filter((f) => mesh.faces.get(f.id) === f),
            vertices: new Set([...vertices].filter((v) => mesh.vertices.get(v.id) === v)),
        };
    };
    /** The vertex of `h` at `p`: an end within `tol`, else `h` split there. */
    const vertexOn = (h: HalfEdge, p: Vector3): Vertex | null => {
        for (const v of [originOf(h), h.vertex]) if (v.position.distanceTo(p) <= tol) return v;
        if (!onInterior(mesh, h, p, tol)) return null;
        const inSubject = wires.has(h);
        const ids = markPresence(mesh, 'halfEdges');
        let m: Vertex;
        try {
            m = mesh.splitEdge(h, p.clone());
        } catch (e) {
            ids.release();
            throw e;
        }
        report.splits++;
        if (inSubject) {
            for (const e of madeSince(mesh, ids)) wires.add(e);
            vertices.add(m);
        } else ids.release();
        return m;
    };
    /** Weld, carrying the subject over to the edges the weld makes again. */
    const weldTracked = (gone: Vertex, keep: Vertex): boolean => {
        const subjectSide = vertices.has(gone);
        const ids = markPresence(mesh, 'halfEdges');
        let welded: boolean;
        try {
            welded = weld(mesh, gone, keep, fill);
        } catch (e) {
            ids.release();
            throw e;
        }
        if (!welded) {
            ids.release();
            return false;
        }
        report.welds++;
        weldedAt.add(keep);
        if (subjectSide) {
            for (const e of madeSince(mesh, ids)) if (isWire(e)) wires.add(e);
            vertices.add(keep);
        } else ids.release();
        return true;
    };
    // ADR-080 W23: the loops the welds close are filled from the
    // arrangement once every weld is made (a loop closed by one weld may
    // still hold a vertex the next one takes).
    const fill = beginArrangementFill();
    const unweldable = new Set<Vertex>();
    // The vertices a weld re-made edges at, checked once all is joined.
    const weldedAt = new Set<Vertex>();
    try {
        for (let round = 0; round < MAX_ROUNDS; round++) {
            const sub = current();
            const [c] = crossingsOf(mesh, sub);
            if (c) {
                const va = vertexOn(c.a, c.p);
                const vb = vertexOn(c.b, c.p);
                if (!va || !vb || va === vb) break;
                // The vertex that carries only wires goes; the other stays
                // (the other edge's, when both do).
                const done = wireOnly(mesh, vb) ? weldTracked(vb, va) : wireOnly(mesh, va) ? weldTracked(va, vb) : false;
                if (!done) break;
                continue;
            }
            const [pair] = coincidencesOf(mesh, sub, unweldable);
            if (!pair) break;
            const [v, u] = pair;
            // The operation's vertex lands on the one that was there.
            const done = wireOnly(mesh, v) ? weldTracked(v, u) : weldTracked(u, v);
            if (!done) { unweldable.add(v); unweldable.add(u); }
        }
        if (fill) finishArrangementFill(mesh, fill);
        // Faces brought onto faces: corners, corners on edges, edges on
        // edges (`FaceWeld.ts`).
        const faces = weldFaces(mesh, current(), (v) => { vertices.add(v); });
        report.splits += faces.splits;
        report.welds += faces.welds;
        report.merges = faces.merges;
        report.flips = faces.flips;
        // A wire made again from `keep` that the edge maker threaded into a
        // face it does not bound (a chord of a floor from a corner a sheet
        // passes through, which also lies in the sheet) winds one face's
        // loop through the other's: the join is not made.
        const stray = faceThreadedThroughAnother(mesh, weldedAt);
        if (stray) throw new Error(`commitJoin: face ${stray.id}'s loop runs through another face's half-edges after a weld`);
    } catch (e) {
        mesh.fromJSON(snapshot);
        report.splits = 0;
        report.welds = 0;
        report.merges = 0;
        report.flips = 0;
        report.undone = true;
        if (!(e instanceof Error)) throw e;
    }
    return report;
}
