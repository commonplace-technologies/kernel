/**
 * A void moving through a composite, cut in place (ADR-007 Phase 4b).
 *
 * While a drag moves one void among many, the composer keeps the cut of
 * the others (`stillCut`) and cuts only the moving one each frame. The
 * whole result was still rebuilt from manifold's triangles every frame,
 * which costs in proportion to the composite, not to the void. Here the
 * last frame's mesh is kept and only what lies in a box around the void
 * changes.
 *
 * The box holds the void now and its walls last frame, with a margin.
 * The composite less the moving void is composed inside the box alone
 * (the local mesh). Every face of the composite the box holds whole is
 * taken out, and the local mesh's faces that the box holds whole (its
 * walls) go in. A face the box cuts (a host) keeps what lies outside the
 * box and takes the local mesh's pieces of it inside: each of its loops
 * is cut where it crosses the box, and joined to the pieces' boundary
 * where that meets the box at the same points. The edge that crosses the
 * box is one edge again, from the host's vertex outside to the piece's
 * first vertex inside. So a void may cross a face's outline (the wall's
 * edge), or the facets of a curved face, as well as open a hole in it.
 *
 * Anything the splice cannot match (a vertex on the box's surface, a
 * crossing point no piece meets, a face that comes out in two) returns
 * `null`, and the caller rebuilds the whole composite as before.
 *
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { writeRingFromThreading } from './VertexRing';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { hostEnvVar } from '../hostEnvironment';
import { hypot2 } from '../math/hypot';

function loopOf(head: HalfEdge, bound: number): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = head;
    do {
        if (!h || out.length > bound) return null;
        out.push(h);
        h = h.next;
    } while (h !== head);
    return out;
}

function loopsOf(face: Face): HalfEdge[] {
    return face.outerLoop ? [face.outerLoop, ...face.innerLoops] : [...face.innerLoops];
}

function originOf(h: HalfEdge): Vertex {
    return h.prev ? h.prev.vertex : h.twin!.vertex;
}

/**
 * A box, and how near its surface a point counts as on it.
 * @internal
 */
export interface CarveBox {
    lo: readonly number[];
    hi: readonly number[];
    tol: number;
}

const INSIDE = 0, OUTSIDE = 1, ON = 2;

function sideOf(p: Vector3, box: CarveBox): number {
    const { lo, hi, tol } = box;
    const c = [p.x, p.y, p.z];
    let inside = true;
    for (let a = 0; a < 3; a++) {
        if (c[a] < lo[a] - tol || c[a] > hi[a] + tol) return OUTSIDE;
        if (c[a] <= lo[a] + tol || c[a] >= hi[a] - tol) inside = false;
    }
    return inside ? INSIDE : ON;
}

/** Where the segment `p`→`q` is inside the box grown by `d` (shrunk when negative), as parameters. */
function clipSegment(p: Vector3, q: Vector3, box: CarveBox, d: number): [number, number] | null {
    const a = [p.x, p.y, p.z], b = [q.x, q.y, q.z];
    let t0 = 0, t1 = 1;
    for (let k = 0; k < 3; k++) {
        const l = box.lo[k] - d, h = box.hi[k] + d;
        const dv = b[k] - a[k];
        if (dv === 0) {
            if (a[k] <= l || a[k] >= h) return null;
            continue;
        }
        let ta = (l - a[k]) / dv, tb = (h - a[k]) / dv;
        if (ta > tb) [ta, tb] = [tb, ta];
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 >= t1) return null;
    }
    return [t0, t1];
}

function lerp(p: Vector3, q: Vector3, t: number): Vector3 {
    return new Vector3().lerpVectors(p, q, t);
}

