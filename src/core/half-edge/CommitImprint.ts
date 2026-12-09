/**
 * ADR-108 D8 (ruling 1(b)), Layer 4 — imprint on commit.
 *
 * An ordinary operation leaves its result in the mesh of the Context it
 * was made in. When that result is open geometry (a wire, or a face whose
 * shell is not closed) and it crosses other geometry of the same mesh,
 * the crossing becomes topology as the operation commits:
 *
 * - **A wire through a face** (K2): the wire is split where it pierces
 *   the face, so a vertex of the wire lies on the face
 *   (`imprintWirePierces`). Both ways round: a new or moved wire against
 *   every face, and a new or moved face against every wire.
 * - **An open face across another face** (K3, then K7): both faces are
 *   cut along every curve where they meet, each curve kept in its exact
 *   form (`intersectAndImprint`). The other face may be a solid's: a sheet
 *   against a solid's face is cut, and so is the solid's face.
 * - **An open face lying inside a flat open face of its plane**, its
 *   outline crossing nothing (a circle drawn round a rectangle): it is
 *   that face's hole, bounded by its own edges (`nestSheet`), not by a
 *   copy of its outline.
 * - **An open face's edge lying on another face** (ADR-110 phase 4):
 *   along an edge with two faces, it becomes a new use of that edge;
 *   across a flat face from one point of its outline to another, the face
 *   is divided along it and the edge so made takes it
 *   (`landSheetEdges`). This includes a face the open face meets at a
 *   corner (a fin whose top edge lies across the top face of the box it
 *   stands in). An edge that stops inside a face is left: a line stopping
 *   in a face is held as a free edge lying on it, which the edge is.
 * - **Two closed solids** are left alone: they composite live (ADR-090),
 *   and Solidify / Bake are how they become one mesh.
 *
 * What the operation made or moved is its **subject**
 * (`CommitImprintSubject`): new or moved vertices (every face and wire on
 * them), new half-edges, new faces. Pairs are found by bounds first; only
 * a pair whose bounds meet is solved. Two subject faces are not imprinted
 * against each other (they moved together, so they cross now only where
 * they crossed before), and neither are two faces that share a vertex
 * (they meet there already) in the K3 / K7 pass, unless two flat faces
 * sharing one vertex each reach across the other's plane (a fin on a
 * box's upright leaning in through the top face): they cross along a
 * line from that vertex, and are solved. Otherwise two such faces are met
 * only where an edge of one lies across the other (above). A sheet closed
 * on a solid's edge counts as sharing that edge's ends (it stands for a
 * fin attached there, ADR-110 ruling 8).
 *
 * Nothing here refuses the operation. A cut that cannot be made is a
 * {@link CommitImprintNote} with the imprint's own sentence (plan §8), and
 * the operation keeps the rest.
 *
 * Lazy: loaded by `loadCommitImprint` (`CommitImprintCore.ts`).
 * @internal
 */
import { facesWithCopyInShell } from './ShellCopies';
import { addedSince, markPresence } from './PresenceMark';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import type { Box3 } from '../math/CurveSurfaceSolve';
import { coincidentFacesImplOrNull } from './CoincidentFacesCore';
import { activeWeldTolerance } from './Cutter';
import { edgeStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { IntersectAndImprintRejection, imprint, imprintWirePierces, intersectAndImprint, type IntersectAndImprintResult } from './Imprint';
import { Vector3 } from '../math/linear';
import { LINE_CURVE, type ArcCurve, type EdgeCurve } from './EdgeCurve';
import { arcMidpoint, arcsShareCircle, isAngleInArcSpan, pointToArcAngle } from '../math/ArcMath';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { flatFaceNormal } from './FaceRegion';
import { faceSize, loopEdges, loopPoints, outlineDistance, segmentDistance } from './FaceOutlineMeasure';
import { nestSheetGroup } from './SheetGroupNest';
import { copyCandidates, faceMeasures, metPairs, shellLabels } from './CommitImprintMemo';
import { standsInside } from './StandsInside';
import { writeRingFromThreading } from './VertexRing';
import { weldCrossingWires } from './SharedLines';
import { recordSheetAttachments } from './SheetOnSharedEdge';
import { hasJoins, joinAtCommit } from './CommitJoin';
import { atVertices, otherWires } from './CommitImprintReach';
import { openShellFaces } from './OpenShellFaces';
import { findSelfCrossings as findSelf, resolveSelfCrossings as resolveSelf, type SelfCrossing } from './SelfCrossing';
import {
    registerCommitImprintImpl,
    type CommitImprintImpl,
    type CommitImprintNote,
    type CommitImprintReport,
    type CommitImprintSubject,
    type SelfCrossingPlace,
    type SelfCrossingReport,
} from './CommitImprintCore';
import { reverseFreeSheet } from './MeshReverse';
import { isSurfaceBorne } from './CurveCarrier';

// ─── The subject ─────────────────────────────────────────────────────

interface Resolved {
    /** One half of each subject wire. */
    wires: HalfEdge[];
    faces: Face[];
    /** The vertices it made or moved. */
    vertices: Set<Vertex>;
}

const isWire = (h: HalfEdge): boolean => !h.face && !h.twin?.face;

function resolve(mesh: HalfEdgeMesh, subject: CommitImprintSubject): Resolved {
    const verts = new Set<string>();
    for (const id of subject.vertexIds ?? []) if (mesh.vertices.has(id)) verts.add(id);
    const wires: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    const addWire = (h: HalfEdge | undefined): void => {
        if (!h || !h.twin || seen.has(h) || seen.has(h.twin) || !isWire(h)) return;
        // A trim or an intersection edge lies on its faces already, and is
        // not a K2 input.
        if (isSurfaceBorne(h.curve)) return;
        seen.add(h);
        wires.push(h);
    };
    for (const id of subject.halfEdgeIds ?? []) addWire(mesh.halfEdges.get(id));
    // The edges and faces at the subject's vertices, read off their rings
    // (`LocalReach.halfEdgesAt`) rather than by a walk of the whole mesh;
    // the walk when the rings cannot say.
    const at = verts.size > 0 ? atVertices(mesh, verts) : null;
    if (verts.size > 0) {
        for (const h of at?.halfEdges ?? mesh.halfEdges.values()) {
            if (verts.has(h.vertex.id) || (h.twin && verts.has(h.twin.vertex.id))) addWire(h);
        }
    }
    const faces: Face[] = [];
    const seenF = new Set<Face>();
    const addFace = (f: Face | undefined): void => {
        if (!f || seenF.has(f) || mesh.faces.get(f.id) !== f) return;
        seenF.add(f);
        faces.push(f);
    };
    for (const id of subject.faceIds ?? []) addFace(mesh.faces.get(id));
    if (verts.size > 0) {
        for (const f of at?.faces ?? mesh.faces.values()) {
            if (seenF.has(f)) continue;
            if (loopEdges(mesh, f).some((h) => verts.has(h.vertex.id))) addFace(f);
        }
    }
    const vertices = new Set<Vertex>();
    for (const id of verts) { const v = mesh.vertices.get(id); if (v) vertices.add(v); }
    return { wires, faces, vertices };
}

// ─── Shells ──────────────────────────────────────────────────────────

/**
 * Whether each face's shell is closed: every loop half-edge of every face
 * reached across shared edges has a face on its other side.
 */
function shellClosure(mesh: HalfEdgeMesh): (f: Face) => boolean {
    const memo = new Map<Face, boolean>();
    return (start: Face): boolean => {
        const hit = memo.get(start);
        if (hit !== undefined) return hit;
        const shell: Face[] = [];
        const seen = new Set<Face>([start]);
        const stack = [start];
        let closed = true;
        while (stack.length > 0) {
            const f = stack.pop()!;
            shell.push(f);
            for (const h of loopEdges(mesh, f)) {
                const other = h.twin?.face ?? null;
                if (!other) { closed = false; continue; }
                if (!seen.has(other)) { seen.add(other); stack.push(other); }
            }
        }
        for (const f of shell) memo.set(f, closed);
        return closed;
    };
}

// ─── Bounds ──────────────────────────────────────────────────────────

const EMPTY = (): Box3 => ({ lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] });

