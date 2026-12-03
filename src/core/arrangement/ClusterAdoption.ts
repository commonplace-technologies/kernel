/**
 * Adoption: reading a plane of the mesh into an `Arrangement2D`.
 *
 * `adoptSketchPlane` adopts the edges of one plane (the free sketch plane
 * or any other), `adoptFaceCluster` a coplanar face cluster on a solid,
 * and `ingestCurvedEdge` a curved edge of either. An adoption that cannot
 * read the plane exactly declines, and the route falls through.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { CHECK_LOCAL_READS, boxAround, halfEdgesAt, inMeshOrder, verticesNearBox } from '../half-edge/LocalReach';
import { isDetachedWire } from '../half-edge/VertexRing';
import { JournalMap, type JournalReader } from '../half-edge/KernelJournal';
import { TOLERANCES } from '../math/KernelTolerances';
import { Vector3 } from 'three';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { Arrangement2D, interiorPoint, type FragmentRec } from './Arrangement2D';
import { type Pt } from './predicates';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { curveTo2D, SKETCH_FRAME } from './CurveFrame';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { curvedArrangementReady, isClosedCurve } from './Curve2D';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import {
    collectVoidRegionWires,
    collectFaceRegionWires,
    faceContainsInFrame,
    planeDistance,
    projectToPlane,
    type FaceCluster,
    type PlaneFrame,
} from './PlanarClusters';
import { refuse } from './ArrangementRejection';
import { dartKey, reverseDartKey } from './DartCycle';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { curvedStructureOk, dartHalfEdge, faceContainsXY, planeTolerance, ptNear2, type Adoption } from './ArrangementSync';

/**
 * ADR-080 Phase 3 — the part of a plane a draw can reach. The plane's
 * geometry is grouped into pieces (vertices joined by an edge in the
 * plane, or by a face), each with its box in the plane; a piece whose box
 * meets the draw's box, or the box of a piece already taken, is taken.
 * A piece whose box meets none of them can neither cross the draw nor
 * lie in a face the draw bounds or bound one it lies in, so the
 * arrangement leaves it out: what is elsewhere in the plane (a stack of
 * sheets, a sliver) no longer decides whether this draw is one it can
 * make. Returns the ids of the plane vertices taken.
 */
function verticesNearDraw(
    mesh: HalfEdgeMesh, frame: PlaneFrame, onPlane: (v: Vertex) => boolean, near: readonly Vector3[], tol: number,
): Set<string> {
    const parent = new Map<string, string>();
    const find = (id: string): string => {
        let r = id;
        while (parent.get(r) !== r) r = parent.get(r)!;
        let x = id;
        while (x !== r) { const nx = parent.get(x)!; parent.set(x, r); x = nx; }
        return r;
    };
    const add = (v: Vertex): void => { if (!parent.has(v.id)) parent.set(v.id, v.id); };
    const join = (a: Vertex, b: Vertex): void => { add(a); add(b); const ra = find(a.id), rb = find(b.id); if (ra !== rb) parent.set(ra, rb); };
    const boxOf = new Map<string, [number, number, number, number]>();
    const grow = (key: string, x: number, y: number): void => {
        const b = boxOf.get(key);
        if (!b) boxOf.set(key, [x, y, x, y]);
        else { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    };
    const pts = new Map<string, Pt[]>();
    const note = (v: Vertex, p: Vector3): void => {
        const q = projectToPlane(frame, p);
        const list = pts.get(v.id);
        if (list) list.push(q); else pts.set(v.id, [q]);
    };
    for (const he of mesh.halfEdges.values()) {
        if (!he.twin) continue;
        const p = he.twin.vertex, q = he.vertex;
        const pOn = onPlane(p), qOn = onPlane(q);
        if (pOn && qOn) {
            join(p, q);
            if (he.curve.type === 'line') { note(p, p.position); note(q, q.position); }
            else for (const x of sampleHalfEdgeUniform(he, 17, mesh)) note(p, x);
        } else if (pOn) { add(p); note(p, p.position); }
        else if (qOn) { add(q); note(q, q.position); }
    }
    for (const face of mesh.faces.values()) {
        let first: Vertex | null = null;
        for (const start of [face.outerLoop, ...face.innerLoops]) {
            if (!start) continue;
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                if (parent.has(h.vertex.id)) { if (first) join(first, h.vertex); else first = h.vertex; }
                h = h.next;
                steps++;
            } while (h && h !== start && steps <= mesh.halfEdges.size);
        }
    }
    for (const [id, list] of pts) { const r = find(id); for (const q of list) grow(r, q.x, q.y); }
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of near) {
        const q = projectToPlane(frame, p);
        box[0] = Math.min(box[0], q.x); box[1] = Math.min(box[1], q.y); box[2] = Math.max(box[2], q.x); box[3] = Math.max(box[3], q.y);
    }
    const taken = new Set<string>();
    let changed = true;
    while (changed) {
        changed = false;
        for (const [r, b] of boxOf) {
            if (taken.has(r)) continue;
            if (b[0] > box[2] + tol || box[0] > b[2] + tol || b[1] > box[3] + tol || box[1] > b[3] + tol) continue;
            taken.add(r);
            box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]); box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]);
            changed = true;
        }
    }
    const out = new Set<string>();
    for (const id of parent.keys()) if (taken.has(find(id))) out.add(id);
    return out;
}

/** Whether `a` lies along a world axis. */
function alongAxis(a: Vector3): boolean {
    return Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(a.z)) >= 1 - UNIT_ZERO;
}

/** The world box of the plane region `b` (in `frame`'s coordinates), `pad` thick. */
function worldBoxOf(frame: PlaneFrame, b: readonly [number, number, number, number], pad: number): { min: Vector3; max: Vector3 } {
    const pts: Vector3[] = [];
    for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) {
        pts.push(frame.origin.clone().addScaledVector(frame.u, x).addScaledVector(frame.v, y));
    }
    return boxAround(pts, pad);
}