/** The Newell normal of a loop, in its order (not unit): along the face's normal for an outer loop. */
function loopNormal(loop: readonly HalfEdge[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < loop.length; i++) {
        const p = loop[(i + loop.length - 1) % loop.length].vertex.position;
        const q = loop[i].vertex.position;
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return n;
}

/**
 * A flat face's plane: its unit normal and offset.
 * @internal
 */
export interface FacePlane {
    n: Vector3;
    d: number;
}

/**
 * The plane of `face`'s outer loop, or `null` when it has none.
 * @internal
 */
export function planeOfFace(face: Face, bound: number): FacePlane | null {
    if (!face.outerLoop) return null;
    const loop = loopOf(face.outerLoop, bound);
    if (!loop || loop.length < 3) return null;
    const n = loopNormal(loop);
    const len = n.length();
    if (!(len > 0)) return null;
    n.divideScalar(len);
    let d = 0;
    for (const h of loop) d += n.dot(h.vertex.position);
    return { n, d: d / loop.length };
}

/** Is `q` within `tol` of the line through `a` and `b`? */
function onLine(a: Vector3, b: Vector3, q: Vector3, tol: number): boolean {
    const ab = new Vector3().subVectors(b, a);
    const l2 = ab.lengthSq();
    if (!(l2 > 0)) return false;
    const aq = new Vector3().subVectors(q, a);
    const t = aq.dot(ab) / l2;
    return aq.sub(ab.multiplyScalar(t)).length() <= tol;
}

/** Is `p` inside the polygon `loop`, seen along `n`? */
function insideLoop(p: Vector3, loop: readonly HalfEdge[], n: Vector3): boolean {
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    const v = new Vector3().crossVectors(n, u);
    const px = p.dot(u), py = p.dot(v);
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i].vertex.position, b = loop[j].vertex.position;
        const ax = a.dot(u), ay = a.dot(v), bx = b.dot(u), by = b.dot(v);
        if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside;
}

/**
 * Where one loop of a face runs through the box: from the face's vertex
 * `u` outside it, in at `entry`, through the box's inside vertices, and
 * out at `exit` to the vertex `w` outside again.
 */
interface Span {
    face: Face;
    edges: HalfEdge[];
    u: Vertex;
    w: Vertex;
    entry: Vector3;
    exit: Vector3;
}

/** A face of the composite the box cuts: its loops through the box, those inside it, and those it leaves alone. */
interface OldCut {
    face: Face;
    spans: Span[];
    dropped: HalfEdge[][];
    kept: HalfEdge[];
    outerKept: boolean;
}

/**
 * Cut `face`'s loops at the box. `undefined` when no loop reaches into
 * it; `null` when a vertex is on its surface or an edge grazes it.
 */
function cutOldFace(face: Face, box: CarveBox, bound: number): OldCut | null | undefined {
    const spans: Span[] = [];
    const dropped: HalfEdge[][] = [];
    const kept: HalfEdge[] = [];
    let outerKept = false;
    for (const head of loopsOf(face)) {
        const loop = loopOf(head, bound);
        if (!loop) return null;
        const n = loop.length;
        // side[i]: of loop[i]'s end.
        const side = new Array<number>(n);
        let anyOutside = -1, anyInside = false;
        for (let i = 0; i < n; i++) {
            side[i] = sideOf(loop[i].vertex.position, box);
            if (side[i] === ON) return null;
            if (side[i] === OUTSIDE) anyOutside = i;
            else anyInside = true;
        }
        if (anyOutside < 0) {
            dropped.push(loop);
            continue;
        }
        // Walk from just after an outside vertex, cutting the loop at
        // every vertex outside the box.
        const loopSpans: Span[] = [];
        let run: HalfEdge[] = [];
        for (let k = 1; k <= n; k++) {
            const i = (anyOutside + k) % n;
            run.push(loop[i]);
            if (side[i] !== OUTSIDE) continue;
            const first = run[0], last = run[run.length - 1];
            const u = originOf(first), w = last.vertex;
            if (run.length === 1) {
                const grown = clipSegment(u.position, w.position, box, box.tol);
                if (grown) {
                    if (!clipSegment(u.position, w.position, box, -box.tol)) return null;
                    const t = clipSegment(u.position, w.position, box, 0)!;
                    loopSpans.push({ face, edges: run, u, w, entry: lerp(u.position, w.position, t[0]), exit: lerp(u.position, w.position, t[1]) });
                }
            } else {
                const tIn = clipSegment(u.position, first.vertex.position, box, 0);
                const tOut = clipSegment(originOf(last).position, w.position, box, 0);
                if (!tIn || !tOut) return null;
                loopSpans.push({
                    face, edges: run, u, w,
                    entry: lerp(u.position, first.vertex.position, tIn[0]),
                    exit: lerp(originOf(last).position, w.position, tOut[1]),
                });
            }
            run = [];
        }
        if (loopSpans.length === 0) {
            if (anyInside) return null;
            kept.push(head);
            if (head === face.outerLoop) outerKept = true;
            continue;
        }
        spans.push(...loopSpans);
    }
    if (spans.length === 0 && dropped.length === 0) return undefined;
    return { face, spans, dropped, kept, outerKept };
}