function grow(b: Box3, p: { x: number; y: number; z: number }): void {
    const c = [p.x, p.y, p.z];
    for (let i = 0; i < 3; i++) {
        if (c[i] < b.lo[i]) b.lo[i] = c[i];
        if (c[i] > b.hi[i]) b.hi[i] = c[i];
    }
}

/** Samples per curved wire edge for its bounds (a curve lies in the hull of a dense polyline plus its sag). */
const WIRE_BOUND_SAMPLES = 17;

function wireBounds(mesh: HalfEdgeMesh, h: HalfEdge): Box3 {
    const b = EMPTY();
    if (h.curve.type === 'line') {
        grow(b, h.vertex.position);
        grow(b, h.twin!.vertex.position);
        return b;
    }
    const pts = sampleHalfEdgeUniform(h, WIRE_BOUND_SAMPLES, mesh);
    for (const p of pts) grow(b, p);
    // A chord's sag: pad by the largest step (a circle's sag over a step
    // `s` is under `s`).
    let step = 0;
    for (let i = 1; i < pts.length; i++) step = Math.max(step, pts[i].distanceTo(pts[i - 1]));
    for (let i = 0; i < 3; i++) { b.lo[i] -= step; b.hi[i] += step; }
    return b;
}

/**
 * A box round the face: its bounding sphere (`FaceBounds`, which bounds
 * curved boundary edges and the kinds that bulge past them), boxed. No
 * face model is built for a face the subject is nowhere near.
 */
function faceBounds(mesh: HalfEdgeMesh, f: Face): Box3 | null {
    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    computeFaceBoundingSphere(f, mesh.getFaceVertices(f), s);
    const r = Math.sqrt(s.maxRsq);
    if (!Number.isFinite(r) || !Number.isFinite(s.cx + s.cy + s.cz)) {
        // Unbounded by the sphere (a kind it cannot bound): the face model's box.
        const m = cachedFaceModel(f, { faces: mesh.faces }, faceModel);
        return typeof m === 'string' ? null : m.bounds;
    }
    return { lo: [s.cx - r, s.cy - r, s.cz - r], hi: [s.cx + r, s.cy + r, s.cz + r] };
}

function meet(a: Box3, b: Box3, pad: number): boolean {
    for (let i = 0; i < 3; i++) {
        if (a.lo[i] > b.hi[i] + pad || b.lo[i] > a.hi[i] + pad) return false;
    }
    return true;
}

function boxScale(b: Box3): number {
    return Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
}

// ─── Pairs ───────────────────────────────────────────────────────────

/** A pad on the bounds test: the weld band, and a sliver of the operand's size. */
function padFor(...boxes: Box3[]): number {
    const s = Math.max(...boxes.map(boxScale).filter(Number.isFinite), 0);
    return Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * s);
}

interface Pairs {
    wireFaces: Array<{ wire: HalfEdge; faces: Face[] }>;
    faceWires: Array<{ wire: HalfEdge; faces: Face[] }>;
    faceFaces: boolean;
}

/**
 * The vertices a face meets other faces at, for the "two faces that share
 * a vertex meet there already" rule: its loop vertices, and the two ends
 * of each solid edge it is recorded as standing on.
 *
 * A sheet closed on a solid's edge (decision 2026-10-14, ADR-034
 * amendment) has its own copy of that edge's vertices, so the mesh stays
 * two-manifold, and records the solid's half-edge
 * (`HalfEdge.attachedToEdgeId`) so ADR-110 phase 4 can join it (ADR-110 ruling 8). It stands for a fin attached at that edge: the faces at the edge's
 * ends meet it there, exactly as they would once joined, and the interim
 * leaves the solid untouched. A record counts only while the sheet's edge
 * still lies on the solid edge (the condition phase 4 joins on); a sheet
 * the solid has moved away from is an ordinary open face again.
 */
function vertexIdsOf(mesh: HalfEdgeMesh, f: Face): Set<string> {
    const out = new Set<string>();
    const tol = activeWeldTolerance();
    for (const h of loopEdges(mesh, f)) {
        out.add(h.vertex.id);
        if (!h.attachedToEdgeId) continue;
        const g = mesh.halfEdges.get(h.attachedToEdgeId);
        if (!g || !g.twin || !h.twin || !g.face || !g.twin.face) continue;
        const a = g.twin.vertex.position;
        const b = g.vertex.position;
        const ab = b.clone().sub(a);
        const len = ab.length();
        if (len <= tol) continue;
        ab.divideScalar(len);
        const on = (p: typeof a): boolean => {
            const ap = p.clone().sub(a);
            const t = ap.dot(ab);
            return t >= -tol && t <= len + tol && ap.addScaledVector(ab, -t).length() <= tol;
        };
        if (!on(h.vertex.position) || !on(h.twin.vertex.position)) continue;
        out.add(g.vertex.id);
        out.add(g.twin.vertex.id);
    }
    return out;
}

/** Whether two faces meet at a vertex already (see {@link vertexIdsOf}). */
function shareAVertex(a: Set<string>, b: Set<string>): boolean {
    for (const id of a) if (b.has(id)) return true;
    return false;
}

