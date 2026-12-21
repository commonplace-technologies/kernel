/**
 * Undo and redo replay a gesture's resolved layer into the
 * live mesh.
 *
 * Until now an undo restored the whole mesh from a snapshot (`fromJSON`):
 * every vertex, half-edge and face made again, the spatial index rebuilt,
 * every cache keyed on a kernel object emptied. That is about 380 ms of a
 * 450 ms undo on 24,000 faces, whatever the gesture changed. Here a
 * gesture's entity changes (`MeshDelta`, read as the records it
 * adds, changes and removes) are written into the mesh as it stands: a
 * changed entity keeps its object and takes its record's fields through
 * its journaled setters (ADR-120), so the viewport and the pick see only
 * what the gesture touched; an added one is minted, a removed one leaves.
 * The spatial index is updated for what moved, and the maps keep the
 * record order the snapshot would have given them.
 *
 * The result is the state `fromJSON(target)` builds, as JSON: the caller
 * (`ReplayStep.ts`) checks that under vitest on every undo and redo, and
 * falls back to `fromJSON` whenever this returns `false` or throws. What
 * it declines, rather than risk: any top-level value it does not know. An
 * edge with more than one use (ADR-110) is written like any other: its
 * stored radial ring read from the records, its uses sharing one curve as
 * the load leaves them.
 * @internal
 */
import { markMayHide } from './KernelVisibility';
import { Vector3 } from '../math/linear';
import type { SpatialIndex } from '../spatial/SpatialIndex';
import { JournalMap, insertionSerial, newFace, newHalfEdge, newVertex } from './KernelJournal';
import { LINE_CURVE, bindSurfaceTrimHost, edgeCurveFromJSON, unbindSurfaceTrimHost } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { collectVertexRing } from './VertexRing';
import { captureStoredRing, loadRadialRing } from './RadialRingCore';
import { faceSurfaceFromJSON } from './FaceSurface';
import { paramTrimFromJSON } from './ParametricTrim';
import { parseTolerance } from './EntityTolerance';
import { parseEntityLineage } from '../lineage';
import { parseCreaseMark, parseFoldSteps, parseFoldStrain } from '../folding/CreaseMark';
import { parseCurvedFoldRecord } from './CurvedFoldRecord';
import { parseTagSet } from '../tags/TagSet';
import { parseRecognized } from './RecognizedSurface';
import { parseFaceSource } from './FaceSource';
import { revolutionsFromJSON } from './RevolutionRecord';
import { loftRailsFromJSON, loftResamplesFromJSON } from './LoftResample';
import { sweepsFromJSON } from './SweepRecord';
import { patchFillsFromJSON } from './PatchFillRecord';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { SpatialItem } from '../spatial/SpatialIndex';
import { adoptLoaded, checkpointFrom } from './JournalCheckpoint';
import { curveWithGrids } from './CurveGridShare';
import { rebaseRestorePoint, restoreFromJournal } from './RestoreInPlace';
import { isByValueSurfaceBorne } from './CurveCarrier';
import { parseGlued } from './GluedSeam';
import { carrierTableInPlace } from './CarrierTable';

/** One record of the mesh's JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped snapshot schema (HalfEdgeMeshIO)
type RecordJSON = any;

/**
 * What a delta does to one collection of the mesh's JSON, read as records
 * (computed by `ReplayStep.ts` from the delta).
 * @internal
 */
export interface RecordChanges {
    /** Every record the delta adds or changes, as it is in the target, by id. */
    readonly set: ReadonlyMap<string, RecordJSON>;
    /** Every id the delta removes. */
    readonly removed: ReadonlySet<string>;
    /** Records were added or reordered: the target's order must be checked. */
    readonly reorder: boolean;
}

/**
 * Entities a rollback puts back as the objects they were
 * (`LiveSpeculation.ts`): the ones the run being undone removed, by id.
 * @internal
 */
