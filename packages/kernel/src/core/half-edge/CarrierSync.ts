/**
 * Keep a mesh's carriers (`CarrierTable.ts`) in step with the model after
 * each edit, from what the edit itself noted (`FaceLineage.ts`).
 *
 * Run by the command manager after each step, before the after-state is
 * taken (`commands/MeshStep.ts`), so undo, redo and save carry the table
 * the step left. The rules:
 *
 * 1. **A face keeps its carrier** while it keeps its id.
 * 2. **A piece cut from a face takes the face's carrier**, through the
 *    step's split notes. A face the step built new (a pocket's wall, a
 *    cutter's face in a subtraction) gets a carrier of its own: carriers
 *    pass only along a face's lineage, never to a new face that happens to
 *    lie on an old plane (the guard against a ghost "haunting" an
 *    unrelated face).
 * 3. **A carrier follows its faces** when they move together (a push of a
 *    whole face moves its plane). When its faces part, onto two or more
 *    planes (a rectangle drawn on a top and pushed in, a fold), the faces
 *    still on its plane keep it, or, when none is, the largest group; each
 *    other group gets a carrier of its own.
 * 4. **A carrier with no face left becomes a ghost**, kept so the names
 *    that refer to it still resolve. When its last face was merged into a
 *    face on another carrier, it reads as that carrier from then on
 *    (`into`). Only the model's own carriers become ghosts: an operand's
 *    (a Boolean's other solid) that left nothing in the result is dropped.
 * 5. **Line carriers** follow the same rules for edges that have one
 *    plane on both sides, or a face on one side only.
 *
 * Fresh carrier ids are read off the first face (or edge) on them, so a
 * sync draws no entity ids and the same edit gives the same table.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { edgePoints, planeOfPoints } from '../math/FaceLoopPoints';
import { toleranceContext } from '../ToleranceContext';
import { getLinearRel } from './useExactTopology';
import { hypot3 } from '../math/hypot';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { FaceLineageLog } from './FaceLineage';
import { isFlatFace } from './FlatFace';
import { FaceLoopCorruption } from './DegeneracyErrors';
import { VertexRingCorruption } from './VertexRingWalk';
import { CarrierTable, sameCarrierTable, type Carrier, type LineCarrier, type PlaneCarrier } from './CarrierTable';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { ringNext } from './VertexRing';
import { stickAliases } from './CarrierAliases';

/** Interior samples per curved edge when a face's points are read. */
const CURVED_EDGE_SAMPLES = 4;
/** The most half-edges one loop walk reads (a corrupt loop stops here). */
const LOOP_WALK_CAP = 1 << 20;

/**
 * A flat face's plane and points, as the sync and the names read it.
 * @internal
 */
export interface FlatFaceReading {
    readonly face: Face;
    /** Its plane, oriented by its outer loop (its outward normal). */
    readonly normal: Vector3;
    readonly offset: number;
    /** The points of all its loops: corners, and samples of curved edges. */
    readonly points: readonly Vector3[];
    /** The area its outer loop encloses (holes not taken off). */
    readonly area: number;
}

function loopHalfEdges(start: HalfEdge | null): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = start;
    for (let i = 0; h && i < LOOP_WALK_CAP; i++) {
        out.push(h);
        h = h.next;
        if (h === start) break;
    }
    return out;
}

function loopPoints(start: HalfEdge | null): Vector3[] {
    const pts: Vector3[] = [];
    for (const h of loopHalfEdges(start)) pts.push(...edgePoints(h, h.curve.type === 'line' ? 0 : CURVED_EDGE_SAMPLES));
    return pts;
}

/**
 * The reading of `face`, or `null` when it is not flat (curved faces wait
 * for the later phases of carrier naming) or spans no plane.
 * @internal
 */