/**
 * Do the flat faces `a` and `b`, which share exactly one vertex, cross
 * past it: each has outline points strictly on both sides of the other's
 * plane? Their planes then meet along a line from the shared vertex that
 * both faces reach across (a fin on a box's upright leaning in through
 * the top face, plan 110 §4.3), so the pair is solved like any other and
 * the imprint keeps the part of the crossing that is more than the
 * vertex. The prefilter is the planes alone: two faces of a solid that
 * share a corner lie each on one side of the other, and two that share
 * an edge share two vertices, so neither is solved. A curved face is not
 * tried.
 */
function crossesPastSharedVertex(
    mesh: HalfEdgeMesh, a: Face, b: Face, av: Set<string>, bv: Set<string>,
): boolean {
    let shared = 0;
    for (const id of av) if (bv.has(id) && ++shared > 1) return false;
    if (shared !== 1) return false;
    const na = flatFaceNormal(mesh, a);
    const nb = flatFaceNormal(mesh, b);
    if (!na || !nb || na.clone().cross(nb).length() <= TOLERANCES.sinThetaDegeneracy) return false;
    const straddles = (f: Face, host: Face, n: Vector3): boolean => {
        const o = mesh.getFaceVertices(host)[0]?.position;
        if (!o) return false;
        const tol = activeWeldTolerance() * Math.max(1, faceSize(mesh, f), faceSize(mesh, host));
        let above = false, below = false;
        for (const h0 of [f.outerLoop, ...f.innerLoops]) {
            if (!h0) continue;
            const loop: HalfEdge[] = [];
            let h: HalfEdge | null = h0;
            do { loop.push(h!); h = h!.next; } while (h && h !== h0 && loop.length <= mesh.halfEdges.size);
            for (const p of loopPoints(mesh, loop)) {
                const d = p.clone().sub(o).dot(n);
                if (d > tol) above = true;
                else if (d < -tol) below = true;
                if (above && below) return true;
            }
        }
        return false;
    };
    return straddles(a, b, nb) && straddles(b, a, na);
}

/** The pairs whose bounds meet. With `first`, stop at the first one found. */
function findPairs(mesh: HalfEdgeMesh, r: Resolved, first: boolean): Pairs {
    const out: Pairs = { wireFaces: [], faceWires: [], faceFaces: false };
    if (r.wires.length === 0 && r.faces.length === 0) return out;
    const subjectFaces = new Set(r.faces);
    const subjectWires = new Set<HalfEdge>();
    for (const w of r.wires) { subjectWires.add(w); subjectWires.add(w.twin!); }
    const fb = new Map<Face, Box3 | null>();
    const boundsOf = (f: Face): Box3 | null => {
        if (!fb.has(f)) fb.set(f, faceBounds(mesh, f));
        return fb.get(f)!;
    };
    let faceList: Face[] | null = null;
    const allFaces = (): Face[] => (faceList ??= [...mesh.faces.values()]);
    // Subject wires × every face.
    for (const w of r.wires) {
        const wb = wireBounds(mesh, w);
        const near = allFaces().filter((f) => {
            const b = boundsOf(f);
            return !!b && meet(wb, b, padFor(wb, b));
        });
        if (near.length > 0) {
            out.wireFaces.push({ wire: w, faces: near });
            if (first) return out;
        }
    }
    if (r.faces.length === 0) return out;
    // Other wires × subject faces. Every edge is read: a wire's box can
    // meet a face's without the wire passing near it, so the index cannot
    // give a superset of the pairs this finds.
    const seen = new Set<HalfEdge>();
    for (const h of otherWires(mesh)) {
        if (!h.twin || seen.has(h) || subjectWires.has(h) || !isWire(h)) continue;
        if (isSurfaceBorne(h.curve)) continue;
        seen.add(h.twin);
        const wb = wireBounds(mesh, h);
        const near = r.faces.filter((f) => {
            const b = boundsOf(f);
            return !!b && meet(wb, b, padFor(wb, b));
        });
        if (near.length > 0) {
            out.faceWires.push({ wire: h, faces: near });
            if (first) return out;
        }
    }
    // Subject faces × other faces.
    const closed = shellClosure(mesh);
    // An edge of an open subject face lying along an edge with two faces,
    // or across a flat face it meets at a corner (step 2b).
    if (planSheetEdgeLandings(mesh, r.faces, closed, true).length > 0) {
        out.faceFaces = true;
        return out;
    }
    // The faces a subject face is tested against: the others, and of
    // those only the ones on an open shell for a subject face on a closed
    // one. Read once: a cut rebuilt from a soup makes every face a subject.
    // The open ones are read off the faces with a boundary
    // (`OpenShellFaces.ts`), not by asking every face's shell; every face
    // is listed only for a subject face on an open shell.
    const openOthers = openShellFaces(mesh, closed).filter((o) => !subjectFaces.has(o));
    let others: Face[] | null = null;
    for (const s of r.faces) {
        if (openOthers.length === 0 && closed(s)) continue;
        const sb = boundsOf(s);
        if (!sb) continue;
        const sv = vertexIdsOf(mesh, s);
        for (const o of closed(s) ? openOthers : (others ??= allFaces().filter((x) => !subjectFaces.has(x)))) {
            const ob = boundsOf(o);
            if (!ob || !meet(sb, ob, padFor(sb, ob))) continue;
            const ov = vertexIdsOf(mesh, o);
            if (shareAVertex(sv, ov) && !crossesPastSharedVertex(mesh, s, o, sv, ov)) continue;
            out.faceFaces = true;
            return out;
        }
    }
    return out;
}

// ─── The imprint ─────────────────────────────────────────────────────

/** Reasons not worth telling a user who did not ask for a cut: the faces just do not cross there. */
const QUIET = new Set<string>([
    'no-intersection', 'outside-face', 'on-boundary', 'off-face', 'face-not-in-mesh', 'not-loaded',
]);

function note(out: CommitImprintNote[], faceId: string, reason: string, message: string): void {
    if (QUIET.has(reason)) return;
    if (out.some((n) => n.faceId === faceId && n.reason === reason)) return;
    out.push({ faceId, reason, message });
}

/** The message for a join an edge maker refused (plan §8). */
const JOIN_REFUSED = 'A line it now crosses or touches could not be joined to it there without making a corner the model cannot hold. Draw a line over the crossing.';