export interface ReplayRevive {
    readonly vertices?: ReadonlyMap<string, Vertex>;
    readonly halfEdges?: ReadonlyMap<string, HalfEdge>;
    readonly faces?: ReadonlyMap<string, Face>;
}

// ─── One record's fields ─────────────────────────────────────────────
//
// As `meshFromJSON` reads them (`HalfEdgeMeshIO.ts`), for an entity that
// may already hold fields: a field the record leaves out is cleared. A
// reader that drifted from the load's would show as a mismatch on the
// first undo that crossed it (`ReplayStep.ts` checks every one under
// vitest).

function readVertex(v: Vertex, r: RecordJSON): void {
    if (r.isPoint === true) v.isPoint = true;
    else if (v.isPoint) v.isPoint = undefined;
    const tags = parseTagSet(r.tags);
    if (tags !== v.tags) v.tags = tags;
    if (r.hidden === true) v.hidden = true;
    else if (v.hidden) v.hidden = undefined;
    const vTol = parseTolerance(r.tol);
    if (v.tol !== vTol) v.tol = vTol;
}

function readFace(f: Face, r: RecordJSON): void {
    f.color = r.color ? r.color as string : undefined;
    f.kind = r.kind === 'exterior' || r.kind === 'interior' ? r.kind : undefined;
    f.semanticType = r.semanticType === 'wall' || r.semanticType === 'floor'
        || r.semanticType === 'roof' || r.semanticType === 'undefined' ? r.semanticType : undefined;
    f.lid = r.lid === true ? true : undefined;
    f.recognized = parseRecognized(r.recognized);
    f.source = parseFaceSource(r.source);
    f.lineage = parseEntityLineage(r.lineage);
    f.tags = parseTagSet(r.tags);
    if (r.hidden === true) f.hidden = true;
    else if (f.hidden) f.hidden = undefined;
}

function readHalfEdge(h: HalfEdge, r: RecordJSON): void {
    h.isSoft = r.isSoft ? true : undefined;
    h.lineage = parseEntityLineage(r.lineage);
    h.attachedToEdgeId = typeof r.attachedToEdgeId === 'string' ? r.attachedToEdgeId : undefined;
    h.crease = parseCreaseMark(r.crease);
    h.foldSteps = parseFoldSteps(r.foldSteps);
    h.foldStrain = parseFoldStrain(r.foldStrain);
    h.curvedFold = parseCurvedFoldRecord(r.curvedFold);
    // Curve-sense C4: the stored sense is in the record.
    const sense = typeof r.curveForward === 'boolean' ? r.curveForward : undefined;
    if (h.curveForward !== sense) h.curveForward = sense;
    h.tags = parseTagSet(r.tags);
    if (r.hidden === true) h.hidden = true;
    else if (h.hidden) h.hidden = undefined;
    const hTol = parseTolerance(r.tol);
    if (h.tol !== hTol) h.tol = hTol;
    const glued = parseGlued(r.glued);
    if (h.glued !== glued) h.glued = glued;
    h.paramTrim = r.paramTrim !== undefined ? paramTrimFromJSON(r.paramTrim) ?? undefined : undefined;
}

/** A half-edge's pointers; one saved with no `rotationNext` is pushed on `derive`. */
function linkHalfEdge(mesh: HalfEdgeMesh, h: HalfEdge, r: RecordJSON, derive: HalfEdge[]): void {
    const get = (id: unknown): HalfEdge | null => (typeof id === 'string' && mesh.halfEdges.get(id)) || null;
    h.twin = get(r.twin);
    h.next = get(r.next);
    h.prev = get(r.prev);
    if (typeof r.rotationNext === 'string' || r.rotationNext === null) h.rotationNext = get(r.rotationNext);
    else derive.push(h);
    // ADR-110 D9: present only on an edge with more than one use.
    h.radialNext = get(r.radialNext);
}