/**
 * {@link verticesNearDraw} through the spatial index: the same pieces, the
 * same rule, read from what lies near the draw instead of the whole mesh.
 * A piece whose box meets the draw's box (within `tol`) either reaches
 * into it or, being connected, crosses the bands of the plane over and
 * under it (`x` within the box's range) and beside it (`y` within it):
 * so the pieces read are those with a vertex or an edge in the narrower
 * band, and a band is read again as the box grows. `undefined` when the index cannot serve (a tilted plane,
 * whose band's world box would be most of the model; an index that
 * cannot be read): the caller walks the mesh.
 */
function verticesNearDrawLocal(
    mesh: HalfEdgeMesh, frame: PlaneFrame, onPlane: (v: Vertex) => boolean, near: readonly Vector3[], tol: number,
    readBox: (min: Vector3, max: Vector3) => readonly Vertex[] | null = (min, max) => verticesNearBox(mesh, min, max),
): NearDraw | undefined {
    if (!alongAxis(frame.normal) || !alongAxis(frame.u) || !alongAxis(frame.v)) return undefined;
    const bounds = mesh.spatialIndex.getOccupiedBounds();
    if (!bounds) return undefined;
    // The occupied bounds in the plane's coordinates.
    const ext: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const x of [bounds.min.x, bounds.max.x]) {
        for (const y of [bounds.min.y, bounds.max.y]) {
            for (const z of [bounds.min.z, bounds.max.z]) {
                const q = projectToPlane(frame, new Vector3(x, y, z));
                ext[0] = Math.min(ext[0], q.x); ext[1] = Math.min(ext[1], q.y);
                ext[2] = Math.max(ext[2], q.x); ext[3] = Math.max(ext[3], q.y);
            }
        }
    }
    interface Piece { vertices: Vertex[]; box: [number, number, number, number] }
    const pieceOf = new Map<Vertex, Piece>();
    const pieces: Piece[] = [];
    // A face's loops are walked once: every vertex they join is then in a
    // piece, so a second walk (from its next vertex) would join nothing.
    const walked = new Set<Face>();
    let curved = false;
    const build = (seed: Vertex): void => {
        const piece: Piece = { vertices: [], box: [Infinity, Infinity, -Infinity, -Infinity] };
        const grow = (p: Vector3): void => {
            const q = projectToPlane(frame, p);
            const b = piece.box;
            b[0] = Math.min(b[0], q.x); b[1] = Math.min(b[1], q.y); b[2] = Math.max(b[2], q.x); b[3] = Math.max(b[3], q.y);
        };
        const join = (v: Vertex): void => {
            if (pieceOf.has(v)) return;
            pieceOf.set(v, piece);
            piece.vertices.push(v);
            queue.push(v);
        };
        const queue: Vertex[] = [];
        join(seed);
        const bound = mesh.halfEdges.size + 1;
        while (queue.length > 0) {
            const x = queue.pop()!;
            const start = x.halfEdge!;
            let h: HalfEdge | null = start;
            let k = 0;
            do {
                if (h.twin) {
                    const y = h.vertex;
                    if (onPlane(y)) {
                        join(y);
                        if (h.curve.type === 'line') { grow(x.position); grow(y.position); }
                        else {
                            curved = true;
                            for (const p of sampleHalfEdgeUniform(h, 17, mesh)) grow(p);
                        }
                    } else grow(x.position);
                }
                // Every use of the edge (ADR-110): a face joined on at
                // another use (a disc round a solid's side) holds the
                // vertices of its loops in one piece, as the walk of every
                // face does.
                for (const use of halfEdgesOfEdge(h)) {
                    const face = use.face;
                    if (!face || walked.has(face)) continue;
                    walked.add(face);
                    for (const loop of [face.outerLoop, ...face.innerLoops]) {
                        if (!loop) continue;
                        let g: HalfEdge | null = loop;
                        let steps = 0;
                        do {
                            if (onPlane(g.vertex) && g.vertex.halfEdge) join(g.vertex);
                            g = g.next;
                            steps++;
                        } while (g && g !== loop && steps <= bound);
                    }
                }
                h = h.rotationNext;
                k++;
            } while (h && h !== start && k < bound);
        }
        pieces.push(piece);
    };
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of near) {
        const q = projectToPlane(frame, p);
        box[0] = Math.min(box[0], q.x); box[1] = Math.min(box[1], q.y); box[2] = Math.max(box[2], q.x); box[3] = Math.max(box[3], q.y);
    }
    // A connected piece whose box meets the draw's crosses both bands of
    // the plane through the draw's box: the one across `x` (spanning the
    // plane in `y`) and the one across `y` (spanning it in `x`). Either
    // finds every such piece; the narrower is read (on a long façade, the
    // band across its height, not its length). What each has read so far:
    const read: [[number, number], [number, number]] = [[Infinity, -Infinity], [Infinity, -Infinity]];
    const readBand = (): boolean => {
        const across = (box[2] - box[0]) * (ext[3] - ext[1]) <= (box[3] - box[1]) * (ext[2] - ext[0]) ? 0 : 1;
        const lo = box[across] - tol, hi = box[across + 2] + tol;
        const done = read[across];
        if (lo >= done[0] && hi <= done[1]) return true;
        const band: [number, number, number, number] = across === 0
            ? [lo, Math.min(ext[1], box[1]) - tol, hi, Math.max(ext[3], box[3]) + tol]
            : [Math.min(ext[0], box[0]) - tol, lo, Math.max(ext[2], box[2]) + tol, hi];
        const { min, max } = worldBoxOf(frame, band, tol);
        const vs = readBox(min, max);
        if (vs) {
            read[across] = [Math.min(done[0], lo), Math.max(done[1], hi)];
            for (const v of vs) if (!pieceOf.has(v) && v.halfEdge && onPlane(v)) build(v);
        }
        return vs !== null;
    };
    const taken = new Set<Piece>();
    let changed = true;
    while (changed) {
        if (!readBand()) return undefined;
        changed = false;
        for (const piece of pieces) {
            if (taken.has(piece)) continue;
            const b = piece.box;
            if (b[0] > box[2] + tol || box[0] > b[2] + tol || b[1] > box[3] + tol || box[1] > b[3] + tol) continue;
            taken.add(piece);
            box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]); box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]);
            changed = true;
        }
    }
    const vertices: Vertex[] = [];
    for (const piece of taken) vertices.push(...piece.vertices);
    return { ids: new Set(vertices.map((v) => v.id)), vertices, curved };
}