function imprintCommitted(mesh: HalfEdgeMesh, subject: CommitImprintSubject): CommitImprintReport {
    const report: CommitImprintReport = { pierces: 0, cutFaces: 0, notes: [] };

    // 0. Joins (wire × wire, a wire in a face's plane across its edge,
    //    coincident vertices): split and weld. What they make is part of
    //    the subject for the passes below.
    let r = resolve(mesh, subject);
    const before = { v: markPresence(mesh, 'vertices'), h: markPresence(mesh, 'halfEdges'), f: markPresence(mesh, 'faces') };
    try {
        const join = joinAtCommit(mesh, r);
        if (join.undone) note(report.notes, '', 'join-refused', JOIN_REFUSED);
        if (join.splits > 0 || join.welds > 0) {
            report.joins = join.welds;
            const ids = (es: Array<{ id: string }>): string[] => es.map((e) => e.id);
            r = resolve(mesh, {
                vertexIds: [...(subject.vertexIds ?? []), ...ids(addedSince(mesh, 'vertices', before.v))],
                halfEdgeIds: [...(subject.halfEdgeIds ?? []), ...ids(addedSince(mesh, 'halfEdges', before.h))],
                faceIds: [...(subject.faceIds ?? []), ...ids(addedSince(mesh, 'faces', before.f))],
            });
        }
    } finally {
        before.v.release();
        before.h.release();
        before.f.release();
    }
    const pairs = findPairs(mesh, r, false);

    // 1. Wires through faces (K2). Every pierce is planned against the
    //    wire as it is, then the wire is split (`imprintWirePierces`).
    const v0 = mesh.vertices.size;
    for (const { wire, faces } of [...pairs.wireFaces, ...pairs.faceWires]) {
        if (!mesh.halfEdges.has(wire.id) || !isWire(wire)) continue;
        imprintWirePierces(mesh, wire, faces.filter((f) => mesh.faces.get(f.id) === f));
    }
    report.pierces = mesh.vertices.size - v0;

    if (r.faces.length === 0) return report;
    const cut = new Set<string>();
    // 2a. ADR-110 phase 4 — an edge of an open face the operation made or
    //     moved that lies on another face. Along an edge with two faces it
    //     becomes a new use of that edge; across a flat face, from one
    //     point of its outline to another, the face is divided along it
    //     first and the edge so made takes it. Before step 2, so a face
    //     joined here meets the faces at the joined edge's ends there
    //     already; after step 2 again, for an edge step 2 made.
    const land = (faces: Iterable<Face>): void => {
        const landed = landSheetEdges(mesh, [...faces].filter((f) => mesh.faces.get(f.id) === f), shellClosure(mesh));
        for (const id of landed.cut) cut.add(id);
        if (landed.joined > 0) report.joins = (report.joins ?? 0) + landed.joined;
    };
    land(r.faces);

    // 2. Open faces across faces (K3, K7). A face that is cut is replaced
    //    in the queue by its pieces, and every piece is tried against the
    //    faces it has not met yet.
    const closed = shellClosure(mesh);
    const subjectFaces = new Set(r.faces.filter((f) => mesh.faces.get(f.id) === f));
    const queue = [...subjectFaces];
    const { hasMet, markMet } = metPairs();
    // Every crossing cut, joined once the queue is done: a copy that stops
    // inside a face when it is cut may divide it once later cuts close a
    // ring round it (a sheet through a box).
    const crossings: IntersectAndImprintResult[] = [];
    const { boxOf, normalOf, changed } = faceMeasures(mesh, faceBounds);
    for (let guard = 0; queue.length > 0 && guard < 10_000; guard++) {
        const s = queue.shift()!;
        if (mesh.faces.get(s.id) !== s) continue;
        const sb = boxOf(s);
        if (!sb) continue;
        const sv = vertexIdsOf(mesh, s);
        for (const o of [...mesh.faces.values()]) {
            if (mesh.faces.get(s.id) !== s) break;
            if (o === s || subjectFaces.has(o) || hasMet(s, o)) continue;
            if (closed(s) && closed(o)) continue;
            const ob = boxOf(o);
            if (!ob || !meet(sb, ob, padFor(sb, ob))) continue;
            const ov = vertexIdsOf(mesh, o);
            if (shareAVertex(sv, ov) && !crossesPastSharedVertex(mesh, s, o, sv, ov)) continue;
            markMet(s, o);
            // A sheet lying inside a flat face of its plane, its outline
            // crossing nothing, is that face's hole: its own edges bound
            // both (a circle drawn round a rectangle).
            const nested = nestSheet(mesh, s, o, closed, normalOf, changed) ? s : nestSheet(mesh, o, s, closed, normalOf, changed) ? o : null;
            if (nested) {
                changed([s, o]);
                cut.add(nested.id);
                continue;
            }
            // A sheet of several faces lying inside a flat face of its plane
            // (a rectangle split by its diagonal, a circle drawn round it):
            // its outline is that face's hole, as one face's is above.
            const group = nestSheetGroup(mesh, s, o, closed, normalOf) ?? nestSheetGroup(mesh, o, s, closed, normalOf);
            if (group) {
                changed([s, o, ...group]);
                const host = group.includes(o) ? s : o;
                cut.add(host.id);
                for (const g of group) { markMet(host, g); markMet(g, host); }
                continue;
            }
            // A face standing on the other along edges wholly inside it (a
            // sloped sheet whose foot lies in a disc drawn round it) meets
            // it only there: those edges are free edges lying on the face
            // already, and an imprint would lay a copy of them.
            if (standsInside(mesh, o, s, closed, normalOf) || standsInside(mesh, s, o, closed, normalOf)) continue;
            try {
                const res = intersectAndImprint(mesh, s, o);
                crossings.push(res);
                changed([s, o]);
                for (const c of res.cut) { const f = mesh.faces.get(c.faceId); if (f) changed([f]); }
                const live = (faces: Face[]): Face[] => faces.filter((p) => mesh.faces.get(p.id) === p);
                const sPieces = live(res.cut.find((c) => c.faceId === s.id)?.pieces ?? [s]);
                const oPieces = live(res.cut.find((c) => c.faceId === o.id)?.pieces ?? [o]);
                for (const c of res.cut) cut.add(c.faceId);
                // Every piece of one has met every piece of the other.
                for (const sp of sPieces) for (const op of oPieces) markMet(sp, op);
                // `s` divided (not only given a wire lying in it): its pieces
                // go in the queue, each to meet the faces it has not met.
                const divided = sPieces.length > 1;
                if (divided) {
                    for (const p of sPieces) { subjectFaces.add(p); queue.push(p); }
                }
                for (const n of res.notCut) note(report.notes, n.faceId, n.reason, n.message);
                if (divided) break;
            } catch (e) {
                if (e instanceof IntersectAndImprintRejection) note(report.notes, o.id, e.reason, e.message);
                else throw e;
            }
        }
    }
    for (const res of crossings) joinCrossings(mesh, res);
    if (cut.size > 0) land(subjectFaces);
    report.cutFaces = cut.size;

    // 3. ADR-110 phase 4 — a face the operation drew (or a piece of one)
    //    that lies on a solid's face with the same outline IS that face:
    //    a circle drawn round a cylinder's cap, in the cap's plane, is cut
    //    by step 2 along the rim into a flange and a disc lying on the cap.
    //    The disc goes; each of its edges is then the edge of the face
    //    around it (the flange's hole), joined onto the solid's edge as a
    //    new use. So are copies in a shell it joined two into (`ShellCopies`).
    const joined = joinFacesLyingOnSolidFaces(mesh, [...subjectFaces, ...facesWithCopyInShell(mesh, subjectFaces, activeWeldTolerance())], closed);
    if (joined.removed > 0) {
        report.joinedFaces = joined.removed;
        report.notes = report.notes.filter((n) => !joined.ids.has(n.faceId));
    }
    return report;
}