/** A run of a piece's boundary between two places it meets the box. */
interface Arc {
    piece: Face;
    edges: HalfEdge[];
    start: Vector3;
    end: Vector3;
}

/** A face of the local mesh the box cuts: its boundary's runs inside the box, and its loops clear of the box's faces. */
interface PieceCut {
    piece: Face;
    arcs: Arc[];
    inside: HalfEdge[][];
}

function cutPiece(piece: Face, isClip: (h: HalfEdge) => boolean, bound: number): PieceCut | null {
    const arcs: Arc[] = [];
    const inside: HalfEdge[][] = [];
    for (const head of loopsOf(piece)) {
        const loop = loopOf(head, bound);
        if (!loop) return null;
        const n = loop.length;
        const c = loop.findIndex(isClip);
        if (c < 0) {
            inside.push(loop);
            continue;
        }
        let run: HalfEdge[] = [];
        for (let k = 1; k <= n; k++) {
            const h = loop[(c + k) % n];
            if (!isClip(h)) {
                run.push(h);
                continue;
            }
            if (run.length > 0) {
                arcs.push({ piece, edges: run, start: originOf(run[0]).position.clone(), end: run[run.length - 1].vertex.position.clone() });
                run = [];
            }
        }
    }
    return { piece, arcs, inside };
}

/**
 * What a frame cut in place changes, checked and ready to commit: the
 * composite's faces the box holds whole and the parts of the hosts'
 * loops inside it go out; the local mesh's walls and the pieces' runs
 * go in, joined to the hosts at the box.
 * @internal
 */
export interface SplicePlan {
    removedFaces: Face[];
    removedHalfEdges: HalfEdge[];
    removedVertices: Vertex[];
    walls: Face[];
    moved: HalfEdge[];
    addedVertices: Vertex[];
    /**
     * Each face the box cuts, after the splice: its loops, the face of
     * the composite it comes from, and the local mesh's pieces of it.
     * `isNew` when it is one of those pieces (a face the void parted).
     */
    hosts: { face: Face; outer: HalfEdge; inner: HalfEdge[]; from: Face; pieces: Face[]; isNew: boolean }[];
    /** Faces of the composite the splice joins into another. */
    dissolved: Face[];
    /** The pieces' half-edges, by the host they join. */
    faceOf: Map<HalfEdge, Face>;
    /** Half-edges whose `next` the splice sets. */
    relink: Map<HalfEdge, HalfEdge>;
    /** The composite's vertices the splice joins a piece to. */
    joined: Vertex[];
}

/**
 * Plan the splice of the local mesh `local` into `mesh` at `box`.
 * `removed` holds the composite's faces the box holds whole; `cut` the
 * others whose bounds reach the box. `isClipFace` names the local mesh's
 * faces on the box. `hostCandidates` lists the composite's faces a piece
 * of the local mesh may belong to (same source, same plane). Only
 * `local` is written to; `null` when the splice does not match.
 * @internal
 */