function linkFace(mesh: HalfEdgeMesh, f: Face, r: RecordJSON): void {
    f.outerLoop = (r.outerLoop && mesh.halfEdges.get(r.outerLoop)) || null;
    const inner: HalfEdge[] = [];
    for (const id of Array.isArray(r.innerLoops) ? r.innerLoops : []) {
        const h = mesh.halfEdges.get(id);
        if (h) inner.push(h);
    }
    f.innerLoops = inner;
    f.surface = r.surface ? faceSurfaceFromJSON(r.surface, mesh.halfEdges) : { kind: 'planar' };
}

/** The mesh's own collections. */
const ENTITY_KEYS = new Set(['vertices', 'halfEdges', 'faces']);

/** The derivation records kept beside the entities (ADR-091 band 4, ADR-117), each read whole. */
const RECORD_STORES: Readonly<Record<string, (mesh: HalfEdgeMesh, data: unknown, whole: Record<string, unknown>, changes: Readonly<Record<string, RecordChanges>>) => void>> = {
    revolutions: revolutionsFromJSON,
    loftResamples: loftResamplesFromJSON,
    loftRails: loftRailsFromJSON,
    sweeps: sweepsFromJSON,
    patchFills: patchFillsFromJSON,
    // The carrier table is saved as three collections and read as one.
    carriers: readCarriers,
    carrierOfFace: readCarriers,
    carrierOfHalfEdge: readCarriers,
};

/** The carrier table, from the target's three collections and what changed in them. */
function readCarriers(mesh: HalfEdgeMesh, _data: unknown, whole: Record<string, unknown>, changes: Readonly<Record<string, RecordChanges>>): void {
    mesh.records.carriers = carrierTableInPlace(mesh.records.carriers, whole, {
        carriers: changes.carriers, carrierOfFace: changes.carrierOfFace, carrierOfHalfEdge: changes.carrierOfHalfEdge,
    });
}

/**
 * Whether {@link replayIntoMesh} can take these changes. Read-only: a
 * `false` here leaves the mesh untouched for the caller's `fromJSON`.
 */
function canReplay(changes: Readonly<Record<string, RecordChanges>>): boolean {
    for (const key of Object.keys(changes)) {
        if (!ENTITY_KEYS.has(key) && !Object.hasOwn(RECORD_STORES, key)) return false;
    }
    for (const r of changes.faces?.set.values() ?? []) {
        // A pre-ADR-006 record (`halfEdge`) needs the load's migration.
        if (r.halfEdge !== undefined && r.outerLoop === undefined) return false;
    }
    return true;
}

/**
 * Write `changes` into `mesh`, which stands at the state they were taken
 * from, so that it stands at `target` (the mesh's JSON after them).
 * Returns `false`, having written nothing, when it does not take these
 * changes; may throw part-way, after which the caller restores `target`
 * whole. An entity the changes add back that `revive` holds under its id
 * is that object again, its fields rewritten, instead of a new one.
 * @internal
 */
