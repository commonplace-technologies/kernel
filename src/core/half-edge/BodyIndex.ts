/**
 * Which body each vertex and face of a mesh is in, kept up to date from
 * the change journal (`KernelJournal.ts`), so a verb can say what became
 * of the bodies it touched (`VerbBecame.bodies`) at a cost that follows
 * the edit, not the model.
 *
 * A body is a connected component of the vertices and edges (what
 * `KernelQuery.bodies()` finds by union–find, disjoint-set union with
 * path compression, over every half-edge). Its id is the smallest id
 * among its faces, else its half-edges, else its vertices: ids sort by
 * when they were drawn (`EntityId.ts`), so the oldest.
 *
 * ## Keeping it up to date
 *
 * The journal hands over each entity written, added or removed since the
 * last read. Every vertex next to a change is a *seed*: the ends of each
 * half-edge written, each vertex written or added. A change of how the
 * vertices connect rewrites the vertex ring (`rotationNext`) at both ends
 * of the edge it adds, removes or moves, so every piece a body falls into
 * holds a seed. From the seeds a search runs, one breadth-first search
 * per seed taken a step at a time in turn (an interleaved search, as in
 * Even and Shiloach's decremental connectivity): two searches that meet
 * join, and a search that runs out of vertices has found a whole piece.
 * The search stops when one search is left running, which holds
 * everything not yet reached. So an edit that cuts nothing costs about
 * the searches' way to meet, an edit that cuts a body costs about the
 * smaller pieces, and bodies that join move the smaller body's members.
 *
 * ## Never wrong, only slower
 *
 * When the journal answers *untracked* (a reload, an entity it cannot
 * see, a log past its bound) or a ring does not close, the index is
 * built again from every half-edge, and what changed is read by
 * comparing the two by id. Under the kernel's self-checks every update
 * is compared with a fresh build.
 *
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournaledFace, JournaledHalfEdge, JournaledVertex, JournalMap, type JournalReader } from './KernelJournal';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';

/**
 * What became of the bodies an update touched.
 * @internal
 */
export interface BodyChanges {
    /** The ids, before the update, of every body it touched. */
    readonly before: ReadonlySet<string>;
    /** Each body after the update that holds what a touched body left, or new vertices: its id, and the ids before of the touched bodies whose vertices it holds. */
    readonly after: readonly { readonly id: string; readonly from: ReadonlySet<string> }[];
    /** Each face the update removed, with the id before of the body it was in. */
    readonly removedFaces: ReadonlyMap<string, string>;
    /** The id after the update of the body a face is in, or `null`. */
    bodyOfFace(faceId: string): string | null;
}

interface Cell {
    readonly vertices: Set<string>;
    readonly faces: Set<string>;
    /** The smallest face id, or `null` when it must be found again. */
    minFace: string | null;
    /** The body's id, kept current between updates. */
    id: string;
}

class Stale extends Error {}

interface Index {
    readonly reader: JournalReader;
    vertexCell: Map<string, Cell>;
    faceCell: Map<string, Cell>;
    built: boolean;
}

const indexes = new WeakMap<HalfEdgeMesh, Index>();

/**
 * Bring the body index of `mesh` up to date with the writes since the
 * last call, and say what became of the bodies they touched; `null` on
 * the first call (nothing to compare with) or for a mesh the journal
 * does not see. Call it before an edit, so the index holds the model as
 * it was, and again after.
 * @internal
 */
export function updateBodies(mesh: HalfEdgeMesh): BodyChanges | null {
    if (!(mesh.vertices instanceof JournalMap)) return null;
    let index = indexes.get(mesh);
    if (!index) indexes.set(mesh, index = { reader: mesh.journal.listen(), vertexCell: new Map(), faceCell: new Map(), built: false });
    const read = index.reader.read();
    let changes: BodyChanges | null;
    if (read.untracked || !index.built) changes = rebuild(mesh, index);
    else {
        try {
            changes = update(mesh, index, read.entities);
        } catch (e) {
            if (!(e instanceof Stale)) throw e;
            changes = rebuild(mesh, index);
        }
    }
    if (KERNEL_SELF_CHECKS) checkAgainstBuild(mesh, index);
    return changes;
}