export function planSplice(
    mesh: HalfEdgeMesh,
    removed: ReadonlySet<Face>,
    cut: Iterable<Face>,
    local: HalfEdgeMesh,
    isClipFace: (f: Face) => boolean,
    hostCandidates: (piece: Face) => Face[] | null,
    box: CarveBox,
): SplicePlan | null {
    const bound = mesh.halfEdges.size + 1;
    const localBound = local.halfEdges.size + 1;

    // The composite's side: what goes out.
    const removedHalfEdges: HalfEdge[] = [];
    const removedVertices = new Set<Vertex>();
    const removedSet = new Set<HalfEdge>();
    const drop = (h: HalfEdge) => {
        removedHalfEdges.push(h);
        removedSet.add(h);
    };
    for (const f of removed) {
        for (const head of loopsOf(f)) {
            const loop = loopOf(head, bound);
            if (!loop) return null;
            for (const h of loop) {
                drop(h);
                removedVertices.add(h.vertex);
            }
        }
    }
    const oldCuts = new Map<Face, OldCut>();
    for (const f of cut) {
        if (removed.has(f)) continue;
        const c = cutOldFace(f, box, bound);
        if (c === null) return null;
        if (!c) continue;
        oldCuts.set(f, c);
        for (const loop of c.dropped) {
            for (const h of loop) {
                drop(h);
                removedVertices.add(h.vertex);
            }
        }
        for (const s of c.spans) {
            for (let i = 0; i < s.edges.length; i++) {
                drop(s.edges[i]);
                if (i < s.edges.length - 1) removedVertices.add(s.edges[i].vertex);
            }
        }
    }
    // Whatever goes out goes out with its twin.
    for (const h of removedHalfEdges) if (!h.twin || !removedSet.has(h.twin)) return null;

    // The local side: walls whole, pieces cut at the box.
    const isClip = (h: HalfEdge) => !!h.twin?.face && isClipFace(h.twin.face);
    const walls: Face[] = [];
    const pieces: PieceCut[] = [];
    for (const f of local.faces.values()) {
        if (isClipFace(f)) continue;
        let onBox = false;
        for (const head of loopsOf(f)) {
            let h = head;
            let steps = 0;
            do {
                if (isClip(h)) { onBox = true; break; }
                h = h.next!;
                if (++steps > localBound) return null;
            } while (h !== head);
            if (onBox) break;
        }
        if (!onBox) {
            walls.push(f);
            continue;
        }
        const pc = cutPiece(f, isClip, localBound);
        if (!pc) return null;
        pieces.push(pc);
    }

    // Join the pieces to the composite's faces where they meet the box:
    // each arc enters where a span of a face it may belong to enters, and
    // leaves where one leaves. A piece joined to two faces makes them one
    // (the void has moved off the strip that parted them), and one face
    // may come out as two (the void now parts it).
    const tol = box.tol;
    const near = (a: Vector3, b: Vector3) => a.distanceToSquared(b) <= tol * tol;
    const entryArc = new Map<Span, Arc>();
    const exitSpan = new Map<Arc, Span>();
    const exitUsed = new Set<Span>();
    const parent = new Map<Face, Face>();
    const find = (f: Face): Face => {
        let r = f;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(f, r);
        return r;
    };
    const union = (a: Face, b: Face) => {
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent.set(ra, rb);
    };
    for (const pc of pieces) {
        const candidates = hostCandidates(pc.piece)?.filter((c) => !removed.has(c));
        if (!candidates || candidates.length === 0) return null;
        if (pc.arcs.length === 0) {
            if (candidates.length !== 1) return null;
            union(pc.piece, candidates[0]);
            continue;
        }
        for (const arc of pc.arcs) {
            let se: Span | null = null, sx: Span | null = null;
            for (const c of candidates) {
                for (const s of oldCuts.get(c)?.spans ?? []) {
                    if (near(s.entry, arc.start)) {
                        if (se) return null;
                        se = s;
                    }
                    if (near(s.exit, arc.end)) {
                        if (sx) return null;
                        sx = s;
                    }
                }
            }
            if (!se || !sx || entryArc.has(se) || exitUsed.has(sx)) return null;
            entryArc.set(se, arc);
            exitSpan.set(arc, sx);
            exitUsed.add(sx);
            union(pc.piece, se.face);
            union(pc.piece, sx.face);
        }
    }
    for (const oc of oldCuts.values()) for (const s of oc.spans) if (!entryArc.has(s) || !exitUsed.has(s)) return null;

    const pieceFaces = new Set(pieces.map((pc) => pc.piece));
    const groups = new Map<Face, { faces: Face[]; pieces: PieceCut[] }>();
    const groupOf = (f: Face) => {
        const r = find(f);
        let g = groups.get(r);
        if (!g) groups.set(r, g = { faces: [], pieces: [] });
        return g;
    };
    const cutFaces = new Set<Face>(oldCuts.keys());
    for (const f of parent.keys()) if (!pieceFaces.has(f)) cutFaces.add(f);
    for (const f of cutFaces) groupOf(f).faces.push(f);
    for (const pc of pieces) groupOf(pc.piece).pieces.push(pc);

    const moved: HalfEdge[] = [];
    for (const w of walls) {
        for (const head of loopsOf(w)) {
            const loop = loopOf(head, localBound);
            if (!loop) return null;
            moved.push(...loop);
        }
    }
    for (const pc of pieces) {
        for (const arc of pc.arcs) moved.push(...arc.edges);
        for (const loop of pc.inside) moved.push(...loop);
    }
    const movedSet = new Set(moved);
    for (const h of moved) if (!h.twin || !movedSet.has(h.twin)) return null;

    // The edge that crosses the box ends at the face's vertex outside it
    // (its twin, the next arc's first edge, starts there).
    const joined = new Set<Vertex>();
    for (const [arc, sx] of exitSpan) {
        const last = arc.edges[arc.edges.length - 1];
        if (!onLine(originOf(last).position, sx.w.position, arc.end, tol)) return null;
        last.vertex = sx.w;
        joined.add(sx.w);
    }
    for (const [se, arc] of entryArc) {
        const first = arc.edges[0];
        if (first.twin?.vertex !== se.u) return null;
        if (!onLine(se.u.position, first.vertex.position, arc.start, tol)) return null;
    }
    // Threading: a loop runs out of a span's predecessor into the arc that
    // enters there, and out of an arc's last edge into what follows the
    // span it leaves by.
    const relink = new Map<HalfEdge, HalfEdge>();
    const spanStarting = new Map<HalfEdge, Span>();
    for (const oc of oldCuts.values()) for (const s of oc.spans) spanStarting.set(s.edges[0], s);
    for (const s of spanStarting.values()) {
        const pred = s.edges[0].prev!;
        if (!removedSet.has(pred)) relink.set(pred, entryArc.get(s)!.edges[0]);
    }
    for (const [arc, sx] of exitSpan) {
        const after = sx.edges[sx.edges.length - 1].next!;
        const s = removedSet.has(after) ? spanStarting.get(after) : undefined;
        if (removedSet.has(after) && !s) return null;
        relink.set(arc.edges[arc.edges.length - 1], s ? entryArc.get(s)!.edges[0] : after);
    }
    const nextOf = (h: HalfEdge) => relink.get(h) ?? h.next!;

    // Each group's loops: the ones the box left alone, and the ones the
    // splice traces. A loop along the faces' normal bounds a face; each
    // other loop is a hole in the one that holds it.
    const hosts: SplicePlan['hosts'] = [];
    const dissolved: Face[] = [];
    const faceOf = new Map<HalfEdge, Face>();
    for (const g of groups.values()) {
        const plane = planeOfFace(g.faces[0], bound);
        if (!plane) return null;
        const members = new Set<Face>([...g.faces, ...g.pieces.map((pc) => pc.piece)]);
        const outers: { head: HalfEdge; loop: HalfEdge[] | null; keeper: Face | null }[] = [];
        const inners: { head: HalfEdge; loop: HalfEdge[] | null; keeper: Face | null }[] = [];
        for (const f of g.faces) {
            const oc = oldCuts.get(f);
            if (!oc || oc.outerKept) outers.push({ head: f.outerLoop!, loop: null, keeper: f });
            for (const head of oc ? oc.kept : f.innerLoops) if (head !== f.outerLoop) inners.push({ head, loop: null, keeper: oc?.outerKept === false ? null : f });
        }
        const seen = new Set<HalfEdge>();
        const traced: HalfEdge[][] = [];
        for (const pc of g.pieces) {
            for (const arc of pc.arcs) {
                const start = arc.edges[0];
                if (seen.has(start)) continue;
                const loop: HalfEdge[] = [];
                let h = start;
                do {
                    if (seen.has(h) || loop.length > bound + localBound) return null;
                    const owner = movedSet.has(h) ? null : h.face;
                    if (owner && !members.has(owner)) return null;
                    seen.add(h);
                    loop.push(h);
                    h = nextOf(h);
                } while (h !== start);
                traced.push(loop);
            }
            traced.push(...pc.inside);
        }
        for (const loop of traced) {
            if (loopNormal(loop).dot(plane.n) > 0) outers.push({ head: loop[0], loop, keeper: null });
            else inners.push({ head: loop[0], loop, keeper: null });
        }
        if (outers.length === 0) return null;
        // Faces: an outer loop the box left alone keeps its face; the others
        // take the group's other faces, then its pieces.
        const spare = [...g.faces.filter((f) => !outers.some((o) => o.keeper === f)), ...g.pieces.map((pc) => pc.piece)];
        const out = outers.map((o) => ({ face: o.keeper ?? spare.shift()!, outer: o, inner: [] as HalfEdge[] }));
        if (out.some((o) => !o.face)) return null;
        for (const f of spare) if (!pieceFaces.has(f)) dissolved.push(f);
        const outerLoops = out.map((o) => o.outer.loop ?? loopOf(o.outer.head, bound));
        if (outerLoops.some((l) => !l)) return null;
        for (const inner of inners) {
            let k = inner.keeper ? out.findIndex((o) => o.face === inner.keeper && o.outer.keeper === inner.keeper) : -1;
            if (k < 0) {
                if (out.length === 1) k = 0;
                else {
                    const p = (inner.loop ? inner.loop[0] : inner.head).vertex.position;
                    const holders = outerLoops.map((l, i) => (insideLoop(p, l!, plane.n) ? i : -1)).filter((i) => i >= 0);
                    if (holders.length !== 1) return null;
                    k = holders[0];
                }
            }
            out[k].inner.push(inner.head);
            // A loop that changes face (or comes in) is told its face.
            if (inner.loop || inner.keeper !== out[k].face) {
                const loop = inner.loop ?? loopOf(inner.head, bound);
                if (!loop) return null;
                for (const h of loop) faceOf.set(h, out[k].face);
            }
        }
        for (let i = 0; i < out.length; i++) {
            const o = out[i];
            if (o.outer.keeper !== o.face) for (const h of outerLoops[i]!) faceOf.set(h, o.face);
            hosts.push({ face: o.face, outer: o.outer.head, inner: o.inner, from: g.faces[0], pieces: g.pieces.map((pc) => pc.piece), isNew: pieceFaces.has(o.face) });
        }
    }

    const addedVertices = new Set<Vertex>();
    for (const h of moved) if (!joined.has(h.vertex)) addedVertices.add(h.vertex);
    return {
        removedFaces: [...removed],
        removedHalfEdges,
        removedVertices: [...removedVertices],
        walls,
        moved,
        addedVertices: [...addedVertices],
        hosts,
        dissolved,
        faceOf,
        relink,
        joined: [...joined],
    };
}