export function readFlatFace(mesh: HalfEdgeMesh, face: Face): FlatFaceReading | null {
    if (!face.outerLoop || !isFlatFace(mesh, face)) return null;
    const outer = loopPoints(face.outerLoop);
    if (outer.length < 3) return null;
    const plane = planeOfPoints(outer);
    if (!plane) return null;
    const points = [...outer];
    for (const inner of face.innerLoops) points.push(...loopPoints(inner));
    // Twice the enclosed area is the length of the Newell vector.
    const c = outer[0];
    const nv = new Vector3();
    for (let i = 1; i + 1 < outer.length; i++) nv.add(outer[i].clone().sub(c).cross(outer[i + 1].clone().sub(c)));
    return { face, normal: plane.n, offset: plane.d, points, area: nv.length() / 2 };
}

/**
 * The band within which a point lies on a carrier: the model's weld, the
 * same at every step whatever weld an operation scopes for its own
 * operands (ADR-310 D2: a class joined at one band and read at another
 * would let go at random). The weld the host set; else the default ratio
 * times the model's size, as an unset weld scales (ADR-083).
 * @internal
 */
export function carrierBand(mesh: HalfEdgeMesh): number {
    const host = toleranceContext.hostLinear;
    if (host !== null) return host;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (p.x < x0) x0 = p.x;
        if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.y > y1) y1 = p.y;
        if (p.z < z0) z0 = p.z;
        if (p.z > z1) z1 = p.z;
    }
    const size = hypot3(x1 - x0, y1 - y0, z1 - z0);
    return size > 0 && Number.isFinite(size) ? Math.max(getLinearRel() * size, toleranceContext.linear) : toleranceContext.linear;
}

/** Whether every point lies within `band` of the plane `normal · p = offset`. */
function onPlane(points: readonly Vector3[], normal: readonly [number, number, number] | Vector3, offset: number, band: number): boolean {
    const [nx, ny, nz] = normal instanceof Vector3 ? [normal.x, normal.y, normal.z] : normal;
    for (const p of points) if (Math.abs(nx * p.x + ny * p.y + nz * p.z - offset) > band) return false;
    return true;
}

/** An id not yet taken: `base`, else `base` with a counter. */
function idMaker(isTaken: (id: string) => boolean): (base: string) => string {
    const made = new Set<string>();
    return (base) => {
        let id = base;
        for (let k = 1; made.has(id) || isTaken(id); k++) id = `${base}c${k}`;
        made.add(id);
        return id;
    };
}

const asTriple = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];

interface Cluster<T> {
    readonly members: T[];
    weight: number;
}

/**
 * What an edit wrote since the last sync of a mesh, read off its change
 * journal (`KernelJournal.ts`): the faces whose plane or loops may have
 * changed and the half-edges whose line may have. `null`: read everything
 * (the journal cannot say, or this is the first sync of the mesh).
 * @internal
 */
export interface CarrierDirt {
    readonly faces: ReadonlySet<Face>;
    readonly halfEdges: ReadonlySet<HalfEdge>;
}

interface SyncMemo {
    readonly reader: JournalReader;
    /** Made by {@link watchCarriers} at the start of the mesh's first step: not yet synced. */
    fresh: boolean;
    /** Each face's reading, until a write touches it. */
    readonly readings: Map<Face, FlatFaceReading | null>;
}

const memos = new WeakMap<HalfEdgeMesh, SyncMemo>();

/** The faces and half-edges round a vertex: the ring of its outgoing half-edges. */
function aroundVertex(v: { halfEdge: HalfEdge | null }, faces: Set<Face>, halfEdges: Set<HalfEdge>): void {
    const start = v.halfEdge;
    let h = start;
    for (let i = 0; h && i < LOOP_WALK_CAP; i++) {
        halfEdges.add(h);
        if (h.twin) halfEdges.add(h.twin);
        if (h.face) faces.add(h.face);
        if (h.twin?.face) faces.add(h.twin.face);
        h = ringNext(h);
        if (h === start) break;
    }
}

/**
 * Start following `mesh`'s writes before its first step, so that a step
 * that writes nothing (an edit elsewhere in the model, a step that only
 * reads) leaves a mesh that has never been synced as it was: its saved
 * bytes change only when it does. Run by the command manager as a step
 * begins (`commands/MeshStep.ts`).
 * @internal
 */