/**
 * The id of the body each vertex of `mesh` is in, built from every
 * half-edge (the union–find `KernelQuery.bodies()` runs).
 * @internal
 */
export function buildBodies(mesh: HalfEdgeMesh): { vertexCell: Map<string, Cell>; faceCell: Map<string, Cell> } {
    // Union–find over vertex numbers: object keys and typed arrays, no id strings hashed.
    const number = new Map<Vertex, number>();
    const vertices: Vertex[] = [];
    for (const v of mesh.vertices.values()) { number.set(v, vertices.length); vertices.push(v); }
    const parent = new Int32Array(vertices.length);
    for (let i = 0; i < parent.length; i++) parent[i] = i;
    const find = (x: number): number => {
        while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
        return x;
    };
    for (const h of mesh.halfEdges.values()) {
        const o = h.twin?.vertex ?? h.prev?.vertex ?? null;
        const a = o ? number.get(o) : undefined;
        const b = number.get(h.vertex);
        if (a === undefined || b === undefined) continue;
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent[ra] = rb;
    }
    const cellOf: (Cell | undefined)[] = new Array(vertices.length);
    const cells: Cell[] = [];
    const vertexCell = new Map<string, Cell>();
    for (let i = 0; i < vertices.length; i++) {
        const r = find(i);
        let c = cellOf[r];
        if (!c) { cellOf[r] = c = { vertices: new Set(), faces: new Set(), minFace: null, id: '' }; cells.push(c); }
        c.vertices.add(vertices[i].id);
        vertexCell.set(vertices[i].id, c);
    }
    const faceCell = new Map<string, Cell>();
    for (const face of mesh.faces.values()) {
        const v = face.outerLoop?.vertex;
        const i = v ? number.get(v) : undefined;
        if (i === undefined) continue;
        const c = cellOf[find(i)]!;
        c.faces.add(face.id);
        faceCell.set(face.id, c);
        if (c.minFace === null || face.id < c.minFace) c.minFace = face.id;
    }
    // A body without faces is named by its smallest half-edge id: read
    // the half-edges only when there is one.
    const minHalf = new Map<Cell, string>();
    if (cells.some((c) => c.minFace === null)) {
        for (const h of mesh.halfEdges.values()) {
            const i = number.get(h.vertex);
            if (i === undefined) continue;
            const c = cellOf[find(i)]!;
            if (c.minFace !== null) continue;
            const m = minHalf.get(c);
            if (m === undefined || h.id < m) minHalf.set(c, h.id);
        }
    }
    for (const c of cells) c.id = c.minFace ?? minHalf.get(c) ?? smallest(c.vertices);
    return { vertexCell, faceCell };
}

function smallest(ids: Iterable<string>): string {
    let m: string | null = null;
    for (const id of ids) if (m === null || id < m) m = id;
    return m ?? '';
}

/** Build the index again, and read what changed by comparing ids with what it held. */
function rebuild(mesh: HalfEdgeMesh, index: Index): BodyChanges | null {
    const was = index.built ? { vertexCell: index.vertexCell, faceCell: index.faceCell } : null;
    const now = buildBodies(mesh);
    index.vertexCell = now.vertexCell;
    index.faceCell = now.faceCell;
    index.built = true;
    if (!was) return null;
    const before = new Set<string>();
    for (const c of new Set(was.vertexCell.values())) before.add(c.id);
    const from = new Map<Cell, Set<string>>();
    for (const [vid, c] of now.vertexCell) {
        let s = from.get(c);
        if (!s) from.set(c, s = new Set());
        const old = was.vertexCell.get(vid);
        if (old) s.add(old.id);
    }
    const removedFaces = new Map<string, string>();
    for (const [fid, c] of was.faceCell) if (!mesh.faces.has(fid)) removedFaces.set(fid, c.id);
    return {
        before,
        after: [...from].map(([c, s]) => ({ id: c.id, from: s })),
        removedFaces,
        bodyOfFace: (id) => now.faceCell.get(id)?.id ?? null,
    };
}