export function replayIntoMesh(
    mesh: HalfEdgeMesh,
    target: unknown,
    changes: Readonly<Record<string, RecordChanges>>,
    revive?: ReplayRevive,
): boolean {
    if (!canReplay(changes)) return false;
    const json = target as Record<string, RecordJSON>;
    const vertexChanges = changes.vertices;
    const halfEdgeChanges = changes.halfEdges;
    const faceChanges = changes.faces;
    const index = mesh.spatialIndex;
    // Hide and Show — a record that hides marks the mesh for the gate.
    for (const c of [vertexChanges, halfEdgeChanges, faceChanges]) {
        if (!c) continue;
        for (const r of c.set.values()) if (r.hidden === true) { markMayHide(mesh); break; }
    }

    // What the index must re-read, and the faces whose loop-simplicity
    // cache a change may have made stale.
    const staleFaces = new Set<Face>();
    const reindexEdges = new Set<HalfEdge>();
    const reindexFaces = new Set<Face>();
    // A half-edge left as it was whose ring follows its twin's loop
    // (`rotationNext === twin.next`, saved as an absent key): its twin is
    // about to change, and the ring must follow it again.
    const derivedNeighbors: HalfEdge[] = [];
    const noteNeighbor = (h: HalfEdge | null): void => {
        if (!h || halfEdgeChanges?.set.has(h.id) || halfEdgeChanges?.removed.has(h.id)) return;
        if (h.rotationNext === (h.twin ? h.twin.next : null)) derivedNeighbors.push(h);
    };

    // 1. Removals.
    const removedFaces: string[] = [];
    for (const id of halfEdgeChanges?.removed ?? []) {
        const h = mesh.halfEdges.get(id);
        if (!h) throw new Error(`replay: half-edge ${id} is not in the mesh`);
        if (h.face) staleFaces.add(h.face);
        noteNeighbor(h.twin);
        mesh.halfEdges.delete(id);
        index.remove(id);
    }
    for (const id of faceChanges?.removed ?? []) {
        if (!mesh.faces.delete(id)) throw new Error(`replay: face ${id} is not in the mesh`);
        index.remove(id);
        removedFaces.push(id);
    }
    for (const id of vertexChanges?.removed ?? []) {
        if (!mesh.vertices.delete(id)) throw new Error(`replay: vertex ${id} is not in the mesh`);
        index.remove(id);
    }

    // 2. Every vertex and face the changes set, minted or rewritten, so a
    //    half-edge can name any of them.
    const movedVertices: Vertex[] = [];
    const setVertices: Vertex[] = [];
    for (const [id, r] of vertexChanges?.set ?? []) {
        let v = mesh.vertices.get(id);
        const position = r.position as number[];
        if (!v) {
            const was = revive?.vertices?.get(id);
            if (was) {
                // Its `halfEdge` is linked with the rest below.
                was.position.fromArray(position);
                v = was;
            } else {
                v = newVertex({ id, position: new Vector3().fromArray(position), halfEdge: null });
            }
            readVertex(v, r);
            mesh.vertices.set(id, v);
            movedVertices.push(v);
        } else {
            const p = v.position;
            if (p.x !== position[0] || p.y !== position[1] || p.z !== position[2]) {
                p.fromArray(position);
                movedVertices.push(v);
            }
            readVertex(v, r);
        }
        setVertices.push(v);
    }
    const setFaces: Face[] = [];
    const addedFaces = new Set<string>();
    for (const [id, r] of faceChanges?.set ?? []) {
        let f = mesh.faces.get(id);
        if (!f) {
            f = revive?.faces?.get(id) ?? newFace({ id, outerLoop: null, innerLoops: [], surface: { kind: 'planar' } });
            f.isSimpleCache = null;
            readFace(f, r);
            mesh.faces.set(id, f);
            addedFaces.add(id);
        } else {
            readFace(f, r);
            f.isSimpleCache = null;
        }
        setFaces.push(f);
        reindexFaces.add(f);
    }

    // 3. Half-edges: minted or rewritten, then linked.
    const setHalfEdges: HalfEdge[] = [];
    for (const [id, r] of halfEdgeChanges?.set ?? []) {
        const vertex = mesh.vertices.get(r.vertex);
        if (!vertex) throw new Error(`replay: half-edge ${id} names vertex ${r.vertex}, which is not in the mesh`);
        const face = r.face ? mesh.faces.get(r.face) || null : null;
        // A record of a save that shares its edges' surfaces names them by place in its `curveGrids`.
        const curve = r.curve ? edgeCurveFromJSON(curveWithGrids(r.curve, json.curveGrids)) : LINE_CURVE;
        let h = mesh.halfEdges.get(id);
        if (h) {
            if (h.face) staleFaces.add(h.face);
            noteNeighbor(h.twin);
        } else {
            // Put back as itself; every link is rewritten from its record below.
            h = revive?.halfEdges?.get(id);
            if (h) mesh.halfEdges.set(id, h);
        }
        if (!h) {
            h = newHalfEdge({
                id, vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face, curve,
            });
            readHalfEdge(h, r);
            mesh.halfEdges.set(id, h);
        } else {
            h.vertex = vertex;
            h.face = face;
            h.curve = curve;
            readHalfEdge(h, r);
        }
        if (face) staleFaces.add(face);
        setHalfEdges.push(h);
    }
    const deriveRing: HalfEdge[] = [];
    for (const h of setHalfEdges) linkHalfEdge(mesh, h, halfEdgeChanges!.set.get(h.id), deriveRing);
    for (const v of setVertices) {
        const id = vertexChanges!.set.get(v.id).halfEdge;
        v.halfEdge = (id && mesh.halfEdges.get(id)) || null;
    }
    for (const f of setFaces) linkFace(mesh, f, faceChanges!.set.get(f.id));
    // The rings the threaded loops give (as the load derives them), for
    // the records that leave `rotationNext` out and for the neighbors
    // noted above whose twin changed.
    for (const h of derivedNeighbors) {
        if (mesh.halfEdges.get(h.id) === h && h.twin && mesh.halfEdges.get(h.twin.id) === h.twin) deriveRing.push(h);
    }
    // As the load leaves a fresh half-edge (`writeVertexRingFromThreading`
    // from a null entry): `twin.next`, which is null for a detached wire.
    for (const h of deriveRing) h.rotationNext = h.twin ? h.twin.next : null;

    // 4. One curve object per edge, its two halves sharing it (as the load
    //    leaves them): a half-edge set beside a twin left as it was takes
    //    the twin's; a pair both set shares the first one's.
    const shared = new Set<HalfEdge>();
    for (const h of setHalfEdges) {
        const t = h.twin;
        if (h.curve.type === 'line' || !t || shared.has(h)) continue;
        if (halfEdgeChanges!.set.has(t.id)) t.curve = h.curve;
        else if (t.curve.type !== 'line') h.curve = t.curve;
        shared.add(h);
        shared.add(t);
    }
    // ADR-110 D6: every use of an edge with a stored ring shares one
    // curve, a member left as it was keeping its own for the rest.
    const rings = new Set<HalfEdge>();
    for (const h of setHalfEdges) {
        const ring = captureStoredRing(h);
        if (!ring || ring.members.some((m) => rings.has(m))) continue;
        for (const m of ring.members) rings.add(m);
        const keep = ring.members.find((m) => !halfEdgeChanges!.set.has(m.id)) ?? ring.members[0];
        for (const m of ring.members) for (const x of [m, m.twin]) if (x) x.curve = keep.curve;
    }
    // The ring's checker and copier, as a load that reads one starts it.
    if (rings.size > 0) void loadRadialRing().catch(() => undefined);

    // 5. What the load binds after every face exists: a trim's host face,
    //    and the evaluator a developed curve needs. A face minted or
    //    removed here can be the host of a trim the changes left alone.
    const rebind = addedFaces.size > 0 || removedFaces.length > 0;
    // Only a curved half-edge has a trim or a developed curve.
    const trims = rebind ? mesh.curvedHalfEdges() : setHalfEdges.values();
    for (const h of trims) {
        const c = h.curve;
        if (isByValueSurfaceBorne(c)) developedArcImplOrNull();
        if (c.type !== 'surface-trim') continue;
        const host = mesh.faces.get(c.hostFaceId);
        if (host) bindSurfaceTrimHost(c, host);
        else unbindSurfaceTrimHost(c);
        if (c.uvCurve.type === 'developed-arc' || c.uvCurve.type === 'geodesic-circle') developedArcImplOrNull();
    }

    // 6. The derivation records, each read whole when it changed.
    for (const key of Object.keys(changes)) {
        const read = Object.hasOwn(RECORD_STORES, key) ? RECORD_STORES[key] : undefined;
        if (read) read(mesh, json[key], json, changes);
    }

    // 7. The record order: an added record goes to the end of its map,
    //    where the snapshot puts it at its index.
    //    An entity put back at the end takes a new place in the mesh's
    //    order, which an ordered index keeps its cells in (`IndexOrder.ts`).
    if (vertexChanges?.reorder) reorder(mesh.vertices, json.vertices, index);
    if (halfEdgeChanges?.reorder) reorder(mesh.halfEdges, json.halfEdges, index);
    if (faceChanges?.reorder) reorder(mesh.faces, json.faces, index);

    // 8. The spatial index: every vertex set, every edge set or at a
    //    vertex that moved, and every face around those.
    for (const v of setVertices) index.update({ id: v.id, position: v.position, type: 'vertex' });
    for (const h of setHalfEdges) {
        reindexEdges.add(h);
        if (h.twin) reindexEdges.add(h.twin);
    }
    const bound = mesh.loopWalkBound();
    for (const v of movedVertices) {
        for (const h of collectVertexRing(v, bound, 'replay')) {
            reindexEdges.add(h);
            if (h.twin) reindexEdges.add(h.twin);
        }
    }
    for (const h of reindexEdges) {
        if (mesh.halfEdges.get(h.id) !== h) continue;
        const startV = h.twin ? h.twin.vertex : h.vertex;
        index.update({
            id: h.id, position: startV.position, type: 'edge', start: startV.position, end: h.vertex.position,
        } as SpatialItem);
        if (h.face) reindexFaces.add(h.face);
    }
    for (const f of reindexFaces) {
        if (mesh.faces.get(f.id) !== f) continue;
        if (f.outerLoop) mesh.reindexFace(f);
        else index.remove(f.id);
    }
    for (const f of staleFaces) f.isSimpleCache = null;
    return true;
}