/**
 * Commit a planned splice to `mesh`. The local mesh it came from is spent.
 * @internal
 */
export function applySplice(mesh: HalfEdgeMesh, plan: SplicePlan): void {
    for (const h of plan.removedHalfEdges) mesh.halfEdges.delete(h.id);
    for (const f of plan.removedFaces) mesh.faces.delete(f.id);
    for (const v of plan.removedVertices) mesh.vertices.delete(v.id);
    for (const v of plan.addedVertices) {
        mesh.vertices.set(v.id, v);
        v.halfEdge = null;
    }
    for (const h of plan.moved) mesh.halfEdges.set(h.id, h);
    for (const w of plan.walls) mesh.faces.set(w.id, w);
    for (const f of plan.dissolved) mesh.faces.delete(f.id);
    for (const [h, face] of plan.faceOf) h.face = face;
    for (const { face, outer, inner, isNew } of plan.hosts) {
        if (isNew) mesh.faces.set(face.id, face);
        face.outerLoop = outer;
        face.innerLoops = inner;
    }
    for (const [h, n] of plan.relink) {
        h.next = n;
        n.prev = h;
    }
    for (const h of plan.moved) {
        const origin = h.twin!.vertex;
        if (origin.halfEdge === null) origin.halfEdge = h;
    }
    for (const v of plan.joined) {
        if (v.halfEdge && mesh.halfEdges.get(v.halfEdge.id) === v.halfEdge) continue;
        v.halfEdge = null;
    }
    for (const h of plan.moved) {
        const origin = h.twin!.vertex;
        if (origin.halfEdge === null) origin.halfEdge = h;
    }
    writeRingFromThreading([...plan.moved, ...plan.relink.keys()]);
}