/**
 * What {@link verticesNearDrawLocal} found: the vertices taken, and
 * whether a piece it built has a curved edge in the plane (whose points
 * it sampled).
 */
interface NearDraw {
    readonly ids: ReadonlySet<string>;
    readonly vertices: readonly Vertex[];
    readonly curved: boolean;
}

/**
 * The reads of {@link verticesNearDrawLocal} since the mesh last changed,
 * by their arguments. A draw asks the same question several times while
 * the mesh stands still: each plane it ranks is adopted untangled and
 * then entangled (`drawRank`), and every route that declines it ranks the
 * planes again. Each answer reads the plane's band through the whole
 * model (on a façade, a column of panels).
 *
 * The answer is a function of the arguments, of what the change journal
 * sees (the half-edges, faces and vertices, their links and positions),
 * and of what the spatial index holds. An answer is kept only when it
 * sampled no curved edge (a curve's record can be written in place, which
 * the journal does not see, ADR-120 P2), and every answer is dropped when
 * the journal reports any write or cannot say what changed, or the index
 * changes (`SpatialIndex.edits`). The bands an answer read are kept the
 * same way: the next question about the same panel reads the same band.
 */
interface NearDrawMemo {
    readonly reader: JournalReader;
    moves: number;
    cellSize: number;
    indexEdits: number;
    readonly answers: Map<string, NearDraw>;
    /** The bands read ({@link verticesNearBox}), by their box: questions about one panel read the same band. */
    readonly bands: Map<string, readonly Vertex[] | null>;
}

const nearDrawMemos = new WeakMap<HalfEdgeMesh, NearDrawMemo>();

/** Answers a memo keeps before it starts again: a draw asks a handful of questions per segment. */
const NEAR_DRAW_MEMO_SIZE = 64;

/**
 * {@link verticesNearDrawLocal}, answered from {@link NearDrawMemo} when
 * the same question was read and the mesh has not changed since.
 * `onPlane` must be the plane test `frame` and `tol` make (the key holds
 * them, not the test).
 * @internal
 */
export function verticesNearDrawRemembered(
    mesh: HalfEdgeMesh, frame: PlaneFrame, onPlane: (v: Vertex) => boolean, near: readonly Vector3[], tol: number,
): NearDraw | undefined {
    if (!(mesh.halfEdges instanceof JournalMap) || !(mesh.faces instanceof JournalMap) || !(mesh.vertices instanceof JournalMap)
        || !mesh.journal.sighted || mesh.spatialIndex.suspended) {
        return verticesNearDrawLocal(mesh, frame, onPlane, near, tol);
    }
    let memo = nearDrawMemos.get(mesh);
    if (!memo) {
        memo = { reader: mesh.journal.listen(), moves: -1, cellSize: NaN, indexEdits: -1, answers: new Map(), bands: new Map() };
        nearDrawMemos.set(mesh, memo);
    }
    const read = memo.reader.read();
    if (read.untracked || read.entities.length > 0 || memo.moves !== mesh.journal.positionWrites
        || memo.cellSize !== mesh.spatialIndex.cellSize || memo.indexEdits !== mesh.spatialIndex.edits
        || memo.answers.size >= NEAR_DRAW_MEMO_SIZE
        || memo.bands.size >= NEAR_DRAW_MEMO_SIZE) {
        memo.answers.clear();
        memo.bands.clear();
        memo.moves = mesh.journal.positionWrites;
        memo.cellSize = mesh.spatialIndex.cellSize;
        memo.indexEdits = mesh.spatialIndex.edits;
    }
    const numbers = [frame.origin, frame.normal, frame.u, frame.v, ...near].flatMap((p) => [p.x, p.y, p.z]);
    const key = `${tol}|${numbers.join(',')}`;
    const kept = memo.answers.get(key);
    if (kept) {
        if (CHECK_LOCAL_READS) {
            const fresh = verticesNearDrawLocal(mesh, frame, onPlane, near, tol);
            if (!fresh || fresh.ids.size !== kept.ids.size || [...fresh.ids].some((id) => !kept.ids.has(id))) {
                throw new Error('verticesNearDraw: a remembered answer and a fresh read disagree');
            }
        }
        return kept;
    }
    const bands = memo.bands;
    const readNow = new Map<string, readonly Vertex[] | null>();
    const readBox = (min: Vector3, max: Vector3): readonly Vertex[] | null => {
        const at = `${min.x},${min.y},${min.z},${max.x},${max.y},${max.z}`;
        const kept = readNow.get(at) ?? bands.get(at);
        if (kept !== undefined) return kept;
        const vs = verticesNearBox(mesh, min, max);
        readNow.set(at, vs);
        return vs;
    };
    const answer = verticesNearDrawLocal(mesh, frame, onPlane, near, tol, readBox);
    if (mesh.spatialIndex.edits !== memo.indexEdits || mesh.spatialIndex.cellSize !== memo.cellSize) {
        // The read settled the index (its first query since an edit files
        // the edit), part way through: nothing kept stands, this answer
        // included. The next read is of the index as it now is.
        memo.answers.clear();
        bands.clear();
        memo.indexEdits = mesh.spatialIndex.edits;
        memo.cellSize = mesh.spatialIndex.cellSize;
        return answer;
    }
    for (const [at, vs] of readNow) bands.set(at, vs);
    if (answer && !answer.curved) memo.answers.set(key, answer);
    return answer;
}