// ─── Step 2, nesting: a sheet inside a face of its plane ──────────────

/**
 * Make the open sheet `inner` a hole of the flat open face `outer` when it
 * lies inside `outer`, in its plane, its outline touching nothing of
 * `outer`'s: the sheet's outline edges, free on their other side, become
 * that hole (one edge between the two faces, not a copy of the outline).
 * A sheet wound against `outer` is turned over first when it is free
 * (`reverseFreeSheet`). Returns whether it did; `false` leaves the mesh as
 * it was.
 */
function nestSheet(
    mesh: HalfEdgeMesh, outer: Face, inner: Face, closed: (f: Face) => boolean,
    normalOf: (f: Face) => Vector3 | null = (f) => flatFaceNormal(mesh, f),
    changed: (faces: Face[]) => void = () => {},
): boolean {
    if (!outer.outerLoop || !inner.outerLoop || closed(outer) || closed(inner)) return false;
    const n = normalOf(outer);
    const m = normalOf(inner);
    // In `outer`'s plane: every point of the outline is checked below.
    if (!n || !m) return false;
    const ring = mesh.getFaceHalfEdges(inner, 'outer');
    if (ring.length === 0 || !ring.every((g) => g.face === inner && !!g.twin && g.twin.face === null && !edgeStoresRadialRing(g))) return false;
    const tol = activeWeldTolerance() * Math.max(1, faceSize(mesh, outer));
    const o0 = outer.outerLoop.vertex.position;
    const pts = loopPoints(mesh, ring);
    if (pts.some((p) => Math.abs(p.clone().sub(o0).dot(n)) > tol)) return false;
    // Inside `outer` (off its holes), its outline clear of `outer`'s, and
    // nothing of `outer`'s inside it.
    for (let i = 0; i < pts.length; i++) {
        const mid = pts[i].clone().lerp(pts[(i + 1) % pts.length], 0.5);
        for (const p of [pts[i], mid]) {
            if (outlineDistance(mesh, outer, p) <= tol || !mesh.pointInFaceTrimmed(p, outer, tol)) return false;
        }
    }
    const outerLoops = [outer.outerLoop, ...outer.innerLoops].map((h0) => {
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = h0;
        do { loop.push(h!); h = h!.next; } while (h && h !== h0 && loop.length <= mesh.halfEdges.size);
        return loop;
    });
    for (const loop of outerLoops) {
        if (loopPoints(mesh, loop).some((p) => mesh.pointInFaceTrimmed(p, inner, tol))) return false;
    }
    if (n.dot(m) < 0) {
        const reversed = reverseFreeSheet(mesh, inner);
        changed([inner]);
        if (!reversed) return false;
        return nestSheet(mesh, outer, inner, closed, normalOf, changed);
    }
    // `g` runs v → w along the sheet's outline; its free twin runs w → v,
    // and on the hole it is followed by the twin of the edge before `g`.
    const k = ring.length;
    const touched: HalfEdge[] = [];
    for (let i = 0; i < k; i++) {
        const a = ring[i].twin!;
        const b = ring[(i + k - 1) % k].twin!;
        if (a.next === b) continue;
        // Splice: what led to `b` is led to where `a` went.
        const x = a.next;
        const y = [...mesh.halfEdges.values()].find((h) => h !== a && h.next === b) ?? null;
        if (y) { y.next = x; if (x) x.prev = y; }
        a.next = b;
        b.prev = a;
        touched.push(a, b);
        if (x) touched.push(x);
        if (y) touched.push(y);
    }
    mesh.punchHole(outer, ring[0].twin!);
    writeRingFromThreading(touched);
    return true;
}

// ─── Step 2b: sheet edges that land on faces (ADR-110 phase 4) ────────

/**
 * One planned landing of an open face's edge `c` (a half-edge with the
 * face on it and nothing on its other side): a straight `c` along the
 * edge `along` (a straight edge with a face on each side), or across the
 * flat face `across`, from one point of its outline to another; an arc
 * `c` along the arc `arc` of the same circle with a face on each side (a
 * flange laid against a cylinder's rim).
 */
type Landing =
    | { c: HalfEdge; along: HalfEdge; across?: undefined; arc?: undefined }
    | { c: HalfEdge; across: Face; along?: undefined; arc?: undefined }
    | { c: HalfEdge; arc: HalfEdge; along?: undefined; across?: undefined };

/** The free, straight, not yet joined halves of an open face's loops. */
function freeStraightEdges(mesh: HalfEdgeMesh, f: Face): HalfEdge[] {
    return loopEdges(mesh, f).filter((c) => c.face === f && c.curve.type === 'line' && !!c.twin
        && c.twin.face === null && !edgeStoresRadialRing(c) && c.vertex !== c.twin.vertex);
}

/** The free, not yet joined arc halves of an open face's loops. */
function freeArcEdges(mesh: HalfEdgeMesh, f: Face): HalfEdge[] {
    return loopEdges(mesh, f).filter((c) => c.face === f && c.curve.type === 'arc' && !!c.twin
        && c.twin.face === null && !edgeStoresRadialRing(c));
}

/** Does `p`, a point of `g`'s circle, lie on the stretch of it `g` covers (all of it for a whole circle)? */
function onArcSpan(g: HalfEdge, p: Vector3): boolean {
    const arc = g.curve as ArcCurve;
    if (g.vertex === g.twin?.vertex) return true;
    return isAngleInArcSpan(pointToArcAngle(arc, p), arc.startAngle, arc.sweepAngle);
}

/**
 * Does the straight edge `c` lie across the flat face `o` (normal `n`)
 * from one point of its outline to another: both ends on the outline,
 * the stretch between them inside the face, off its outline? An edge
 * that stops inside `o` is not: a line stopping in a face is held as a
 * free edge lying on it, which `c` already is.
 */