/** A planar basis on `n`: two unit axes in the plane. */
function basisOf(n: Vector3): [Vector3, Vector3] {
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    return [u, new Vector3().crossVectors(n, u)];
}

/** Do the open segments `ab` and `cd` (in the plane) cross properly? */
function segmentsCross(a: number[], b: number[], c: number[], d: number[], tol: number): boolean {
    const cross = (o: number[], p: number[], q: number[]) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
    const lab = hypot2(b[0] - a[0], b[1] - a[1]), lcd = hypot2(d[0] - c[0], d[1] - c[1]);
    return ((d1 > tol * lab && d2 < -tol * lab) || (d1 < -tol * lab && d2 > tol * lab))
        && ((d3 > tol * lcd && d4 < -tol * lcd) || (d3 < -tol * lcd && d4 > tol * lcd));
}

function insideRing(p: number[], ring: number[][]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
}

function distanceToRing(p: number[], ring: number[][]): number {
    let best = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j], b = ring[i];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
        best = Math.min(best, hypot2(a[0] + t * dx - p[0], a[1] + t * dy - p[1]));
    }
    return best;
}

/**
 * Does a face of the moving void lie on a face of `local` it did not
 * make, over some area? Where two faces coincide, which input face the
 * surface there is credited to depends on how the Boolean was put
 * together, so a local cut and a full rebuild may credit it differently.
 * `voidFaces` are the void's faces as rings of points; `isVoid` names the
 * local faces the void made.
 * @internal
 */