/**
 * The half-edges a local adoption's purity scan reads: those at the
 * vertices taken, and every half-open one with an end in the plane, in
 * the mesh's order. `null` when the order cannot be read.
 */
function edgesForLocalScan(mesh: HalfEdgeMesh, vertices: readonly Vertex[], inPlane: (v: Vertex) => boolean): HalfEdge[] | null {
    const at = halfEdgesAt(mesh, vertices);
    if (!at) return at;
    const open: HalfEdge[] = [];
    for (const he of mesh.openHalfEdges()) if (inPlane(he.vertex)) open.push(he);
    return open.length === 0 ? at : inMeshOrder(new Set([...at, ...open]));
}

/**
 * Whether `curve` is an arc whose plane crosses `frame`'s (it then meets
 * `frame`'s plane in at most two points).
 */
function arcLeavesPlane(curve: EdgeCurve, frame: PlaneFrame): boolean {
    if (curve.type !== 'arc') return false;
    const n = curve.normal.clone().normalize();
    return n.clone().cross(frame.normal).length() > TOLERANCES.tangentParallelism;
}

/**
 * Adopt a sketch plane (the z=0 ground by default; ADR-080 Phase 3, any
 * plane a draw lies in, `frame`): purity gate + arrangement rebuild
 * + 1:1 wireframe correspondence + face↔cell identity matching.
 * Returns `null` (→ caller falls back to the legacy path) on any
 * violation — the gate is deliberately conservative; a `null` here is
 * never an error, just "not this substrate's case".
 * @internal
 */