/** Each half-edge leaving `v`, around its ring; throws {@link Stale} when the ring does not close. */
function ringOf(v: Vertex, bound: number, visit: (h: HalfEdge) => void): void {
    const start = v.halfEdge;
    if (!start) return;
    let h: HalfEdge = start;
    let n = 0;
    do {
        visit(h);
        const next = h.rotationNext;
        if (!next || ++n > bound) throw new Stale();
        h = next;
    } while (h !== start);
}

interface Search {
    queue: Vertex[];
    head: number;
    members: Vertex[];
    root: number;
}

function update(mesh: HalfEdgeMesh, index: Index, entities: readonly unknown[]): BodyChanges {
    const { vertexCell, faceCell } = index;
    const beforeId = new Map<Cell, string>();
    const made = new Set<Cell>();
    const touch = (c: Cell): void => { if (!beforeId.has(c) && !made.has(c)) beforeId.set(c, c.id); };
    const seeds = new Set<Vertex>();
    const live = (v: Vertex | null | undefined): void => {
        if (v && mesh.vertices.get(v.id) === v) seeds.add(v);
    };
    // An entity is logged once each time a reader reads, so may come twice.
    const goneVertices = new Set<string>();
    const goneFaces = new Set<string>();
    const newFaces = new Set<Face>();
    const written = new Set<HalfEdge>();
    for (const e of entities) {
        if (e instanceof JournaledVertex) {
            const now = mesh.vertices.get(e.id);
            if (now) seeds.add(now);
            else if (vertexCell.has(e.id)) goneVertices.add(e.id);
        } else if (e instanceof JournaledHalfEdge) {
            const now = mesh.halfEdges.get(e.id);
            if (now) written.add(now);
            live(e.vertex);
            live(e.twin?.vertex);
            if (now && now !== e) { live(now.vertex); live(now.twin?.vertex); }
        } else if (e instanceof JournaledFace) {
            const now = mesh.faces.get(e.id);
            if (!now) { if (faceCell.has(e.id)) goneFaces.add(e.id); }
            else {
                live(now.outerLoop?.vertex);
                if (!faceCell.has(e.id)) newFaces.add(now);
            }
        }
    }
    // The search reads the rings: each half-edge written must be in the
    // ring at its origin, or the ring is not to be read (the build reads
    // every half-edge instead).
    const bound = mesh.halfEdges.size + 1;
    const rings = new Map<Vertex, Set<HalfEdge>>();
    for (const h of written) {
        const o = h.twin?.vertex;
        if (!o || mesh.vertices.get(o.id) !== o) throw new Stale();
        let ring = rings.get(o);
        if (!ring) { ring = new Set(); const into = ring; ringOf(o, bound, (g) => { into.add(g); }); rings.set(o, ring); }
        if (!ring.has(h)) throw new Stale();
    }
    for (const id of goneVertices) touch(vertexCell.get(id)!);
    for (const id of goneFaces) touch(faceCell.get(id)!);
    for (const s of seeds) { const c = vertexCell.get(s.id); if (c) touch(c); }

    // The interleaved search.
    const searches: Search[] = [];
    const parent: number[] = [];
    const find = (i: number): number => {
        while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
        return i;
    };
    const reached = new Map<Vertex, number>();
    for (const s of seeds) {
        const i = searches.length;
        searches.push({ queue: [s], head: 0, members: [s], root: i });
        parent.push(i);
        reached.set(s, i);
    }
    const running = new Set<number>(searches.map((_, i) => i));
    const join = (a: number, b: number): number => {
        const [big, small] = searches[a].members.length >= searches[b].members.length ? [a, b] : [b, a];
        parent[small] = big;
        const sb = searches[big], ss = searches[small];
        for (let k = ss.head; k < ss.queue.length; k++) sb.queue.push(ss.queue[k]);
        for (const m of ss.members) sb.members.push(m);
        ss.queue = [];
        ss.head = 0;
        ss.members = [];
        running.delete(small);
        if (sb.head < sb.queue.length) running.add(big);
        return big;
    };
    while (running.size > 1) {
        for (const i of [...running]) {
            if (running.size <= 1) break;
            if (!running.has(i) || find(i) !== i) { running.delete(i); continue; }
            const s = searches[i];
            if (s.head >= s.queue.length) { running.delete(i); continue; }
            const v = s.queue[s.head++];
            let me = i;
            ringOf(v, bound, (h) => {
                const w = h.vertex;
                if (mesh.vertices.get(w.id) !== w) throw new Stale();
                const at = reached.get(w);
                if (at === undefined) {
                    reached.set(w, me);
                    searches[me].queue.push(w);
                    searches[me].members.push(w);
                    const c = vertexCell.get(w.id);
                    if (c) touch(c);
                } else {
                    const other = find(at);
                    if (other !== me) me = join(me, other);
                }
            });
            if (searches[me].head >= searches[me].queue.length) running.delete(me);
        }
    }
    const roots = new Set<number>();
    for (let i = 0; i < searches.length; i++) roots.add(find(i));
    const left = [...roots].filter((r) => searches[r].head < searches[r].queue.length);
    const rest = left.length === 1 ? left[0] : -1;

    // Apply. Removed entities leave their cells first.
    for (const id of goneVertices) { vertexCell.get(id)!.vertices.delete(id); vertexCell.delete(id); }
    const removedFaces = new Map<string, string>();
    for (const id of goneFaces) {
        const c = faceCell.get(id)!;
        removedFaces.set(id, beforeId.get(c)!);
        c.faces.delete(id);
        if (c.minFace === id) c.minFace = null;
        faceCell.delete(id);
    }
    const touched = [...beforeId.keys()];
    const from = new Map<Cell, Set<string>>();
    const fromOf = (c: Cell): Set<string> => { let s = from.get(c); if (!s) from.set(c, s = new Set()); return s; };
    const moveFace = (fid: string, to: Cell): void => {
        const was = faceCell.get(fid);
        if (was === to) return;
        // A face can move to another body without its old body losing a
        // vertex (its loop went to other vertices): that body is touched too.
        if (was) { touch(was); was.faces.delete(fid); if (was.minFace === fid) was.minFace = null; }
        to.faces.add(fid);
        faceCell.set(fid, to);
        if (to.minFace !== null && fid < to.minFace) to.minFace = fid;
    };
    // The faces whose outline ends a step at `v`: a face is in the body of
    // its outline (a hole's island is a body of its own), named by the
    // vertex its outer loop's first half-edge reaches, as `buildBodies` does.
    const facesAround = (v: Vertex, visit: (fid: string) => void): void => {
        ringOf(v, bound, (h) => {
            for (const f of [h.face, h.twin?.face]) {
                if (f && f.outerLoop?.vertex === v && mesh.faces.get(f.id) === f) visit(f.id);
            }
        });
    };

    // A whole piece found by a search that ran out: a body of its own.
    const pieces: Cell[] = [];
    for (const r of roots) {
        if (r === rest) continue;
        const cell: Cell = { vertices: new Set(), faces: new Set(), minFace: null, id: '' };
        made.add(cell);
        for (const v of searches[r].members) {
            const was = vertexCell.get(v.id);
            if (was) { fromOf(cell).add(beforeId.get(was)!); was.vertices.delete(v.id); }
            else fromOf(cell);
            cell.vertices.add(v.id);
            vertexCell.set(v.id, cell);
        }
        for (const v of searches[r].members) facesAround(v, (fid) => moveFace(fid, cell));
        cell.minFace = smallest(cell.faces) || null;
        pieces.push(cell);
    }

    // What is left of the touched bodies is one body: kept in the touched
    // body with the most of it, so that body's members stay where they are.
    let host: Cell | null = null;
    if (rest >= 0) {
        for (const c of touched) if (c.vertices.size > 0 && (!host || c.vertices.size > host.vertices.size)) host = c;
        if (!host) made.add(host = { vertices: new Set(), faces: new Set(), minFace: null, id: '' });
        const into = host;
        const hostFrom = fromOf(into);
        for (const c of touched) {
            if (c.vertices.size > 0) hostFrom.add(beforeId.get(c)!);
            if (c === into) continue;
            for (const vid of c.vertices) { into.vertices.add(vid); vertexCell.set(vid, into); }
            c.vertices.clear();
            for (const fid of [...c.faces]) moveFace(fid, into);
        }
        for (const v of searches[rest].members) {
            const was = vertexCell.get(v.id);
            if (was === into) continue;
            if (was) { hostFrom.add(beforeId.get(was) ?? was.id); was.vertices.delete(v.id); }
            into.vertices.add(v.id);
            vertexCell.set(v.id, into);
        }
        for (const v of searches[rest].members) facesAround(v, (fid) => moveFace(fid, into));
    }
    for (const f of newFaces) {
        const v = f.outerLoop?.vertex;
        const c = v ? vertexCell.get(v.id) : undefined;
        if (c) moveFace(f.id, c);
    }

    // Ids.
    const after: Cell[] = host ? [host, ...pieces] : pieces;
    for (const c of after) {
        if (c.minFace === null) c.minFace = smallest(c.faces) || null;
        c.id = c.minFace ?? smallestHalf(c, mesh, bound) ?? smallest(c.vertices);
    }
    for (const c of beforeId.keys()) {
        if (c === host) continue;
        // A touched body every member of which moved or went is gone; one
        // with members left (no seed reached it) keeps them.
        if (c.vertices.size > 0) {
            if (c.minFace === null) c.minFace = smallest(c.faces) || null;
            c.id = c.minFace ?? smallestHalf(c, mesh, bound) ?? smallest(c.vertices);
            fromOf(c).add(beforeId.get(c)!);
            after.push(c);
        }
    }
    return {
        before: new Set(beforeId.values()),
        after: after.map((c) => ({ id: c.id, from: from.get(c) ?? new Set<string>() })),
        removedFaces,
        bodyOfFace: (id) => faceCell.get(id)?.id ?? null,
    };
}