export function voidCoincides(local: HalfEdgeMesh, voidFaces: readonly Vector3[][], isVoid: (f: Face) => boolean, tol: number): boolean {
    const bound = local.halfEdges.size + 1;
    const voidPlanes = voidFaces.map((ring) => {
        const n = new Vector3();
        for (let i = 0; i < ring.length; i++) {
            const p = ring[(i + ring.length - 1) % ring.length], q = ring[i];
            n.x += (p.y - q.y) * (p.z + q.z);
            n.y += (p.z - q.z) * (p.x + q.x);
            n.z += (p.x - q.x) * (p.y + q.y);
        }
        n.normalize();
        return { n, d: n.dot(ring[0]) };
    });
    for (const f of local.faces.values()) {
        if (isVoid(f)) continue;
        const plane = planeOfFace(f, bound);
        if (!plane) continue;
        for (let k = 0; k < voidFaces.length; k++) {
            const vp = voidPlanes[k];
            const dot = vp.n.dot(plane.n);
            if (Math.abs(dot) < 1 - PARAM_RESOLUTION || Math.abs(vp.d - Math.sign(dot) * plane.d) > tol) continue;
            const [u, v] = basisOf(plane.n);
            const to2 = (p: Vector3) => [p.dot(u), p.dot(v)];
            const rings: number[][][] = [];
            for (const head of loopsOf(f)) {
                const loop = loopOf(head, bound);
                if (!loop) return true;
                rings.push(loop.map((h) => to2(h.vertex.position)));
            }
            const voidRing = voidFaces[k].map(to2);
            const strictlyIn = (p: number[]) => insideRing(p, rings[0]) && rings.every((r) => distanceToRing(p, r) > tol)
                && rings.slice(1).every((r) => !insideRing(p, r));
            if (voidRing.some(strictlyIn)) return true;
            for (const r of rings) {
                for (const p of r) if (insideRing(p, voidRing) && distanceToRing(p, voidRing) > tol) return true;
                for (let i = 0; i < r.length; i++) {
                    for (let j = 0; j < voidRing.length; j++) {
                        if (segmentsCross(r[i], r[(i + 1) % r.length], voidRing[j], voidRing[(j + 1) % voidRing.length], tol)) return true;
                    }
                }
            }
        }
    }
    return false;
}

let enabled = hostEnvVar('CPT_LOCAL_CARVE') !== '0';

/**
 * Whether a moving void is cut in place (see the module).
 * @internal
 */
export function localCarveEnabled(): boolean {
    return enabled;
}

/**
 * Tests and benchmarks: restore the previous value afterwards.
 * @internal
 */
export function setUseLocalCarve(on: boolean): void {
    enabled = on;
}