export function adoptSketchPlane(
    mesh: HalfEdgeMesh, extraPts: readonly Vector3[], frame: PlaneFrame = SKETCH_FRAME, entangled = false, local = false,
    emptyCells = false,
): Adoption | null {
    const planeTol = planeTolerance(mesh, extraPts);
    const inPlane = (v: Vertex) => Math.abs(planeDistance(frame, v.position)) <= planeTol;
    // The halves of an edge in the plane read as lying on its fragment. A
    // fill ({@link fillLoopInPlane}, `emptyCells`) reads every use of an
    // edge with more than one (ADR-110): a face of the plane on another use
    // is still the plane's, a face off it on another use still a
    // constraint. It changes no edge, so the uses past the fragment's own
    // pair need no mapping back.
    const halvesRead = (he: HalfEdge): HalfEdge[] => (emptyCells ? halfEdgesOfEdge(he) : [he, he.twin!]);
    // A local adoption (a straight draw) takes only the part of the plane
    // the draw can reach ({@link verticesNearDraw}); the rest of the plane
    // is as if off it.
    // Read through the spatial index when it can (`LocalReach.ts`), and
    // then only the edges at the vertices taken: a draw on a large model
    // no longer walks the whole mesh.
    const nearLocal = local ? verticesNearDrawRemembered(mesh, frame, inPlane, extraPts, planeTol) : null;
    if (nearLocal && CHECK_LOCAL_READS) {
        const whole = verticesNearDraw(mesh, frame, inPlane, extraPts, planeTol);
        if (whole.size !== nearLocal.ids.size || [...whole].some((id) => !nearLocal.ids.has(id))) {
            throw new Error('verticesNearDraw: the local read and the whole mesh disagree');
        }
    }
    const near = local ? (nearLocal?.ids ?? verticesNearDraw(mesh, frame, inPlane, extraPts, planeTol)) : null;
    const onPlane = near ? (v: Vertex) => near.has(v.id) : inPlane;
    const anchors = new Set<Vertex>();
    // A half-open edge anywhere in the plane (corrupt input) refuses the
    // plane, a local adoption too: the scan reads those as well as the
    // edges at the vertices taken.
    const scanned = nearLocal ? edgesForLocalScan(mesh, nearLocal.vertices, inPlane) : null;

    // --- Purity scan: classify every logical edge exactly once.
    const planeEdges: HalfEdge[] = [];
    const planeEdgeIds = new Set<string>();
    const visited = new Set<string>();
    for (const he of scanned ?? mesh.halfEdges.values()) {
        if (visited.has(he.id)) continue;
        // ADR-110: each logical edge once, over every use (an edge with
        // more than one use carries a face off the plane, which the purity
        // test below meets at its ends).
        for (const x of halfEdgesOfEdge(he)) visited.add(x.id);
        if (!he.twin) {
            // Half-open edge: corrupt input. If it touches the plane the
            // plane is not adoptable (anywhere in it, a local adoption
            // too); elsewhere it is not our business.
            if (inPlane(he.vertex)) return refuse('C9');
            continue;
        }
        const p = he.twin.vertex;
        const q = he.vertex;
        const pOn = onPlane(p);
        const qOn = onPlane(q);
        if (pOn && qOn) {
            if (he.curve.type !== 'line') {
                // ADR-108 K6: an arc or Bézier lying in the plane is a
                // curved fragment (once the curve solver has loaded);
                // anything else on the plane defers the whole plane.
                if (!curvedArrangementReady()) return null;
                if (!curveTo2D(he.curve, p.position, q.position, frame, planeTol)) {
                    // An arc out of the plane, its ends on it (half a
                    // circle standing on the ground): it meets the plane
                    // only at its ends, like a straight edge leaving it,
                    // and its ends are anchors. A whole circle (one
                    // vertex) still defers the plane.
                    if (p === q || !arcLeavesPlane(he.curve, frame)) return null;
                    if (!entangled) return null;
                    anchors.add(p);
                    anchors.add(q);
                    continue;
                }
            }
            planeEdges.push(he);
            for (const x of halvesRead(he)) planeEdgeIds.add(x.id);
        } else if (pOn || qOn) {
            // A plane vertex carrying an off-plane edge: the sketch
            // graph is entangled with 3D geometry (cuboid base, wall
            // edge). The whole plane defers to the legacy path, unless
            // the caller asked for the entangled adoption (ADR-080
            // Phase 3, step 2): the vertex is then an anchor.
            if (!entangled) return null;
            anchors.add(pOn ? p : q);
        }
    }

    // --- Managed faces: every loop half-edge must be a plane edge. Only a
    // face on a plane edge can touch the plane: when the edges were read
    // locally, those faces, in the mesh's order.
    const planeFaceIds = new Set<string>();
    const maxSteps = mesh.halfEdges.size + 1;
    let touching: Face[] | null = null;
    if (scanned) {
        const faces = new Set<Face>();
        for (const id of planeEdgeIds) {
            const f = mesh.halfEdges.get(id)?.face;
            if (f) faces.add(f);
        }
        touching = inMeshOrder(faces);
    }
    for (const face of touching ?? mesh.faces.values()) {
        const fid = face.id;
        if (!face.outerLoop) continue;
        let touches = false;
        let all = true;
        for (const start of [face.outerLoop, ...face.innerLoops]) {
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                if (planeEdgeIds.has(h.id)) touches = true;
                else all = false;
                h = h.next;
                steps++;
            } while (h && h !== start && steps < maxSteps);
            if (!h || steps >= maxSteps) {
                // Broken loop: not adoptable if it involves the plane.
                if (touches) return refuse('C9');
                all = false;
                break;
            }
        }
        if (touches && all) planeFaceIds.add(fid);
        // A face off the plane with an edge in it: the entangled adoption
        // holds that edge as a constraint (step 2).
        else if (touches && !entangled) return refuse('C9'); // mixed loop — defensive (purity should preclude)
    }

    // ADR-080 Phase 3, step 2 — a plane edge a face off the plane has
    // (a wall's base on the ground): that half is foreign, the edge a
    // constraint. An edge two such faces have (a solid's edge lying in
    // the plane) has both halves foreign: no face of the plane is on it.
    const foreignHalfIds = new Set<string>();
    if (entangled) {
        for (const he of planeEdges) {
            for (const x of halvesRead(he)) if (x.face !== null && !planeFaceIds.has(x.face.id)) foreignHalfIds.add(x.id);
        }
        // A flat face off the plane meets it along one line. One whose
        // edges in the plane are not collinear is not flat (the legacy
        // route can close such a loop across two planes): not this
        // route's input. A ruled face (a hypar, two of its sides in the
        // plane) is curved, and may.
        const lineOf = new Map<string, [Vector3, Vector3]>();
        for (const id of foreignHalfIds) {
            const he = mesh.halfEdges.get(id)!;
            if (he.face!.surface.kind === 'ruled') continue;
            const p = he.twin!.vertex.position;
            const q = he.vertex.position;
            const line = lineOf.get(he.face!.id);
            if (!line) {
                lineOf.set(he.face!.id, [p, q.clone().sub(p).normalize()]);
                continue;
            }
            for (const x of [p, q]) {
                if (x.clone().sub(line[0]).cross(line[1]).length() > planeTol) return null;
            }
        }
    }

    // --- Rebuild the arrangement from the plane wireframe, demanding
    //     exact 1:1 correspondence (mesh already noded + welded).
    const arr = new Arrangement2D();
    const fragToHe = new Map<number, HalfEdge>();
    const heToFrag = new Map<string, number>();
    const vidToVertex = new Map<number, Vertex>();
    const vertexToVid = new Map<string, number>();
    const registerVid = (vid: number, v: Vertex): boolean => {
        const existingV = vidToVertex.get(vid);
        if (existingV && existingV !== v) return false;
        const existingId = vertexToVid.get(v.id);
        if (existingId !== undefined && existingId !== vid) return false;
        vidToVertex.set(vid, v);
        vertexToVid.set(v.id, vid);
        return true;
    };
    for (const he of planeEdges) {
        const origin = he.twin!.vertex;
        const dest = he.vertex;
        if (he.curve.type !== 'line') {
            // ADR-108 K6: a curved plane edge.
            if (!ingestCurvedEdge(arr, he, frame, planeTol, registerVid, fragToHe, heToFrag)) return null;
            continue;
        }
        const o2 = projectToPlane(frame, origin.position);
        const d2 = projectToPlane(frame, dest.position);
        const segId = arr.insertSegment(o2, d2);
        const frags = arr.fragmentsOwnedBy(segId);
        if (frags.length !== 1) return null; // insertion split → mesh not noded
        const f = frags[0];
        if (f.ownerCount !== 1) return null; // collinear duplicate mesh edges
        const pa = arr.vertexPosition(f.a);
        const pb = arr.vertexPosition(f.b);
        if (!pa || !pb) return refuse('C3');
        const tol = Math.max(arr.weldTolerance(), planeTol);
        const paIsOrigin = ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol);
        const pbIsOrigin = ptNear2(pb, o2, tol) && ptNear2(pa, d2, tol);
        if (!paIsOrigin && !pbIsOrigin) return null; // weld moved an endpoint → near-duplicate vertices
        if (paIsOrigin && pbIsOrigin) return null; // edge shorter than tol → orientation ambiguous
        const heAB = paIsOrigin ? he : he.twin!;
        if (!registerVid(f.a, paIsOrigin ? origin : dest)) return null;
        if (!registerVid(f.b, paIsOrigin ? dest : origin)) return null;
        fragToHe.set(f.id, heAB);
        for (const x of halvesRead(he)) heToFrag.set(x.id, f.id);
    }
    if (arr.fragmentCount !== planeEdges.length) return null; // a later insertion split an earlier fragment
    if (arr.failure !== null) return null; // K1 refused a pair (ADR-108 K6)

    // --- Match cells to existing mesh faces (identity carriers).
    const beforeStructure = arr.structure();
    if (!curvedStructureOk(arr, beforeStructure)) return null;
    const cellFace = new Map<string, Face | null>();
    const claimed = new Set<string>();
    for (const rec of beforeStructure.cells) {
        let matched: Face | null = null;
        // Fast path: unanimous `he.face` over the non-slit outer darts
        // (sync-authored planes and legacy CCW faces).
        const cyc = beforeStructure.cycles[rec.outerCycle];
        const keys = new Set(cyc.map(dartKey));
        let candidate: Face | null = null;
        let unanimous = true;
        for (const d of cyc) {
            if (keys.has(reverseDartKey(d))) continue; // slit dart
            const he = dartHalfEdge(fragToHe, d);
            if (candidate === null) candidate = he.face;
            else if (candidate !== he.face) {
                unanimous = false;
                break;
            }
        }
        if (unanimous && candidate && planeFaceIds.has(candidate.id) && !claimed.has(candidate.id)) {
            matched = candidate;
        }
        // Containment fallback (legacy faces wound the other way).
        if (!matched) {
            const rep = interiorPoint(rec.cell);
            if (rep) {
                for (const fid of planeFaceIds) {
                    if (claimed.has(fid)) continue;
                    const face = mesh.faces.get(fid);
                    if (face && (frame === SKETCH_FRAME ? faceContainsXY(mesh, face, rep) : faceContainsInFrame(mesh, face, frame, rep))) {
                        matched = face;
                        break;
                    }
                }
            }
        }
        if (matched) claimed.add(matched.id);
        cellFace.set(rec.cell.id, matched);
    }

    // Step 2 — a cell with no face of the plane is a void when a face off
    // the plane bounds it (the footprint of a solid standing on the
    // plane); the entangled sync keeps it one. Any other is not ours.
    const constraintFragIds = new Set<number>();
    for (const id of foreignHalfIds) constraintFragIds.add(heToFrag.get(id)!);
    // Each constraint's ends, for a draw that splits it (step 2).
    const constraintEndpoints = new Map<number, [number, number]>();
    for (const f of arr.allFragments()) if (constraintFragIds.has(f.id)) constraintEndpoints.set(f.id, [f.a, f.b]);
    const voidCellIds = new Set<string>();
    if (entangled) {
        for (const rec of beforeStructure.cells) {
            if (cellFace.get(rec.cell.id)) continue;
            const darts = [rec.outerCycle, ...rec.holeCycles].flatMap((c) => beforeStructure.cycles[c]);
            const foreign = darts.some((d) => foreignHalfIds.has(dartHalfEdge(fragToHe, d).id));
            // `emptyCells`: a loop with no face on its side, to be filled
            // ({@link fillLoopInPlane}); not a void.
            if (!foreign && emptyCells) continue;
            if (!foreign) return null;
            voidCellIds.add(rec.cell.id);
        }
    }

    return {
        mode: 'sketch',
        frame: frame === SKETCH_FRAME ? null : frame,
        constraintFragIds,
        constraintEndpoints,
        constraintVids: new Set(),
        prePassThroughVids: new Set(),
        foreignHalfIds,
        arr,
        planeTol,
        fragToHe,
        heToFrag,
        vidToVertex,
        vertexToVid,
        planeFaceIds,
        cellFace,
        voidCellIds,
        beforeStructure,
        anchors: anchors.size > 0 ? anchors : undefined,
    };
}

