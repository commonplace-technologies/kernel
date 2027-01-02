/**
 * The part of a plane a draw can reach (ADR-080 Phase 3): the vertices a
 * local adoption takes, read through the spatial index and remembered
 * until the mesh changes, and the half-edges its purity scan reads.
 *
 * Split out of `ClusterAdoption.ts` (the file-size cap).
 * @internal
 */
import { CHECK_LOCAL_READS, boxAround, cellsNearBox, halfEdgesAt, halfEdgesNearBox, inMeshOrder, verticesNearBox } from '../half-edge/LocalReach';
import { JournalMap, type JournalReader } from '../half-edge/KernelJournal';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { type Pt } from './predicates';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { collectVertexFans } from '../half-edge/RadialRingCore';
import { projectToPlane, type PlaneFrame } from './PlanarClusters';
import { UNIT_ZERO } from '../math/tolerances/basis';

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
 * @internal
 */
export function verticesNearDraw(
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

/** The box `[min, max]` swept along `normal` (a world axis) across `bounds`. */
function slabOf(min: Vector3, max: Vector3, normal: Vector3, bounds: { min: Vector3; max: Vector3 }): [Vector3, Vector3] {
    const lo = min.clone(), hi = max.clone();
    for (const a of ['x', 'y', 'z'] as const) {
        if (Math.abs(normal[a]) < 1 - UNIT_ZERO) continue;
        lo[a] = Math.min(lo[a], bounds.min[a]);
        hi[a] = Math.max(hi[a], bounds.max[a]);
    }
    return [lo, hi];
}

/** The faces of the half-edges near the box (`halfEdgesNearBox`), in the mesh's order; `null` when the index cannot serve. */
function facesNearBox(mesh: HalfEdgeMesh, min: Vector3, max: Vector3): Face[] | null {
    const hs = halfEdgesNearBox(mesh, min, max);
    if (!hs) return null;
    const out: Face[] = [];
    const seen = new Set<Face>();
    for (const h of hs) if (h.face && !seen.has(h.face)) { seen.add(h.face); out.push(h.face); }
    return out;
}

/** The vertices of every loop of `face`, in loop order. */
function loopVertices(face: Face): Vertex[] {
    const out: Vertex[] = [];
    for (const loop of [face.outerLoop, ...face.innerLoops]) {
        let g: HalfEdge | null = loop;
        let steps = 0;
        while (g) {
            out.push(g.vertex);
            g = g.next;
            if (g === loop || ++steps > LOOP_WALK_BOUND) break;
        }
    }
    return out;
}

/**
 * The fewest vertices a model has before {@link verticesNearDrawLocal}
 * reads a plane whole instead of a slab through it: on a smaller one a
 * slab's cells cost little, and the pieces far from the draw are not built.
 */
const WHOLE_PLANE_READ_MIN = 4096;

/** The most steps {@link loopVertices} walks a loop that does not close. */
const LOOP_WALK_BOUND = 1 << 20;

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
    readFaces: ((min: Vector3, max: Vector3) => readonly Face[] | null) | null = (min, max) => facesNearBox(mesh, min, max),
): NearDraw | undefined {
    if (!alongAxis(frame.normal) || !alongAxis(frame.u) || !alongAxis(frame.v)) return undefined;
    const bounds = mesh.spatialIndex.occupiedBounds();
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
            // (Every fan: sheets that share an edge at `x` can each have
            // a ring of their own there.)
            for (const h of collectVertexFans(x, bound, 'verticesNearDraw').flat()) {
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
            }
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
    // Whether every vertex in the plane has been read (and so every piece
    // built): nothing is left for a band to find.
    let readEvery = false;
    const readBand = (): boolean => {
        if (readEvery) return true;
        const across = (box[2] - box[0]) * (ext[3] - ext[1]) <= (box[3] - box[1]) * (ext[2] - ext[0]) ? 0 : 1;
        const lo = box[across] - tol, hi = box[across + 2] + tol;
        const done = read[across];
        if (lo >= done[0] && hi <= done[1]) return true;
        const band: [number, number, number, number] = across === 0
            ? [lo, Math.min(ext[1], box[1]) - tol, hi, Math.max(ext[3], box[3]) + tol]
            : [Math.min(ext[0], box[0]) - tol, lo, Math.max(ext[2], box[2]) + tol, hi];
        const { min, max } = worldBoxOf(frame, band, tol);
        const slabBox = slabOf(min, max, frame.normal, bounds);
        if (readFaces && mesh.vertices.size >= WHOLE_PLANE_READ_MIN && cellsNearBox(mesh, ...slabBox) > mesh.vertices.size) {
            // On a large model, the slab holds more cells than the model
            // has vertices (the plane of a large solid's side, whose slab
            // runs through the whole solid: a line on it,
            // https://github.com/commonplace-technologies/kernel/issues/1378):
            // every vertex in the plane is read instead, and every
            // piece built. The pieces taken are those the bands would have
            // found, as the walk of the whole mesh takes
            // ({@link verticesNearDraw}).
            readEvery = true;
            for (const v of mesh.vertices.values()) if (!pieceOf.has(v) && v.halfEdge && onPlane(v)) build(v);
            return true;
        }
        const vs = readBox(min, max);
        // A face off the plane joins the corners it has in the plane into
        // one piece, which crosses the band along the face's chord with
        // no vertex or edge of the plane in the band (a prism's base
        // through a plane its corners lie in: fuzz hunt bucket
        // 93cfbdc164). The face's loop runs from one side of the band to
        // the other, so it has an edge in the slab the band sweeps along
        // the plane's normal: those faces are read too.
        const slab = readFaces ? readFaces(...slabBox) : [];
        if (vs && slab) {
            read[across] = [Math.min(done[0], lo), Math.max(done[1], hi)];
            for (const v of vs) if (!pieceOf.has(v) && v.halfEdge && onPlane(v)) build(v);
            for (const face of slab) {
                if (walked.has(face)) continue;
                const seed = loopVertices(face).find((v) => !pieceOf.has(v) && v.halfEdge && onPlane(v));
                if (seed) build(seed);
            }
        }
        return vs !== null && slab !== null;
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
    /**
     * The slabs read ({@link facesNearBox}), by their box, kept the same
     * way: a slab across a large connected solid holds most of its faces
     * (https://github.com/commonplace-technologies/kernel/issues/1378), and each plane a draw ranks reads it again.
     */
    readonly slabs: Map<string, readonly Face[] | null>;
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
        memo = { reader: mesh.journal.listen(), moves: -1, cellSize: NaN, indexEdits: -1, answers: new Map(), bands: new Map(), slabs: new Map() };
        nearDrawMemos.set(mesh, memo);
    }
    const read = memo.reader.read();
    if (read.untracked || read.entities.length > 0 || memo.moves !== mesh.journal.positionWrites
        || memo.cellSize !== mesh.spatialIndex.cellSize || memo.indexEdits !== mesh.spatialIndex.edits
        || memo.answers.size >= NEAR_DRAW_MEMO_SIZE
        || memo.bands.size >= NEAR_DRAW_MEMO_SIZE || memo.slabs.size >= NEAR_DRAW_MEMO_SIZE) {
        memo.answers.clear();
        memo.bands.clear();
        memo.slabs.clear();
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
    const slabs = memo.slabs;
    const slabsNow = new Map<string, readonly Face[] | null>();
    const readFaces = (min: Vector3, max: Vector3): readonly Face[] | null => {
        const at = `${min.x},${min.y},${min.z},${max.x},${max.y},${max.z}`;
        const kept = slabsNow.get(at) ?? slabs.get(at);
        if (kept !== undefined) return kept;
        const faces = facesNearBox(mesh, min, max);
        slabsNow.set(at, faces);
        return faces;
    };
    const answer = verticesNearDrawLocal(mesh, frame, onPlane, near, tol, readBox, readFaces);
    if (mesh.spatialIndex.edits !== memo.indexEdits || mesh.spatialIndex.cellSize !== memo.cellSize) {
        // The read settled the index (its first query since an edit files
        // the edit), part way through: nothing kept stands, this answer
        // included. The next read is of the index as it now is.
        memo.answers.clear();
        bands.clear();
        slabs.clear();
        memo.indexEdits = mesh.spatialIndex.edits;
        memo.cellSize = mesh.spatialIndex.cellSize;
        return answer;
    }
    for (const [at, vs] of readNow) bands.set(at, vs);
    for (const [at, faces] of slabsNow) slabs.set(at, faces);
    if (answer && !answer.curved) memo.answers.set(key, answer);
    return answer;
}

/**
 * The half-edges a local adoption's purity scan reads: those at the
 * vertices taken, and every half-open one with an end in the plane, in
 * the mesh's order. `null` when the order cannot be read.
 * @internal
 */
export function edgesForLocalScan(mesh: HalfEdgeMesh, vertices: readonly Vertex[], inPlane: (v: Vertex) => boolean): HalfEdge[] | null {
    const at = halfEdgesAt(mesh, vertices);
    if (!at) return at;
    const open: HalfEdge[] = [];
    for (const he of mesh.openHalfEdges()) if (inPlane(he.vertex)) open.push(he);
    return open.length === 0 ? at : inMeshOrder(new Set([...at, ...open]));
}