export function watchCarriers(mesh: HalfEdgeMesh): void {
    if (memos.has(mesh) || !(mesh.faces instanceof JournalMap) || !(mesh.halfEdges instanceof JournalMap) || !(mesh.vertices instanceof JournalMap)) return;
    const reader = mesh.journal.listen();
    // A reader's first read is untracked (it has seen nothing): from here on it sees the step's writes.
    reader.read();
    memos.set(mesh, { reader, readings: new Map(), fresh: true });
}

/**
 * What changed in `mesh` since its last sync, and its memo of face
 * readings with the changed faces' taken out.
 */
function readDirt(mesh: HalfEdgeMesh): { dirt: CarrierDirt | null; readings: Map<Face, FlatFaceReading | null> } {
    if (!(mesh.faces instanceof JournalMap) || !(mesh.halfEdges instanceof JournalMap) || !(mesh.vertices instanceof JournalMap)) {
        return { dirt: null, readings: new Map() };
    }
    let memo = memos.get(mesh);
    if (!memo) {
        memo = { reader: mesh.journal.listen(), readings: new Map(), fresh: false };
        memos.set(mesh, memo);
    }
    const read = memo.reader.read();
    // The mesh's first sync reads it whole; a step that wrote nothing
    // before it leaves the mesh as it was, and the first that writes reads it whole.
    if (read.untracked || (memo.fresh && read.entities.length > 0)) {
        memo.fresh = false;
        memo.readings.clear();
        return { dirt: null, readings: memo.readings };
    }
    const faces = new Set<Face>(), halfEdges = new Set<HalfEdge>();
    for (const e of read.entities) {
        if (e instanceof JournaledFace) faces.add(e);
        else if (e instanceof JournaledHalfEdge) {
            for (const h of [e, e.twin, e.next, e.prev]) {
                if (!h) continue;
                halfEdges.add(h);
                if (h.face) faces.add(h.face);
            }
            if (e.twin?.face) faces.add(e.twin.face);
        } else if (e instanceof JournaledVertex) aroundVertex(e, faces, halfEdges);
    }
    for (const f of faces) memo.readings.delete(f);
    return { dirt: { faces, halfEdges }, readings: memo.readings };
}

/**
 * The sync's answer: the table the model should hold now, read from the
 * table the step began with (`before`), the table the mesh holds now (an
 * edit that rebuilds the mesh, a Boolean, replaces it: its operand's
 * table), and what the step noted (`log`, or `null` when nothing was
 * recorded: then only ids carry carriers). With `dirt`, only carriers
 * with a face or edge the edit touched are read again; the rest are
 * copied from `before`. `readings` memoizes face readings across syncs.
 * @internal
 */