/** The smallest id among the half-edges of a body without faces. */
function smallestHalf(c: Cell, mesh: HalfEdgeMesh, bound: number): string | null {
    let m: string | null = null;
    for (const vid of c.vertices) {
        const v = mesh.vertices.get(vid);
        if (!v) continue;
        ringOf(v, bound, (h) => {
            if (m === null || h.id < m) m = h.id;
            const t = h.twin;
            if (t && (m === null || t.id < m)) m = t.id;
        });
    }
    return m;
}

/** Under the self-checks: the index must hold what a fresh build finds. */
function checkAgainstBuild(mesh: HalfEdgeMesh, index: Index): void {
    const fresh = buildBodies(mesh);
    const say = (what: string): never => { throw new Error(`BodyIndex: the kept index disagrees with a fresh build: ${what}`); };
    if (fresh.vertexCell.size !== index.vertexCell.size) say(`${index.vertexCell.size} vertices kept, ${fresh.vertexCell.size} in the mesh`);
    for (const [vid, c] of fresh.vertexCell) {
        const kept = index.vertexCell.get(vid);
        if (!kept) say(`vertex ${vid} not kept`);
        else if (kept.id !== c.id) say(`vertex ${vid} kept in body ${kept.id}, found in ${c.id}`);
        else if (kept.vertices.size !== c.vertices.size) say(`body ${c.id} kept with ${kept.vertices.size} vertices, found with ${c.vertices.size}`);
    }
    if (fresh.faceCell.size !== index.faceCell.size) say(`${index.faceCell.size} faces kept, ${fresh.faceCell.size} in the mesh`);
    for (const [fid, c] of fresh.faceCell) if (index.faceCell.get(fid)?.id !== c.id) say(`face ${fid} kept in ${index.faceCell.get(fid)?.id}, found in ${c.id}`);
}