// ---------------------------------------------------------------------------
// ADR-108 K6 — curves through the arrangement
// ---------------------------------------------------------------------------

/**
 * Ingest one curved mesh edge into an adoption's arrangement, demanding the
 * same 1:1 correspondence as a line (one fragment, one owner, its ends at
 * the edge's vertices). A full circle is ONE fragment from its vertex back
 * to itself, and must be alone at that vertex; its forward dart is mapped
 * to the half on the circle's inside (the disc's half), the one the kernel
 * walks forward.
 */
function ingestCurvedEdge(
    arr: Arrangement2D,
    he: HalfEdge,
    frame: PlaneFrame,
    planeTol: number,
    registerVid: (vid: number, v: Vertex) => boolean,
    fragToHe: Map<number, HalfEdge>,
    heToFrag: Map<string, number>,
): FragmentRec | null {
    const twin = he.twin;
    if (!twin) return refuse('C8');
    const origin = twin.vertex;
    const dest = he.vertex;
    const c2 = curveTo2D(he.curve, origin.position, dest.position, frame, planeTol);
    if (!c2) return null;
    const closed = origin === dest;
    if (closed !== isClosedCurve(c2)) return null; // a closed curve between two vertices, or the reverse
    if (closed && c2.kind !== 'arc') return null; // a closed Bézier: the kernel gives its halves no sense
    const segId = arr.insertCurve(c2);
    if (arr.failure !== null) return null;
    const frags = arr.fragmentsOwnedBy(segId);
    if (frags.length !== 1) return null; // the mesh is not noded at a crossing
    const f = frags[0];
    if (f.ownerCount !== 1) return null; // two mesh edges on one stretch of curve
    const pa = arr.vertexPosition(f.a);
    const pb = arr.vertexPosition(f.b);
    if (!pa || !pb) return refuse('C3');
    const tol = Math.max(arr.weldTolerance(), planeTol);
    const o2 = projectToPlane(frame, origin.position);
    const d2 = projectToPlane(frame, dest.position);
    if (closed) {
        if (f.a !== f.b || !ptNear2(pa, o2, tol)) return null;
        if (!registerVid(f.a, origin)) return null;
        const inside = selfLoopInsideHalf(he);
        fragToHe.set(f.id, inside);
    } else {
        if (f.a === f.b) return null;
        if (!(ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol))) return null; // weld moved an end
        if (!registerVid(f.a, origin)) return null;
        if (!registerVid(f.b, dest)) return null;
        fragToHe.set(f.id, he); // curveTo2D walks t from `he`'s origin
    }
    heToFrag.set(he.id, f.id);
    heToFrag.set(twin.id, f.id);
    return f;
}