export function syncedCarriers(
    mesh: HalfEdgeMesh,
    before: CarrierTable,
    log: FaceLineageLog | null,
    dirt: CarrierDirt | null = null,
    readings: Map<Face, FlatFaceReading | null> = new Map(),
): CarrierTable {
    const now = mesh.records.carriers;
    // A table the edit replaced (a Boolean's) is new knowledge: read everything.
    if (now !== before) {
        dirt = null;
        readings.clear();
    }
    const band = carrierBand(mesh);
    const known = (id: string): Carrier | undefined => before.carriers.get(id) ?? now.carriers.get(id);
    const newId = idMaker((id) => before.carriers.has(id) || now.carriers.has(id));
    // With `dirt` the table starts as the one the step began with, and only
    // what the edit touched is read again; else it is built whole.
    const out = new Map<string, Carrier>(dirt ? before.carriers : []);
    /** The carriers this sync wrote (kept, split off or made). */
    const placed = new Set<string>();
    const ofFace = new Map<string, string>(dirt ? before.ofFace : []);
    const ofHalfEdge = new Map<string, string>();
    const read = (face: Face): FlatFaceReading | null => {
        let r = readings.get(face);
        if (r === undefined) {
            r = readFlatFace(mesh, face);
            readings.set(face, r);
        }
        return r;
    };

    // --- Planes -------------------------------------------------------
    const faceCarrier = (id: string): string | undefined => {
        const c = before.ofFace.get(id) ?? now.ofFace.get(id);
        return c !== undefined && known(c)?.kind === 'plane' ? c : undefined;
    };
    const inherited = (id: string): string | undefined => {
        let at: string | undefined = id;
        for (let i = 0; at !== undefined && i <= (log?.splitFrom.size ?? 0); i++) {
            const c = faceCarrier(at);
            if (c !== undefined) return c;
            at = log?.splitFrom.get(at);
        }
        return undefined;
    };
    // The carriers an edit touched: those of the faces it wrote, gained or lost.
    let touched: Set<string> | null = null;
    if (dirt) {
        touched = new Set();
        for (const f of dirt.faces) {
            const c = faceCarrier(f.id) ?? (mesh.faces.get(f.id) === f ? inherited(f.id) : undefined);
            if (c !== undefined) touched.add(c);
        }
        // A face taken out is written too (the journal records a delete).
    }
    const isTouched = (c: string): boolean => touched === null || touched.has(c);
    const groups = new Map<string, FlatFaceReading[]>();
    const fresh: FlatFaceReading[] = [];
    // The faces to read: every face, or (with `dirt`) those the edit wrote
    // and those on a carrier it touched.
    let toRead: Iterable<Face> = mesh.faces.values();
    if (dirt && touched) {
        const regroup = new Set<Face>();
        for (const f of dirt.faces) {
            if (mesh.faces.get(f.id) === f) regroup.add(f);
            else ofFace.delete(f.id);
        }
        if (touched.size > 0) {
            for (const [fid, c] of before.ofFace) {
                if (!touched.has(c)) continue;
                const f = mesh.faces.get(fid);
                if (f) regroup.add(f); else ofFace.delete(fid);
            }
        }
        toRead = regroup;
    }
    const readFaces: Face[] = [];
    for (const face of toRead) {
        readFaces.push(face);
        const c = inherited(face.id);
        if (c !== undefined && !isTouched(c)) {
            ofFace.set(face.id, c);
            continue;
        }
        const r = read(face);
        if (!r) { ofFace.delete(face.id); continue; }
        if (c === undefined) { fresh.push(r); continue; }
        const g = groups.get(c);
        if (g) g.push(r); else groups.set(c, [r]);
    }
    const planeOf = (id: string, normal: Vector3, offset: number): PlaneCarrier => ({ kind: 'plane', id, normal: asTriple(normal), offset });
    for (const [c, members] of groups) {
        const clusters: Cluster<FlatFaceReading>[] = [];
        for (const m of members) {
            const home = clusters.find((k) => onPlane(m.points, k.members[0].normal, k.members[0].offset, band));
            if (home) { home.members.push(m); home.weight += m.area; } else clusters.push({ members: [m], weight: m.area });
        }
        const stored = known(c) as PlaneCarrier;
        let keeper = clusters.findIndex((k) => k.members.every((m) => onPlane(m.points, stored.normal, stored.offset, band)));
        if (keeper < 0) keeper = clusters.reduce((best, k, i) => (k.weight > clusters[best].weight ? i : best), 0);
        clusters.forEach((k, i) => {
            const first = k.members[0];
            let id: string;
            let n = first.normal, d = first.offset;
            if (i === keeper) {
                id = c;
                // The carrier keeps the way it faced.
                if (n.x * stored.normal[0] + n.y * stored.normal[1] + n.z * stored.normal[2] < 0) { n = n.clone().negate(); d = -d; }
            } else {
                id = newId(first.face.id);
            }
            // A carrier read on the plane it had stays the same object (its
            // class kept), so the saved table and the alias pass see it unchanged.
            const same = i === keeper && !stored.ghost && stored.into === undefined && d === stored.offset
                && n.x === stored.normal[0] && n.y === stored.normal[1] && n.z === stored.normal[2];
            out.set(id, same ? stored : planeOf(id, n, d));
            placed.add(id);
            for (const m of k.members) ofFace.set(m.face.id, id);
        });
    }
    for (const r of fresh) {
        const id = newId(r.face.id);
        out.set(id, planeOf(id, r.normal, r.offset));
        placed.add(id);
        ofFace.set(r.face.id, id);
    }
    // Ghosts: the model's own plane carriers left with no face.
    const lostPlanes = touched
        ? [...touched].map((c) => before.carriers.get(c)).filter((c): c is Carrier => c?.kind === 'plane' && !placed.has(c.id))
        : [...before.carriers.values(), ...[...now.carriers.values()].filter((c) => !before.carriers.has(c.id))];
    const facesOf = new Map<string, string[]>();
    if (lostPlanes.some((c) => c.kind === 'plane' && !placed.has(c.id))) {
        for (const table of now === before ? [before] : [before, now]) {
            for (const [f, c] of table.ofFace) {
                if (!isTouched(c)) continue;
                const l = facesOf.get(c);
                if (!l) facesOf.set(c, [f]); else if (!l.includes(f)) l.push(f);
            }
        }
    }
    const survivorOf = (faceId: string): string | undefined => {
        let at = faceId;
        for (let i = 0; i <= (log?.mergedInto.size ?? 0); i++) {
            if (mesh.faces.has(at) && at !== faceId) return at;
            const next = log?.mergedInto.get(at);
            if (next === undefined) return undefined;
            at = next;
        }
        return undefined;
    };
    for (const old of lostPlanes) {
        if (old.kind !== 'plane' || placed.has(old.id)) continue;
        const own = before.carriers.has(old.id);
        let ghost: PlaneCarrier = { ...old, ghost: true };
        if (!old.into && log) {
            // Its faces merged into a face that is still here: it reads as that face's carrier.
            for (const f of facesOf.get(old.id) ?? []) {
                const s = survivorOf(f);
                const into = s !== undefined ? ofFace.get(s) : undefined;
                const target = into !== undefined ? out.get(into) as PlaneCarrier : undefined;
                if (!target || into === old.id) continue;
                const flip = target.normal[0] * old.normal[0] + target.normal[1] * old.normal[1] + target.normal[2] * old.normal[2] < 0;
                ghost = { ...ghost, into: target.id, ...(flip ? { flip: true as const } : {}) };
                break;
            }
        }
        // An operand's carrier is kept only when its faces went into the result's.
        if (own || ghost.into !== undefined) out.set(old.id, ghost); else out.delete(old.id);
    }

    // --- Lines --------------------------------------------------------
    // Edges the edit touched: written ones, and every edge of a face on a
    // carrier it touched (a renamed host renames its lines' host).
    let dirtyEdges: Set<HalfEdge> | null = null;
    if (dirt && touched) {
        dirtyEdges = new Set(dirt.halfEdges);
        for (const face of readFaces) {
            const c = ofFace.get(face.id);
            if (c === undefined || !touched.has(c) && !dirt.faces.has(face)) continue;
            for (const loop of [face.outerLoop, ...face.innerLoops]) for (const h of loopHalfEdges(loop)) dirtyEdges.add(h);
        }
    }
    const lineCarrier = (id: string): string | undefined => {
        const c = before.ofHalfEdge.get(id) ?? now.ofHalfEdge.get(id);
        return c !== undefined && known(c)?.kind === 'line' ? c : undefined;
    };
    const inheritedLine = (h: HalfEdge): string | undefined => {
        let at: string | undefined = h.id;
        for (let i = 0; at !== undefined && i <= (log?.halfEdges.splitFrom.size ?? 0); i++) {
            const c = lineCarrier(at);
            if (c !== undefined) return c;
            at = log?.halfEdges.splitFrom.get(at);
        }
        return undefined;
    };
    // Lines with an edge the edit touched, gained or lost.
    let touchedLines: Set<string> | null = null;
    if (dirtyEdges) {
        touchedLines = new Set();
        for (const h of dirtyEdges) {
            const c = inheritedLine(h) ?? (h.twin ? inheritedLine(h.twin) : undefined);
            if (c !== undefined) touchedLines.add(c);
        }
        for (const [h, c] of before.ofHalfEdge) if (!mesh.halfEdges.has(h)) touchedLines.add(c);
    }
    interface EdgeReading { readonly h: HalfEdge; readonly a: Vector3; readonly b: Vector3; readonly host: string }
    const lineGroups = new Map<string, EdgeReading[]>();
    const freshEdges: EdgeReading[] = [];
    const assign = (id: string, h: HalfEdge): void => {
        ofHalfEdge.set(h.id, id);
        if (h.twin) ofHalfEdge.set(h.twin.id, id);
    };
    const consider = (h: HalfEdge): void => {
        const t = h.twin;
        if (h.curve.type !== 'line') return;
        const host = lineHost(h, ofFace, read, out, band);
        if (host === undefined) return;
        const a = (t?.vertex ?? h.prev?.vertex)?.position;
        if (!a) return;
        const e: EdgeReading = { h, a, b: h.vertex.position, host };
        const c = inheritedLine(h) ?? (t ? inheritedLine(t) : undefined);
        if (c === undefined) { freshEdges.push(e); return; }
        const g = lineGroups.get(c);
        if (g) g.push(e); else lineGroups.set(c, [e]);
    };
    if (touchedLines && dirtyEdges) {
        // Untouched lines stand (in `out` from the start); their edges keep them.
        for (const [h, c] of before.ofHalfEdge) if (!touchedLines.has(c) && mesh.halfEdges.has(h)) ofHalfEdge.set(h, c);
        const seen = new Set<HalfEdge>();
        const visit = (h: HalfEdge): void => {
            const k = h.twin && h.twin.id < h.id ? h.twin : h;
            if (seen.has(k) || mesh.halfEdges.get(k.id) !== k) return;
            seen.add(k);
            consider(k);
        };
        for (const h of dirtyEdges) visit(h);
        for (const [hid, c] of before.ofHalfEdge) {
            if (!touchedLines.has(c)) continue;
            const h = mesh.halfEdges.get(hid);
            if (h) visit(h);
        }
    } else {
        for (const h of mesh.halfEdges.values()) {
            if (h.twin && h.twin.id < h.id) continue;
            consider(h);
        }
    }
    const lineOf = (id: string, e: EdgeReading, dir: Vector3): LineCarrier => ({ kind: 'line', id, host: e.host, point: asTriple(e.a), direction: asTriple(dir) });
    for (const [c, members] of lineGroups) {
        const clusters: Cluster<EdgeReading>[] = [];
        for (const m of members) {
            const home = clusters.find((k) => onLine(m, k.members[0].a, direction(k.members[0]), band));
            const len = m.a.distanceTo(m.b);
            if (home) { home.members.push(m); home.weight += len; } else clusters.push({ members: [m], weight: len });
        }
        const stored = known(c) as LineCarrier;
        const storedPoint = new Vector3(...stored.point), storedDir = new Vector3(...stored.direction);
        let keeper = clusters.findIndex((k) => k.members.every((m) => onLine(m, storedPoint, storedDir, band)));
        if (keeper < 0) keeper = clusters.reduce((best, k, i) => (k.weight > clusters[best].weight ? i : best), 0);
        clusters.forEach((k, i) => {
            const first = k.members[0];
            let dir = direction(first);
            let id: string;
            if (i === keeper) {
                id = c;
                if (dir.dot(storedDir) < 0) dir = dir.negate();
            } else {
                id = newId(edgeIdBase(first.h));
            }
            out.set(id, lineOf(id, first, dir));
            placed.add(id);
            for (const m of k.members) assign(id, m.h);
        });
    }
    for (const e of freshEdges) {
        const id = newId(edgeIdBase(e.h));
        out.set(id, lineOf(id, e, direction(e)));
        placed.add(id);
        assign(id, e.h);
    }
    for (const old of touchedLines ? [...touchedLines].map((c) => before.carriers.get(c)) : before.carriers.values()) {
        if (!old || old.kind !== 'line' || placed.has(old.id)) continue;
        out.set(old.id, { ...old, ghost: true });
    }
    // ADR-310: the alias classes, joined at the weld and kept to the release band.
    const earlier = (id: string): Carrier | undefined => before.carriers.get(id) ?? now.carriers.get(id);
    const prior = (id: string): string | undefined => {
        const c = earlier(id);
        return c?.kind === 'plane' ? c.alias : undefined;
    };
    // A carrier of the model's own on the plane it had is settled: only what
    // the edit moved or made, and an operand's carriers (never yet compared
    // with the model's), are tried for a join.
    const settled = (c: PlaneCarrier): boolean => {
        const was = before.carriers.get(c.id);
        return was !== undefined && (was === c || (was.kind === 'plane' && !was.ghost && was.into === undefined
            && was.offset === c.offset && was.normal[0] === c.normal[0] && was.normal[1] === c.normal[1] && was.normal[2] === c.normal[2]));
    };
    const table = new CarrierTable(out, ofFace, ofHalfEdge, before);
    const ages = carrierAges(table, before, now, placed);
    stickAliases(out, prior, ages, band, settled, out);
    return table;
}