function liesAcross(mesh: HalfEdgeMesh, c: HalfEdge, o: Face, n: Vector3): boolean {
    const p = c.twin!.vertex.position, q = c.vertex.position;
    const o0 = mesh.getFaceVertices(o)[0]?.position;
    if (!o0) return false;
    const scale = Math.max(1, Math.abs(o0.x), Math.abs(o0.y), Math.abs(o0.z), faceSize(mesh, o));
    const tol = Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * scale);
    if (p.distanceTo(q) <= 4 * tol) return false;
    if (Math.abs(p.clone().sub(o0).dot(n)) > tol || Math.abs(q.clone().sub(o0).dot(n)) > tol) return false;
    if (outlineDistance(mesh, o, p) > tol || outlineDistance(mesh, o, q) > tol) return false;
    for (const t of [0.25, 0.5, 0.75]) {
        const m = p.clone().lerp(q, t);
        if (outlineDistance(mesh, o, m) <= tol || !mesh.pointInFaceTrimmed(m, o, tol)) return false;
    }
    return true;
}

/**
 * The landings of the free edges of the open faces among `faces` (see
 * {@link Landing}). With `first`, stops at the first found.
 */
function planSheetEdgeLandings(
    mesh: HalfEdgeMesh, faces: readonly Face[], closed: (f: Face) => boolean, first: boolean,
): Landing[] {
    const out: Landing[] = [];
    if (!radialEdgeOpsOrNull()) return out;
    const subject = new Set(faces);
    const tol = activeWeldTolerance();
    let others: Array<{ o: Face; n: Vector3; b: Box3 }> | null = null;
    let arcs: HalfEdge[] | null = null;
    for (const s of faces) {
        if (mesh.faces.get(s.id) !== s || closed(s)) continue;
        // An arc along an arc of one circle with a face on each side (not
        // this face's), over a stretch: joined there (`joinOverlap`).
        for (const c of freeArcEdges(mesh, s)) {
            const ca = c.curve as ArcCurve;
            const mid = arcMidpoint(ca);
            arcs ??= [...mesh.halfEdges.values()].filter((g) => g.curve.type === 'arc' && !!g.face && !!g.twin?.face
                && g.face !== g.twin.face && !subject.has(g.face) && !subject.has(g.twin.face));
            const arc = arcs.find((g) => g.face !== s && g.twin!.face !== s && mesh.halfEdges.get(g.id) === g
                && arcsShareCircle(g.curve as ArcCurve, ca) && onArcSpan(g, mid));
            if (!arc) continue;
            out.push({ c, arc });
            if (first) return out;
        }
        const edges = freeStraightEdges(mesh, s);
        if (edges.length === 0) continue;
        const sn = flatFaceNormal(mesh, s);
        for (const c of edges) {
            const p = c.twin!.vertex.position, q = c.vertex.position;
            // Along an edge with a face on each side (not this face's).
            const mid = p.clone().add(q).multiplyScalar(0.5);
            let along: HalfEdge | null = null;
            for (const item of mesh.spatialIndex.query(mid, tol * Math.max(1, mid.length()))) {
                if (item.type !== 'edge') continue;
                const g = mesh.halfEdges.get(item.id);
                if (!g?.twin || g.curve.type !== 'line' || !g.face || !g.twin.face || g.face === g.twin.face) continue;
                if (g.face === s || g.twin.face === s || g === c || g === c.twin) continue;
                const a = g.twin.vertex.position, b = g.vertex.position;
                const band = Math.max(tol, TOLERANCES.radialJoinRel * Math.max(1, a.length(), b.length(), a.distanceTo(b)));
                if (segmentDistance(p, a, b) <= band && segmentDistance(q, a, b) <= band) { along = g; break; }
            }
            if (along) {
                out.push({ c, along });
                if (first) return out;
                continue;
            }
            // Across a flat face, from outline to outline.
            // Another open face the operation made or moved is not met
            // (they moved together); a solid's face is, even when the
            // operation moved one of its corners (a vertex on the axis of a
            // rotation reads as moved by a rounding).
            others ??= [...mesh.faces.values()].flatMap((o) => {
                if (subject.has(o) && !closed(o)) return [];
                const n = flatFaceNormal(mesh, o);
                const b = faceBounds(mesh, o);
                return n && b ? [{ o, n, b }] : [];
            });
            const cb = EMPTY();
            grow(cb, p);
            grow(cb, q);
            for (const { o, n, b } of others) {
                if (o === s || !meet(cb, b, padFor(cb, b))) continue;
                if (sn && Math.abs(Math.abs(sn.dot(n)) - 1) < TOLERANCES.sheetParallel) continue;
                if (!liesAcross(mesh, c, o, n)) continue;
                out.push({ c, across: o });
                if (first) return out;
                break;
            }
        }
    }
    return out;
}

/**
 * Step 2b of {@link imprintCommitted}: carry out the landings of the open
 * faces among `faces` (ADR-110 phase 4). A face an edge lies across is
 * divided along it (`imprint`, the face's own K7 cut), and the edge so
 * made, like an edge with two faces an edge already lay along, takes the
 * open face's edge as a new use (`addEdgeUse` through the sheet record,
 * `joinRecordedUse`, which splits the solid's edge where the sheet's
 * covers part of it). A join that is refused (a face already on the edge
 * at the same angle) leaves the open face as it was, its record kept as
 * the drawing path keeps one. Returns the ids of the faces it divided and
 * how many edges it joined.
 */
function landSheetEdges(
    mesh: HalfEdgeMesh, faces: readonly Face[], closed: (f: Face) => boolean,
): { cut: Set<string>; joined: number } {
    const ops = radialEdgeOpsOrNull();
    const cut = new Set<string>();
    let joined = 0;
    if (!ops) return { cut, joined };
    const landings = planSheetEdgeLandings(mesh, faces, closed, false);
    for (const l of landings) {
        const c = l.c;
        if (mesh.halfEdges.get(c.id) !== c || !c.twin || c.twin.face) continue;
        if (l.arc) {
            const g = l.arc;
            if (mesh.halfEdges.get(g.id) !== g || !g.face || !g.twin?.face) continue;
            const ca = c.curve as ArcCurve;
            const tol = Math.max(activeWeldTolerance(), TOLERANCES.radialJoinRel * Math.max(1, ca.center.length(), ca.radius));
            if (ops.joinOverlap(mesh, g, c, tol)) joined++;
            continue;
        }
        if (l.across) {
            const o = l.across;
            if (mesh.faces.get(o.id) !== o) continue;
            const p = c.twin.vertex.position.clone(), q = c.vertex.position.clone();
            const done = imprint(mesh, [{ curve: LINE_CURVE, start: p, end: q }], [o]);
            const res = done.faces[0];
            if (!res || res.pieces.length < 2) continue;
            cut.add(o.id);
        }
        const had = c.attachedToEdgeId;
        const face = c.face!;
        recordSheetAttachments(mesh, face);
        if (!c.attachedToEdgeId) continue;
        if (ops.joinRecordedUse(mesh, c)) joined++;
        else if (!had) {
            c.attachedToEdgeId = undefined;
            if (c.twin) c.twin.attachedToEdgeId = undefined;
        }
    }
    return { cut, joined };
}