/** The half of a self-loop edge on the circle's inside: the one whose face is not holed by it. */
function selfLoopInsideHalf(he: HalfEdge): HalfEdge {
    const twin = he.twin!;
    const isHole = (h: HalfEdge) => h.face !== null && h.face.innerLoops.includes(h);
    if (he.face && !isHole(he)) return he;
    if (twin.face && !isHole(twin)) return twin;
    return isHole(he) ? twin : he;
}

/**
 * Adopt a coplanar face cluster: rebuild the arrangement from the
 * cluster's plane edges plus any void-resident wires (1:1 wireframe
 * correspondence, as in the sketch adoption), verify no outside
 * half-edge threads into the cluster's loops, and match cells ↔ faces.
 *
 * Second slice (void-carrying clusters): the cell↔face match is no
 * longer required to be a bijection. A bounded cell with no mesh face
 * is admitted as a VOID cell — the disk of an annulus over a
 * through-hole tunnel — iff every dart on its boundary is either a
 * constraint's foreign half (the hole rim, owned by the tunnel walls)
 * or a face-less wire half (void-interior sketch structure). Any other
 * faceless cell → legacy. Void-ness then propagates through the
 * cell-diff (`computeAfterVoids`), so no face is ever fabricated over
 * a hole.
 * @internal
 */