/**
 * Put `map` in the order of `records` (the target's array for it): find
 * where the two first part, and set every entry from there on again, in
 * the target's order.
 */
function reorder<V>(map: Map<string, V>, records: readonly { id: string }[] | undefined, index: SpatialIndex): void {
    const order = records ?? [];
    if (order.length !== map.size) throw new Error('replay: a collection does not hold the target\'s records');
    let i = 0;
    for (const id of map.keys()) {
        if (id !== order[i].id) break;
        i++;
    }
    if (i === order.length) return;
    const tail: [string, V][] = [];
    for (let k = i; k < order.length; k++) {
        const id = order[k].id;
        const value = map.get(id);
        if (value === undefined) throw new Error(`replay: ${id} is not in the mesh`);
        tail.push([id, value]);
    }
    for (const [id] of tail) map.delete(id);
    for (const [id, value] of tail) map.set(id, value);
    for (const [id] of tail) index.touch(id);
}

/**
 * The mesh's side of an undo replayed in place, as `ReplayStep.ts` takes
 * it (that module may not import the kernel): the write, and a mesh's
 * change journal (none for a mesh built with the journal off, whose plain
 * maps no journal sees).
 * @internal
 */
export const meshReplaySide = {
    into: (kernel: unknown, target: unknown, changes: Readonly<Record<string, RecordChanges>>): boolean =>
        kernel instanceof HalfEdgeMesh && replayIntoMesh(kernel, target, changes),
    journal: (kernel: unknown) =>
        kernel instanceof HalfEdgeMesh && kernel.halfEdges instanceof JournalMap ? kernel.journal : null,
    checkpoint: (kernel: unknown, prev: unknown, written: readonly unknown[], since?: number): unknown =>
        kernel instanceof HalfEdgeMesh ? checkpointFrom(kernel, prev, written, since) : null,
    serial: insertionSerial,
    adopted: (kernel: unknown, token: unknown): void => {
        if (kernel instanceof HalfEdgeMesh && kernel.halfEdges instanceof JournalMap) adoptLoaded(kernel, token);
    },
    restore: (kernel: unknown, target: unknown): boolean =>
        kernel instanceof HalfEdgeMesh && restoreFromJournal(kernel, target as Record<string, unknown>),
    rebase: (kernel: unknown, from: unknown, to: unknown): void => {
        if (kernel instanceof HalfEdgeMesh) rebaseRestorePoint(kernel, from as Record<string, unknown>, to as Record<string, unknown>);
    },
};