/**
 * Step 3 of {@link imprintCommitted}: each open face `p` among `faces`
 * whose outer loop coincides edge for edge with the outer loop of a face
 * `o` of a closed shell, or of an open face in `p`'s own shell (the
 * same ends, curves that coincide; neither with holes) is removed, and
 * each of its edges is joined onto `o`'s edge (`RadialEdgeOps.addEdgeUse`)
 * where the face on its other side is kept: that face (the flange)
 * stands on the solid's edge as a new use. An edge
 * of `p` with nothing on its other side goes with `p`. A `p` with no face
 * round it at all (a loose sheet laid exactly over a solid's face) is
 * left as it was. Needs the radial-edge operations;
 * without them, or when a join is refused, `p` stays (the imprint's
 * `faces-overlap` note says why). Returns how many faces it removed, and
 * their ids with those of the solid faces they lay on.
 */
function joinFacesLyingOnSolidFaces(
    mesh: HalfEdgeMesh, faces: readonly Face[], closed: (f: Face) => boolean,
): { removed: number; ids: Set<string> } {
    const done = new Set<string>();
    let removed = 0;
    const ops = radialEdgeOpsOrNull();
    if (!ops) return { removed, ids: done };
    const tol = activeWeldTolerance();
    const near = (a: Vertex, b: Vertex): boolean => a === b || a.position.distanceTo(b.position) <= tol * Math.max(1, a.position.length());
    let candidates: ((loop: readonly HalfEdge[]) => Face[]) | null = null;
    const shells = shellLabels(mesh);
    let coincident: Set<string> | null = null;
    for (const p of faces) {
        if (mesh.faces.get(p.id) !== p || p.innerLoops.length > 0 || closed(p)) continue;
        const loop = mesh.getFaceHalfEdges(p, 'outer');
        const v0 = loop[0]?.vertex;
        if (!v0) continue;
        for (const o of (candidates ??= copyCandidates(mesh, tol))(loop)) {
            if (o === p || o.innerLoops.length > 0) continue;
            const other = mesh.getFaceHalfEdges(o, 'outer');
            if (other.length !== loop.length || !other.some((g) => near(g.vertex, v0))) continue;
            const used = new Set<HalfEdge>();
            const pairs: Array<{ h: HalfEdge; g: HalfEdge }> = [];
            for (const h of loop) {
                const g = other.find((x) => !used.has(x) && (
                    (near(x.vertex, h.vertex) && near(x.twin!.vertex, h.twin!.vertex))
                    || (near(x.vertex, h.twin!.vertex) && near(x.twin!.vertex, h.vertex))));
                if (!g) break;
                used.add(g);
                pairs.push({ h, g });
            }
            if (pairs.length !== loop.length) continue;
            // An open `o` with its copy `p` in one shell is rule 36 (tool
            // soak 2026-11-25, class 3); in two it stays (ADR-108 D3). Two
            // flat faces are a copy when their edge middles meet too (a
            // pipe's two bands share rims); a curved pair, where rule 36
            // reads one (the same boundary, area and centroid): a wall
            // pushed down onto the strip of a curved wall beside it.
            if (!closed(o)) {
                const mid = (h: HalfEdge) => sampleHalfEdgeUniform(h, 3, mesh)[1];
                const flatCopy = !!flatFaceNormal(mesh, p) && !!flatFaceNormal(mesh, o);
                if (!(flatCopy ? pairs.every(({ h, g }) => { const a = mid(h), b = mid(g); return !!a && !!b && a.distanceTo(b) <= tol * Math.max(1, a.length()); })
                    : (coincident ??= coincidentPairKeys(mesh)).has(pairKey(p, o)))) continue;
                if (!shells.sameShell(p, o)) continue;
            }
            // Only where a face of the result is around `p` (the flange):
            // a loose sheet laid exactly over a solid's face is left as it
            // was (the imprint's `faces-overlap` note).
            if (!pairs.some(({ h }) => h.twin?.face && h.twin.face !== o)) continue;
            // `p` lies on `o`: remove it, then join what is around it.
            mesh.deleteEntities(new Set([p.id]));
            const loose = new Set<string>();
            for (const { h, g } of pairs) {
                // An edge `p` shares with `o` itself (the copy folded onto
                // it there) is `o`'s edge already.
                if (h.twin?.face === o) continue;
                const around = h.twin?.face ? h.twin : null;
                if (!around) {
                    loose.add(h.id);
                    loose.add(h.twin!.id);
                    continue;
                }
                try {
                    ops.addEdgeUse(mesh, g, around);
                } catch (e) {
                    if (!(e instanceof ops.EdgeUseRejection)) throw e;
                }
            }
            if (loose.size > 0) mesh.deleteEntities(loose);
            done.add(p.id);
            done.add(o.id);
            removed++;
            break;
        }
    }
    return { removed, ids: done };
}