export function adoptFaceCluster(mesh: HalfEdgeMesh, cluster: FaceCluster): Adoption | null {
    const { frame, planeTol } = cluster;
    const arr = new Arrangement2D();
    const fragToHe = new Map<number, HalfEdge>();
    const heToFrag = new Map<string, number>();
    const vidToVertex = new Map<number, Vertex>();
    const vertexToVid = new Map<string, number>();
    const constraintFragIds = new Set<number>();
    const constraintEndpoints = new Map<number, [number, number]>();
    const constraintVids = new Set<number>();
    const registerVid = (vid: number, v: Vertex): boolean => {
        const existingV = vidToVertex.get(vid);
        if (existingV && existingV !== v) return false;
        const existingId = vertexToVid.get(v.id);
        if (existingId !== undefined && existingId !== vid) return false;
        vidToVertex.set(vid, v);
        vertexToVid.set(v.id, vid);
        return true;
    };

    // Void-resident wires (detached sketch structure strictly inside a
    // hole region) are ingested alongside the face-loop edges as plain
    // interior fragments — the arrangement must see them or a routed
    // draw could silently miss a crossing with them.
    // ADR-108 K6: and the detached wire trees floating in the cluster's
    // faces (the sync's own `face = null` output), so the next draw sees them.
    const voidWires = collectVoidRegionWires(mesh, cluster);
    const voidIds = new Set(voidWires.map((h) => h.id));
    for (const he of collectFaceRegionWires(mesh, cluster)) if (!voidIds.has(he.id)) voidWires.push(he);
    const ingest: Array<{ he: HalfEdge; kind: 'interior' | 'constraint' }> = [
        ...cluster.edges,
        ...voidWires.map((he) => ({ he, kind: 'interior' as const })),
    ];

    for (const rec of ingest) {
        const he = rec.he;
        const twin = he.twin;
        if (!twin) return refuse('C8');
        if (he.curve.type !== 'line') {
            // ADR-108 K6: a curved cluster edge (interior or constraint).
            if (!curvedArrangementReady()) return null;
            const f = ingestCurvedEdge(arr, he, frame, planeTol, registerVid, fragToHe, heToFrag);
            if (!f) return null;
            if (rec.kind === 'constraint') {
                constraintFragIds.add(f.id);
                constraintEndpoints.set(f.id, [f.a, f.b]);
                constraintVids.add(f.a);
                constraintVids.add(f.b);
            }
            continue;
        }
        const origin = twin.vertex;
        const dest = he.vertex;
        const o2 = projectToPlane(frame, origin.position);
        const d2 = projectToPlane(frame, dest.position);
        const segId = arr.insertSegment(o2, d2);
        const frags = arr.fragmentsOwnedBy(segId);
        if (frags.length !== 1) return null; // insertion split → mesh not noded
        const f = frags[0];
        if (f.ownerCount !== 1) return null; // collinear duplicate mesh edges
        const pa = arr.vertexPosition(f.a);
        const pb = arr.vertexPosition(f.b);
        if (!pa || !pb) return refuse('C3');
        const tol = Math.max(arr.weldTolerance(), planeTol);
        const paIsOrigin = ptNear2(pa, o2, tol) && ptNear2(pb, d2, tol);
        const pbIsOrigin = ptNear2(pb, o2, tol) && ptNear2(pa, d2, tol);
        if (!paIsOrigin && !pbIsOrigin) return null; // weld moved an endpoint
        // Edge shorter than tol: both correspondences hold, so the
        // recorded fragToHe orientation would be a guess — and in
        // cluster mode that orientation feeds isClusterDirection's
        // foreign-dart discrimination. Ambiguous ⇒ legacy (review).
        if (paIsOrigin && pbIsOrigin) return null;
        const heAB = paIsOrigin ? he : twin;
        if (!registerVid(f.a, paIsOrigin ? origin : dest)) return null;
        if (!registerVid(f.b, paIsOrigin ? dest : origin)) return null;
        fragToHe.set(f.id, heAB);
        heToFrag.set(he.id, f.id);
        heToFrag.set(twin.id, f.id);
        if (rec.kind === 'constraint') {
            constraintFragIds.add(f.id);
            constraintEndpoints.set(f.id, [f.a, f.b]);
            constraintVids.add(f.a);
            constraintVids.add(f.b);
        }
    }
    if (arr.fragmentCount !== ingest.length) return null;
    if (arr.failure !== null) return null; // K1 refused a pair (ADR-108 K6)

    // Threading purity: no outside half-edge threads into cluster
    // loops OR into an ingested void wire (an outside wire chained to
    // an ingested one at a shared vertex would be orphaned by the
    // re-threading — bail instead). Symmetric: an ingested wire must
    // not thread out to a non-ingested half either.
    const oursHalfIds = new Set(cluster.loopDartIds);
    for (const he of voidWires) {
        oursHalfIds.add(he.id);
        oursHalfIds.add(he.twin!.id);
    }
    const entangled = (halves: Iterable<HalfEdge>): boolean => {
        let tangle = false;
        for (const h of halves) {
            const ours = oursHalfIds.has(h.id);
            const nextOurs = h.next !== null && oursHalfIds.has(h.next.id);
            const prevOurs = h.prev !== null && oursHalfIds.has(h.prev.id);
            if (ours) {
                // ADR-109 phase 4 — a detached void wire threads into
                // nothing; it is in the rings only.
                if (isDetachedWire(h)) continue;
                // Cluster loop halves thread within the cluster by
                // construction (collectCluster walked them); wires must too
                // (a null or outward pointer means foreign entanglement).
                if (!nextOurs || !prevOurs) { tangle = true; break; }
            } else if (nextOurs || prevOurs) {
                tangle = true;
                break;
            }
        }
        return tangle;
    };
    // A half threading into one of ours ends where that one starts, or
    // starts where it ends: it is in the ring at one of our vertices. Read
    // those rings, not every half-edge (seconds a draw on a large model).
    const oursVertices = new Set<Vertex>();
    for (const id of oursHalfIds) {
        const h = mesh.halfEdges.get(id);
        if (!h) continue;
        oursVertices.add(h.vertex);
        if (h.twin) oursVertices.add(h.twin.vertex);
    }
    const ringHalves = halfEdgesAt(mesh, oursVertices);
    const tangled = entangled(ringHalves ?? mesh.halfEdges.values());
    if (ringHalves && CHECK_LOCAL_READS && entangled(mesh.halfEdges.values()) !== tangled) {
        throw new Error(`adoptFaceCluster: the ring read found ${tangled ? '' : 'no '}entanglement, the whole mesh ${tangled ? 'none' : 'some'}`);
    }
    if (tangled) return refuse('C11');

    // Cell ↔ face matching. Every cluster face must match exactly one
    // cell; leftover cells go through the void-admission check below.
    const beforeStructure = arr.structure();
    if (!curvedStructureOk(arr, beforeStructure)) return null;
    if (beforeStructure.cells.length < cluster.faceIds.size) return refuse('C12');
    const cellFace = new Map<string, Face | null>();
    const claimed = new Set<string>();
    const unmatched: (typeof beforeStructure.cells)[number][] = [];
    for (const rec of beforeStructure.cells) {
        let matched: Face | null = null;
        // Fast path: unanimous `he.face` over the non-slit outer darts.
        const cyc = beforeStructure.cycles[rec.outerCycle];
        const keys = new Set(cyc.map(dartKey));
        let candidate: Face | null = null;
        let unanimous = true;
        for (const d of cyc) {
            if (keys.has(reverseDartKey(d))) continue; // slit dart
            const half = dartHalfEdge(fragToHe, d);
            if (candidate === null) candidate = half.face;
            else if (candidate !== half.face) {
                unanimous = false;
                break;
            }
        }
        if (
            unanimous &&
            candidate &&
            cluster.faceIds.has(candidate.id) &&
            !claimed.has(candidate.id)
        ) {
            matched = candidate;
        }
        // Containment fallback (frame-projected).
        if (!matched) {
            const rep = interiorPoint(rec.cell);
            if (rep) {
                for (const fid of cluster.faceIds) {
                    if (claimed.has(fid)) continue;
                    const face = mesh.faces.get(fid);
                    if (face && faceContainsInFrame(mesh, face, frame, rep)) {
                        matched = face;
                        break;
                    }
                }
            }
        }
        if (!matched) {
            unmatched.push(rec); // void candidate — admission check below
            continue;
        }
        claimed.add(matched.id);
        cellFace.set(rec.cell.id, matched);
    }
    if (claimed.size !== cluster.faceIds.size) return refuse('C12');

    // Void admission (second slice): an unmatched bounded cell is a
    // genuine void — the disk of an annulus over a through-hole — iff
    // every dart on its boundary (outer + hole contours) is either a
    // constraint's FOREIGN half (the hole rim, owned by non-coplanar
    // tunnel geometry) or a face-less WIRE half (void-interior sketch
    // structure). Any other faceless cell means the matching failed or
    // the mesh disagrees with the arrangement → legacy.
    const voidCellIds = new Set<string>();
    for (const rec of unmatched) {
        for (const ci of [rec.outerCycle, ...rec.holeCycles]) {
            for (const d of beforeStructure.cycles[ci]) {
                const half = dartHalfEdge(fragToHe, d);
                if (half.face !== null && !cluster.foreignHalfIds.has(half.id)) {
                    return null;
                }
            }
        }
        voidCellIds.add(rec.cell.id);
        cellFace.set(rec.cell.id, null);
    }

    const degree = new Map<number, number>();
    for (const f of arr.allFragments()) {
        degree.set(f.a, (degree.get(f.a) ?? 0) + 1);
        degree.set(f.b, (degree.get(f.b) ?? 0) + 1);
    }
    const prePassThroughVids = new Set<number>();
    for (const vid of constraintVids) if (degree.get(vid) === 2) prePassThroughVids.add(vid);

    return {
        mode: 'cluster',
        frame,
        constraintFragIds,
        constraintEndpoints,
        constraintVids,
        prePassThroughVids,
        foreignHalfIds: cluster.foreignHalfIds,
        arr,
        planeTol,
        fragToHe,
        heToFrag,
        vidToVertex,
        vertexToVid,
        planeFaceIds: cluster.faceIds,
        cellFace,
        voidCellIds,
        beforeStructure,
    };
}