/**
 * ADR-310's eldest-first order: each carrier's place in the order it was
 * first seen, entered into `table`'s shared {@link CarrierTable.ages} as
 * carriers appear: the table the step began with (when nothing is entered
 * yet), an edit's other table (a Boolean's operand), then those this sync
 * wrote, in the order written.
 */
function carrierAges(table: CarrierTable, before: CarrierTable, now: CarrierTable, placed: Iterable<string>): (id: string) => number {
    const ages = table.ages;
    const enter = (id: string): void => { if (!ages.has(id)) ages.set(id, ages.size); };
    if (ages.size === 0) for (const id of before.carriers.keys()) enter(id);
    if (now !== before) for (const id of now.carriers.keys()) enter(id);
    for (const id of placed) enter(id);
    return (id) => ages.get(id) ?? Number.MAX_SAFE_INTEGER;
}

function direction(e: { readonly a: Vector3; readonly b: Vector3 }): Vector3 {
    const d = e.b.clone().sub(e.a);
    const len = d.length();
    return len > 0 ? d.divideScalar(len) : d;
}

/** Whether both ends of `e` lie within `band` of the line through `p` along unit `dir`. */
function onLine(e: { readonly a: Vector3; readonly b: Vector3 }, p: Vector3, dir: Vector3, band: number): boolean {
    for (const q of [e.a, e.b]) {
        const v = q.clone().sub(p);
        if (v.sub(dir.clone().multiplyScalar(v.dot(dir))).length() > band) return false;
    }
    return true;
}