/** Rule 36b's coincident face pairs of `mesh` (empty until the rule has loaded), keyed by {@link pairKey}. */
function coincidentPairKeys(mesh: HalfEdgeMesh): Set<string> {
    const pairs = coincidentFacesImplOrNull()?.coincidentFacePairs(mesh) ?? [];
    return new Set(pairs.map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`)));
}

/** The key of the unordered face pair `a`, `b`. */
function pairKey(a: Face, b: Face): string {
    return a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
}

// ─── Subject of a command ────────────────────────────────────────────

interface MeshJSONLike {
    vertices?: Array<{ id: string; position: number[] }>;
    halfEdges?: Array<{ id: string }>;
    faces?: Array<{ id: string }>;
}

function subjectSince(mesh: HalfEdgeMesh, before: unknown): CommitImprintSubject {
    const b = (before ?? {}) as MeshJSONLike;
    const was = new Map<string, number[]>();
    for (const v of b.vertices ?? []) was.set(v.id, v.position);
    const vertexIds: string[] = [];
    for (const [id, v] of mesh.vertices) {
        const p = was.get(id);
        if (!p || p[0] !== v.position.x || p[1] !== v.position.y || p[2] !== v.position.z) vertexIds.push(id);
    }
    const oldHe = new Set((b.halfEdges ?? []).map((h) => h.id));
    const halfEdgeIds = [...mesh.halfEdges.keys()].filter((id) => !oldHe.has(id));
    const oldF = new Set((b.faces ?? []).map((f) => f.id));
    const faceIds = [...mesh.faces.keys()].filter((id) => !oldF.has(id));
    return { vertexIds, halfEdgeIds, faceIds };
}

function hasCandidates(mesh: HalfEdgeMesh, subject: CommitImprintSubject): boolean {
    const r = resolve(mesh, subject);
    const p = findPairs(mesh, r, true);
    return p.wireFaces.length > 0 || p.faceWires.length > 0 || p.faceFaces || hasJoins(mesh, r);
}

/**
 * Decision 2026-10-20 ("Join them"): where two faces cross, each was
 * cut along its own copy of the curve they share. A copy with a face on
 * both sides is joined onto the other as one edge (ADR-110: two uses, the
 * four faces paired again round it, `RadialEdgeOps.addEdgeUse`); a copy
 * the join refuses stays apart, as before. Two copies that are both wires
 * (the curve stops inside each face) are one line the sheets share (decision
 * 2026-11-28, `SharedLines.ts`); a wire in one sheet beside an edge
 * between two faces of the other stays two copies (the ruling's re-split).
 */
function joinCrossings(mesh: HalfEdgeMesh, res: IntersectAndImprintResult): void {
    if (res.cut.length !== 2) return;
    weldCrossingWires(mesh, res.cut[0].edges, res.cut[1].edges);
    const ops = radialEdgeOpsOrNull();
    if (!ops) return;
    const tol = activeWeldTolerance();
    const near = (a: Vertex, b: Vertex): boolean => a === b || a.position.distanceTo(b.position) <= tol * Math.max(1, a.position.length());
    const faced = (h: HalfEdge): boolean => mesh.halfEdges.get(h.id) === h && !!h.face && !!h.twin?.face;
    const [first, second] = res.cut;
    for (const h of second.edges) {
        if (!faced(h)) continue;
        const g = first.edges.find((x) => faced(x) && x !== h && x.twin !== h && (
            (near(x.vertex, h.vertex) && near(x.twin!.vertex, h.twin!.vertex))
            || (near(x.vertex, h.twin!.vertex) && near(x.twin!.vertex, h.vertex))));
        if (!g) continue;
        try {
            ops.addEdgeUse(mesh, g, h);
        } catch (e) {
            if (!(e instanceof ops.EdgeUseRejection)) throw e;
        }
    }
}

// ─── A result that crosses itself ────────────────────────────────────

function facesOf(mesh: HalfEdgeMesh, ids: Iterable<string>): Face[] {
    const out: Face[] = [];
    for (const id of ids) { const f = mesh.faces.get(id); if (f) out.push(f); }
    return out;
}

const place = (c: SelfCrossing): SelfCrossingPlace =>
    ({ kind: c.kind, at: { x: c.at.x, y: c.at.y, z: c.at.z }, closed: c.closed });

function findSelfCrossings(mesh: HalfEdgeMesh, faceIds: Iterable<string>): SelfCrossingPlace[] {
    return findSelf(mesh, facesOf(mesh, faceIds)).map(place);
}

function resolveSelfCrossings(mesh: HalfEdgeMesh, faceIds: Iterable<string>): SelfCrossingReport {
    const r = resolveSelf(mesh, facesOf(mesh, faceIds));
    return { found: r.found.map(place), cutFaces: r.cutFaces, reported: r.reported.map(place), resolved: r.resolvedShells };
}

/** The kinds a notice names first: what changes a Boolean's reading before what does not. */
const NOTICE_ORDER: ReadonlyArray<SelfCrossingPlace['kind']> = ['crossing', 'rulings', 'overlap', 'touch'];

function selfCrossingMessage(name: string, self: SelfCrossingReport, hint: string, format: (n: number) => string): string | null {
    // The place named is the most serious kind found (the first of it), not
    // whichever pair of faces happened to be solved first.
    const rank = (k: SelfCrossingPlace['kind']): number => NOTICE_ORDER.indexOf(k);
    const kept: SelfCrossingPlace | undefined = self.reported.reduce<SelfCrossingPlace | undefined>(
        (best, x) => (!best || rank(x.kind) < rank(best.kind) ? x : best), undefined);
    if (!kept) {
        if ((self.resolved ?? 0) > 0) return `${name}: the solid crossed itself; it is kept as the solid its surface encloses.`;
        return self.cutFaces === 0 ? null : `${name}: the surface crosses itself; it is cut where it does, so each part is a face of its own.`;
    }
    const at = `(${format(kept.at.x)}, ${format(kept.at.y)}, ${format(kept.at.z)})`;
    const others = self.reported.length - 1;
    const more = others > 0 ? ` (and in ${others} more ${others === 1 ? 'place' : 'places'})` : '';
    switch (kept.kind) {
        case 'rulings':
            return `${name}: kept, but the surface crosses itself near ${at}${more}: two of its straight lines meet there. ${hint}`;
        case 'touch':
            return `${name}: kept; it touches itself at ${at}${more}. ${hint}`;
        case 'overlap':
            return `${name}: kept, but it lies on itself near ${at}${more}. ${hint}`;
        default:
            return kept.closed
                ? `${name}: kept, but the solid crosses itself near ${at}${more}, so its inside is unclear there: Booleans and Solidify may read it wrongly. ${hint}`
                : `${name}: kept, but the surface crosses itself near ${at}${more} and could not be cut there. ${hint}`;
    }
}

/** ADR-110 Q6 — two faces cut where they cross (`intersectAndImprint`); `null` when they do not. */
function cutFaces(mesh: HalfEdgeMesh, a: Face, b: Face): Array<{ faceId: string; pieces: Face[] }> | null {
    try {
        return intersectAndImprint(mesh, a, b).cut.map((c) => ({ faceId: c.faceId, pieces: c.pieces }));
    } catch (e) {
        if (e instanceof IntersectAndImprintRejection) return null;
        throw e;
    }
}

/** ADR-110 Q6 — one face cut along one curve (`imprint`). */
function imprintCurve(mesh: HalfEdgeMesh, curve: EdgeCurve, start: Vector3, end: Vector3, face: Face, tol: number): void {
    imprint(mesh, [{ curve, start: start.clone(), end: end.clone() }], [face], { tol });
}

/**
 * The implementation `CommitImprintCore` looks up.
 * @internal
 */
export const COMMIT_IMPRINT_IMPL: CommitImprintImpl = {
    subjectSince, hasCandidates, imprintCommitted, findSelfCrossings, resolveSelfCrossings, selfCrossingMessage,
    cutFaces, imprintCurve,
};

registerCommitImprintImpl(COMMIT_IMPRINT_IMPL);