/** The base of a fresh line carrier's id: the smaller id of the edge's halves. */
function edgeIdBase(h: HalfEdge): string {
    return h.twin && h.twin.id < h.id ? h.twin.id : h.id;
}

/**
 * The plane carrier a straight edge's line carrier lies in, or
 * `undefined` when the edge needs none: it has a flat face on one side
 * only, or flat faces on one plane on both sides.
 */
function lineHost(
    h: HalfEdge,
    ofFace: ReadonlyMap<string, string>,
    read: (face: Face) => FlatFaceReading | null,
    planes: ReadonlyMap<string, Carrier>,
    band: number,
): string | undefined {
    const fa = h.face, fb = h.twin?.face ?? null;
    const ca = fa ? ofFace.get(fa.id) : undefined, cb = fb ? ofFace.get(fb.id) : undefined;
    if (fa && fb) {
        if (ca === undefined || cb === undefined) return undefined;
        if (ca === cb) return ca;
        const pa = planes.get(ca) as PlaneCarrier, rb = read(fb);
        return rb && onPlane(rb.points, pa.normal, pa.offset, band) ? ca : undefined;
    }
    if (fa && ca !== undefined) return ca;
    if (fb && cb !== undefined) return cb;
    return undefined;
}

/**
 * Sync `mesh`'s carriers after a step; `true` when the table changed.
 * @internal
 */
export function syncCarriers(mesh: HalfEdgeMesh, before: CarrierTable, log: FaceLineageLog | null): boolean {
    let next: CarrierTable;
    try {
        const { dirt, readings } = readDirt(mesh);
        next = syncedCarriers(mesh, before, log, dirt, readings);
    } catch (e) {
        if (!(e instanceof FaceLoopCorruption || e instanceof VertexRingCorruption)) throw e;
        // A step that broke a face loop or a vertex ring is the gate's
        // to refuse (ADR-080 W13), which runs after this pass: the table
        // stays as it was, and the next sync reads the model whole.
        memos.delete(mesh);
        return false;
    }
    if (sameCarrierTable(next, mesh.records.carriers)) return false;
    mesh.records.carriers = next;
    return true;
}
