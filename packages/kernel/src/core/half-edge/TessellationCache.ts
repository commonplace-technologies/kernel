/**
 * The incremental frame of the tessellation contract
 * (`KernelTessellation.ts`): which faces and edges changed since the last
 * frame, and the last frame's records for the rest. Off first paint
 * (`loadTessellationDigest`): the first frame emits everything anyway.
 *
 * A face's dirty signal is its face-model key (`FaceContentKey.ts`: its
 * surface, every loop's half-edges, their ends and curves, a trim's host,
 * the lazy evaluators loaded) folded into a digest with its color, its
 * kind and the smoothed normals at its corners; an edge's is the same
 * key's edge entry with its softness. A change of options, or of a lazy
 * evaluator that changes how every face reads, drops every record. A
 * `host-patch` face, its rail host and their shared rim edges come off the
 * composer's grid, which reads the whole mesh: they are re-emitted every
 * frame.
 *
 * ## On a journaled mesh (ADR-120 P4, D6.2)
 *
 * A face or edge whose record reads only what the journal sees (a flat or
 * ruled face with straight edges and no hole; a straight edge) is
 * *plain*, and is kept on the journal's word: it is not digested unless
 * it, one of its half-edges or one of its corners was written since the
 * last frame. Every other is digested every frame, as before, and
 * everything is when the journal cannot say what changed.
 *
 * When no half-edge was written or added or removed, no face was added or
 * removed and nothing comes off the composer's grid (a drag, a recolor),
 * the frame is read off the last one by position: only the faces and
 * edges at a written vertex or face, the faces with a smoothed corner in
 * this frame or the last, and those that are not plain, are visited at
 * all. Under vitest every record kept on
 * the journal's word is checked against its digest.
 *
 * When faces or edges were added or removed (2026-10-31), the frame is the last one *spliced*: the mesh's maps
 * keep insertion order, so the survivors come in the same order and what
 * was added after them; each survivor nothing written touches keeps its
 * record by position, without a cache lookup, and the frame says where
 * each record was in the last one (`TessellationFrame.spliced`), so the
 * renderer copies its buffers in runs. A survivor out of order reads the
 * frame whole.
 * @internal
 */
import { ContentDigest } from '../math/FaceContentKey';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { hostPatchImplOrNull } from './HostPatchCore';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import type { FaceSurface } from './FaceSurface';
import type { EdgePolyline, FaceTriangles, FrameSource, FrameSplice, TessellationFrame } from './KernelTessellation';
import { quantizedLinear } from './RenderDeviation';
import { isClosedBandSeam } from './ClosedBandSeamEdge';
import { hostEnvVar, KERNEL_SELF_CHECKS } from '../hostEnvironment';

interface Cached<T> {
    digest: number;
    record: T | null;
    /** A plain face's outline corner ids, or `[]` for a plain edge; `null` when not plain. */
    corners: readonly string[] | null;
    /** A filled face's or rim edge's fill token when it was read (kept while the fill hands back the same). */
    token?: number;
    /**
     * A plain face's surface record, and a ruled face's rails: a record
     * written in place is not journaled, so the face is kept only while
     * these are the same objects.
     */
    surface?: FaceSurface;
    railA?: HalfEdge;
    railB?: HalfEdge;
}

/** The last frame of a journaled mesh, by position (the drag frame reads it). */
interface LastFrame {
    /** The frame itself (a spliced frame says where its records were in it). */
    frame: TessellationFrame;
    faceShape: number;
    edgeShape: number;
    faceList: Face[];
    /** Aligned with `faceList`. */
    faceRecords: Array<FaceTriangles | null>;
    edgeList: readonly HalfEdge[];
    /** Aligned with `edgeList`. */
    edgeRecords: EdgePolyline[];
    /** The faces with a smoothed corner in it (read every frame: smoothing reads the faces around). */
    smoothed: Set<number>;
    /** The faces that are not plain (read every frame). */
    irregular: Set<Face>;
    /** The frame drew from a fill (a face's or rim's record holds the fill's drawing). */
    filled: boolean;
    /** Built by the first drag frame after it. */
    index: FrameIndex | null;
}

interface FrameIndex {
    faceAt: Map<Face, number>;
    /** Either half-edge's id → its edge's slot. */
    edgeAt: Map<string, number>;
    facesAtVertex: Map<Vertex, number[]>;
    edgesAtVertex: Map<Vertex, number[]>;
    /** Faces and edges that are not plain: visited every frame. */
    faceAlways: Set<number>;
    edgeAlways: Set<number>;
}

interface CacheState {
    globalKey: string;
    faces: Map<string, Cached<FaceTriangles>>;
    edges: Map<string, Cached<EdgePolyline>>;
    last: LastFrame | null;
}

interface Owner {
    cache: unknown;
    /** The mesh's change journal, read once a frame (a journaled mesh). */
    journal?: JournalReader;
}

/** What the journal says changed since the last frame. */
interface Dirty {
    faces: Set<Face>;
    /** Every half-edge written, added or removed, and its twin. */
    halves: Set<HalfEdge>;
    /** The vertices written, added or removed, and their ids. */
    vertices: Vertex[];
    vertexIds: Set<string>;
    /** A half-edge was written, added or removed. */
    halfEdgeWritten: boolean;
}

/**
 * Under vitest, every record kept on the journal's word is checked
 * against its digest (ADR-120 D6.2: the journal is never trusted
 * untested); not while `TESS_BENCH=1` times the frame.
 */
const CHECK_KEPT: boolean =
    KERNEL_SELF_CHECKS
    && hostEnvVar('TESS_BENCH') !== '1';

/**
 * One frame of `source`, re-emitting only what changed since the frame
 * before it on `owner` (one tessellation; its state lives on it).
 * @internal
 */
export function incrementalFrame(owner: Owner, source: FrameSource): TessellationFrame {
    const { mesh, options } = source;
    // The model-size cap moves with `linear` only at a power of two.
    const globalKey = [
        options.curvature, options.faceDebug, quantizedLinear(options.linear),
        developedArcImplOrNull() !== null, trimmedRailImplOrNull() !== null,
        surfaceIntersectionImplOrNull() !== null, hostPatchImplOrNull() !== null,
    ].join();
    let state = owner.cache as CacheState | null;
    if (!state || state.globalKey !== globalKey) {
        state = { globalKey, faces: new Map(), edges: new Map(), last: null };
        owner.cache = state;
    }

    let dirty: Dirty | null = null;
    const faces = mesh.faces, halfEdges = mesh.halfEdges;
    const journaled = faces instanceof JournalMap && halfEdges instanceof JournalMap;
    if (journaled) {
        owner.journal ??= mesh.journal.listen();
        const read = owner.journal.read();
        if (!read.untracked) dirty = dirtyOf(read.entities);
    }
    const frame = new Frame(state, source, dirty);
    const last = state.last;
    // A fill's faces and rims are read as written when they changed.
    const spliceable = source.fill ? last?.filled === true && source.fillChanged !== null : last?.filled === false;
    if (journaled && dirty && last && spliceable && !dirty.halfEdgeWritten
        && (faces as JournalMap<Face>).shape === last.faceShape
        && (halfEdges as JournalMap<HalfEdge>).shape === last.edgeShape) {
        return frame.drag(last, dirty);
    }
    const edgeList = !journaled || !dirty || dirty.halfEdgeWritten || !last
        || (halfEdges as JournalMap<HalfEdge>).shape !== last.edgeShape
        ? source.edges()
        : last.edgeList;
    // Faces or edges added or removed: the last frame, spliced, when the
    // survivors kept their order (a map keeps insertion order).
    const out = (journaled && dirty && last && spliceable ? frame.splice(last, dirty, edgeList) : null)
        ?? frame.whole(edgeList);
    state.last = journaled ? {
        frame: out.frame,
        faceShape: (faces as JournalMap<Face>).shape,
        edgeShape: (halfEdges as JournalMap<HalfEdge>).shape,
        faceList: out.faceList,
        faceRecords: out.faceRecords,
        edgeList,
        edgeRecords: out.edgeRecords,
        smoothed: out.smoothed,
        irregular: out.irregular,
        filled: source.fill !== null,
        index: null,
    } : null;
    return out.frame;
}

/** One frame's reads: a face or an edge, digested, kept or emitted. */
class Frame {
    private readonly d = new ContentDigest();
    private readonly faceMap: { faces: Map<string, Face> };
    private smoothByFace: Map<string, Array<string | number>> | null = null;
    readonly reemittedFaces: string[] = [];
    readonly reemittedEdges: string[] = [];
    /** Whether the face {@link face} last read is plain (kept on the journal's word next time). */
    private plain = false;

    private readonly state: CacheState;
    private readonly source: FrameSource;
    private readonly dirty: Dirty | null;

    constructor(state: CacheState, source: FrameSource, dirty: Dirty | null) {
        this.state = state;
        this.source = source;
        this.dirty = dirty;
        this.faceMap = { faces: source.mesh.faces };
    }

    /** Every face and edge, in model order. */
    whole(edgeList: readonly HalfEdge[]): FrameOut {
        const { state, source } = this;
        const edgeRecords: EdgePolyline[] = new Array(edgeList.length);
        for (let i = 0; i < edgeList.length; i++) edgeRecords[i] = this.edge(edgeList[i], true);
        if (state.edges.size > edgeList.length) {
            const seen = new Set<string>();
            for (const edge of edgeList) seen.add(edge.id);
            for (const id of state.edges.keys()) if (!seen.has(id)) state.edges.delete(id);
        }
        const mesh = source.mesh;
        const faceList: Face[] = new Array(mesh.faces.size);
        const faceRecords: Array<FaceTriangles | null> = new Array(mesh.faces.size);
        const faces: FaceTriangles[] = [];
        const smoothed = new Set<number>();
        const irregular = new Set<Face>();
        let i = 0;
        for (const face of mesh.faces.values()) {
            const record = this.face(face, true);
            if (!this.plain) irregular.add(face);
            if (this.smoothOf(face.id)) smoothed.add(i);
            faceList[i] = face;
            faceRecords[i++] = record;
            if (record) faces.push(record);
        }
        if (state.faces.size > mesh.faces.size) {
            for (const id of state.faces.keys()) if (!mesh.faces.has(id)) state.faces.delete(id);
        }
        return {
            frame: { faces, edges: edgeRecords.slice(), reemittedFaces: this.reemittedFaces, reemittedEdges: this.reemittedEdges },
            faceList, faceRecords, edgeRecords, smoothed, irregular,
        };
    }

    /**
     * The last frame with faces and edges added or removed: each survivor
     * that nothing written touches keeps its last record, read by
     * position, and the rest are read as {@link whole} reads them. A map
     * keeps insertion order, so the survivors are in the same order and
     * what was added comes after them; `null` (read whole) when they are
     * not. Kept: an edge that is straight, not written, whose ends did
     * not move and whose rim the fill drew as it did; a face that is
     * plain, not written, has no written corner and no smoothed one, now
     * or in the last frame, and the fill drew as it did.
     */
    splice(last: LastFrame, dirty: Dirty, edgeList: readonly HalfEdge[]): FrameOut | null {
        const { state, source } = this;
        const mesh = source.mesh;
        // The faces at a written vertex (a plain face reads its corners).
        const touched = new Set<Face>(dirty.faces);
        const changed = source.fillChanged;
        if (changed) {
            for (const id of changed.faces) {
                const face = mesh.faces.get(id);
                if (face) touched.add(face);
            }
        }
        const bound = mesh.loopWalkBound();
        for (const v of dirty.vertices) {
            if (mesh.vertices.get(v.id) !== v || !v.halfEdge) continue;
            let h: HalfEdge | null = v.halfEdge;
            for (let k = 0; h && k < bound; k++) {
                if (h.face) touched.add(h.face);
                if (h.twin?.face) touched.add(h.twin.face);
                h = h.rotationNext;
                if (h === v.halfEdge) break;
            }
            // A ring that does not close: read everything.
            if (h !== v.halfEdge) return null;
        }
        const smoothedIds = new Set<string>();
        for (const key of source.smooth.keys()) smoothedIds.add(key.slice(0, key.indexOf('|')));
        for (const i of last.smoothed) touched.add(last.faceList[i]);
        // Removed: their cache entries go.
        for (const f of dirty.faces) if (mesh.faces.get(f.id) !== f) state.faces.delete(f.id);
        for (const h of dirty.halves) if (mesh.halfEdges.get(h.id) !== h) state.edges.delete(h.id);

        const edgeRecords: EdgePolyline[] = new Array(edgeList.length);
        const edgeFrom = new Int32Array(edgeList.length).fill(-1);
        const lastEdges = last.edgeList;
        let j = 0;
        for (let i = 0; i < edgeList.length; i++) {
            const edge = edgeList[i];
            while (j < lastEdges.length && lastEdges[j] !== edge && !isDrawn(mesh.halfEdges, lastEdges[j])) j++;
            if (j < lastEdges.length && lastEdges[j] === edge) {
                const record = last.edgeRecords[j++];
                if (!dirty.halves.has(edge) && edge.curve.type === 'line' && !changed?.rims.has(edge.id)
                    && !dirty.vertexIds.has(record.startId) && !dirty.vertexIds.has(record.endId)) {
                    edgeRecords[i] = record;
                    edgeFrom[i] = j - 1;
                    continue;
                }
            } else if (!dirty.halves.has(edge)) return null;
            edgeRecords[i] = this.edge(edge, true);
        }

        const faceList: Face[] = new Array(mesh.faces.size);
        const faceRecords: Array<FaceTriangles | null> = new Array(mesh.faces.size);
        const faces: FaceTriangles[] = [];
        const smoothed = new Set<number>();
        const irregular = new Set<Face>();
        const lastFaces = last.faceList;
        // `faceFrom` is filled for the faces with a fill; `drawn` counts
        // the last frame's filled faces passed (its index in `frame.faces`).
        const faceFrom: number[] = [];
        let drawn = 0;
        j = 0;
        let i = 0;
        for (const face of mesh.faces.values()) {
            while (j < lastFaces.length && lastFaces[j] !== face && mesh.faces.get(lastFaces[j].id) !== lastFaces[j]) {
                if (last.faceRecords[j++]) drawn++;
            }
            let record: FaceTriangles | null;
            const smooth = smoothedIds.has(face.id);
            let from = -1;
            if (j < lastFaces.length && lastFaces[j] === face) {
                const was = last.faceRecords[j++];
                if (was) drawn++;
                if (!touched.has(face) && !smooth && !last.irregular.has(face)) {
                    record = was;
                    from = drawn - 1;
                } else {
                    record = this.face(face, true);
                    if (!this.plain) irregular.add(face);
                }
            } else if (dirty.faces.has(face)) {
                record = this.face(face, true);
                if (!this.plain) irregular.add(face);
            } else return null;
            if (smooth) smoothed.add(i);
            faceList[i] = face;
            faceRecords[i++] = record;
            if (record) {
                faces.push(record);
                faceFrom.push(from);
            }
        }
        if (CHECK_KEPT) this.checkSpliced(edgeList, edgeRecords, faceList, faceRecords);
        // One frame back only: the last frame lets go of the one before it.
        (last.frame as { spliced?: FrameSplice }).spliced = undefined;
        const spliced: FrameSplice = { from: last.frame, edges: edgeFrom, faces: Int32Array.from(faceFrom) };
        return {
            frame: { faces, edges: edgeRecords.slice(), reemittedFaces: this.reemittedFaces, reemittedEdges: this.reemittedEdges, spliced },
            faceList, faceRecords, edgeRecords, smoothed, irregular,
        };
    }

    /** Every record a spliced frame kept, against the cache and its digest. */
    private checkSpliced(
        edgeList: readonly HalfEdge[], edgeRecords: readonly EdgePolyline[],
        faceList: readonly Face[], faceRecords: ReadonlyArray<FaceTriangles | null>,
    ): void {
        edgeList.forEach((edge, i) => {
            const hit = this.state.edges.get(edge.id);
            if (!hit || hit.record !== edgeRecords[i] || this.edgeDigest(edge, this.rimToken(edge.id)) !== hit.digest) stale('edge', edge.id);
        });
        faceList.forEach((face, i) => {
            const hit = this.state.faces.get(face.id);
            if (!hit || hit.record !== faceRecords[i] || this.faceDigest(face, this.smoothOf(face.id), this.faceToken(face.id)) !== hit.digest) stale('face', face.id);
        });
    }

    /**
     * The last frame with only what the journal names visited: the faces
     * and edges at a written vertex, the faces written, and those that
     * are not plain. Nothing was added, removed or rewired since it.
     */
    drag(last: LastFrame, dirty: Dirty): TessellationFrame {
        const index = last.index ??= this.indexOf(last);
        const edgeVisit = new Set(index.edgeAlways);
        const faceVisit = new Set(index.faceAlways);
        for (const v of dirty.vertices) {
            for (const i of index.edgesAtVertex.get(v) ?? EMPTY_SLOTS) edgeVisit.add(i);
            for (const i of index.facesAtVertex.get(v) ?? EMPTY_SLOTS) faceVisit.add(i);
        }
        for (const f of dirty.faces) {
            const i = index.faceAt.get(f);
            if (i !== undefined) faceVisit.add(i);
        }
        // The faces and rims the fill drew anew.
        const changed = this.source.fillChanged;
        if (changed) {
            for (const id of changed.faces) {
                const f = this.source.mesh.faces.get(id);
                const i = f ? index.faceAt.get(f) : undefined;
                if (i !== undefined) faceVisit.add(i);
            }
            for (const id of changed.rims) {
                const i = index.edgeAt.get(id);
                if (i !== undefined) edgeVisit.add(i);
            }
        }
        // The faces smoothed now or in the last frame (a move can turn
        // smoothing on or off at a corner).
        for (const i of last.smoothed) faceVisit.add(i);
        const smoothed = new Set<number>();
        for (const key of this.source.smooth.keys()) {
            const face = this.source.mesh.faces.get(key.slice(0, key.indexOf('|')));
            const i = face ? index.faceAt.get(face) : undefined;
            if (i !== undefined) { smoothed.add(i); faceVisit.add(i); }
        }
        last.smoothed = smoothed;
        for (const i of edgeVisit) {
            const record = this.edge(last.edgeList[i], false);
            last.edgeRecords[i] = record;
            if (this.state.edges.get(record.id)?.corners === null) index.edgeAlways.add(i);
        }
        for (const i of faceVisit) {
            const face = last.faceList[i];
            last.faceRecords[i] = this.face(face, false);
            if (!this.plain) {
                index.faceAlways.add(i);
                last.irregular.add(face);
            } else last.irregular.delete(face);
        }
        if (CHECK_KEPT) this.checkKept(last, edgeVisit, faceVisit);
        const faces: FaceTriangles[] = [];
        for (const r of last.faceRecords) if (r) faces.push(r);
        last.frame = { faces, edges: last.edgeRecords.slice(), reemittedFaces: this.reemittedFaces, reemittedEdges: this.reemittedEdges };
        return last.frame;
    }

    /** One edge's record; with `trust`, kept on the journal's word when it may be. */
    private edge(edge: HalfEdge, trust: boolean): EdgePolyline {
        const { state, source, dirty } = this;
        const token = this.rimToken(edge.id);
        const hit = state.edges.get(edge.id);
        if (trust && dirty && hit?.record && hit.corners && (hit.token ?? null) === token
            && !dirty.halves.has(edge) && !dirty.vertexIds.has(hit.record.startId) && !dirty.vertexIds.has(hit.record.endId)
            // A seam's ink follows its face's surface (`isClosedBandSeam`).
            && !(edge.face && edge.face === edge.twin?.face && dirty.faces.has(edge.face))) {
            if (CHECK_KEPT && this.edgeDigest(edge, token) !== hit.digest) stale('edge', edge.id);
            return hit.record;
        }
        const digest = this.edgeDigest(edge, token);
        if (digest !== null && hit?.record && hit.digest === digest) return hit.record;
        const record = source.emitEdge(edge);
        this.reemittedEdges.push(edge.id);
        if (digest !== null) {
            const entry: Cached<EdgePolyline> = { digest, record, corners: edge.curve.type === 'line' ? EMPTY_IDS : null };
            if (token !== null) entry.token = token;
            state.edges.set(edge.id, entry);
        } else state.edges.delete(edge.id);
        return record;
    }

    /** One face's record (`null`: no fill); with `trust`, kept on the journal's word when it may be. */
    private face(face: Face, trust: boolean): FaceTriangles | null {
        const { state, source, dirty } = this;
        const token = this.faceToken(face.id);
        const hit = state.faces.get(face.id);
        const smoothed = this.smoothOf(face.id);
        // A smoothed corner reads the faces around it: digested. A filled
        // face's triangles are the fill's: kept while the fill hands back
        // the same drawing (its token), re-read when it changes.
        if (trust && dirty && hit?.corners && (hit.token ?? null) === token && smoothed === undefined
            && face.innerLoops.length === 0 && sameSurface(face, hit)
            && !dirty.faces.has(face) && !anyIn(hit.corners, dirty.vertexIds)) {
            if (CHECK_KEPT && this.faceDigest(face, smoothed, token) !== hit.digest) stale('face', face.id);
            this.plain = true;
            return hit.record;
        }
        const digest = this.faceDigest(face, smoothed, token);
        if (digest !== null && hit && hit.digest === digest) {
            this.plain = hit.corners !== null;
            return hit.record;
        }
        const record = source.emitFace(face);
        this.reemittedFaces.push(face.id);
        if (digest !== null) {
            const entry = plainEntry(face, digest, record, source.mesh.loopWalkBound());
            if (token !== null) entry.token = token;
            state.faces.set(face.id, entry);
            this.plain = entry.corners !== null;
        } else {
            state.faces.delete(face.id);
            this.plain = false;
        }
        return record;
    }

    /** The fill's token for a face's drawing (`null`: the fill has none). */
    private faceToken(id: string): number | null {
        const { source } = this;
        return source.fill?.faces.has(id) === true ? source.fillToken('face', id) : null;
    }

    /** The fill's token for a rim's polyline (`null`: the fill has none). */
    private rimToken(id: string): number | null {
        const { source } = this;
        return source.fill?.rimPolylines.has(id) === true ? source.fillToken('rim', id) : null;
    }

    private edgeDigest(edge: HalfEdge, fillToken: number | null = null): number | null {
        this.d.begin().edge(edge);
        if (fillToken !== null) this.d.push(fillToken);
        this.d.push(edge.isSoft === true);
        // Drawn soft too (`isClosedBandSeam`), which reads its faces' surfaces.
        this.d.push(isClosedBandSeam(edge));
        this.d.push(edge.crease?.kind ?? 0);
        return this.d.result();
    }

    private faceDigest(face: Face, corners: Array<string | number> | undefined, fillToken: number | null = null): number | null {
        const d = this.d;
        d.begin().faceModel(face, this.faceMap);
        if (fillToken !== null) d.push(fillToken);
        d.push(face.color);
        d.push(face.kind);
        d.push(corners?.length ?? 0);
        if (corners) for (const c of corners) d.push(c);
        return d.result();
    }

    /** A face's smoothed corners, for its digest. */
    private smoothOf(faceId: string): Array<string | number> | undefined {
        if (this.source.smooth.size === 0) return undefined;
        if (!this.smoothByFace) {
            const byFace = new Map<string, Array<string | number>>();
            for (const [key, n] of this.source.smooth) {
                const bar = key.indexOf('|');
                const fid = key.slice(0, bar);
                let list = byFace.get(fid);
                if (!list) byFace.set(fid, list = []);
                list.push(key.slice(bar + 1), n.x, n.y, n.z);
            }
            this.smoothByFace = byFace;
        }
        return this.smoothByFace.get(faceId);
    }

    /** Where each face and edge of the last frame is, by what it reads. */
    private indexOf(last: LastFrame): FrameIndex {
        const { state } = this;
        const bound = this.source.mesh.loopWalkBound();
        const index: FrameIndex = {
            faceAt: new Map(), edgeAt: new Map(), facesAtVertex: new Map(), edgesAtVertex: new Map(),
            faceAlways: new Set(), edgeAlways: new Set(),
        };
        const at = (map: Map<Vertex, number[]>, v: Vertex, i: number) => {
            const list = map.get(v);
            if (list) list.push(i);
            else map.set(v, [i]);
        };
        last.edgeList.forEach((edge, i) => {
            if (!state.edges.get(edge.id)?.corners) index.edgeAlways.add(i);
            // A seam's ink follows its face's surface (`isClosedBandSeam`),
            // which no vertex write names: one per closed band, read each frame.
            else if (edge.face && edge.face === edge.twin?.face) index.edgeAlways.add(i);
            index.edgeAt.set(edge.id, i);
            if (edge.twin) index.edgeAt.set(edge.twin.id, i);
            at(index.edgesAtVertex, edge.vertex, i);
            if (edge.twin) at(index.edgesAtVertex, edge.twin.vertex, i);
        });
        last.faceList.forEach((face, i) => {
            index.faceAt.set(face, i);
            if (!state.faces.get(face.id)?.corners) {
                index.faceAlways.add(i);
                return;
            }
            // A plain face reads its outer loop: its corners, and each
            // half-edge's twin's end, which is a corner too.
            const start = face.outerLoop!;
            let h: HalfEdge | null = start;
            for (let k = 0; h && k < bound; k++) {
                at(index.facesAtVertex, h.vertex, i);
                h = h.next;
                if (h === start) break;
            }
        });
        return index;
    }

    /** Every plain record the drag frame kept, against its digest. */
    private checkKept(last: LastFrame, edgeVisit: ReadonlySet<number>, faceVisit: ReadonlySet<number>): void {
        last.edgeList.forEach((edge, i) => {
            if (edgeVisit.has(i)) return;
            const hit = this.state.edges.get(edge.id);
            if (!hit || hit.record !== last.edgeRecords[i] || this.edgeDigest(edge, this.rimToken(edge.id)) !== hit.digest) stale('edge', edge.id);
        });
        last.faceList.forEach((face, i) => {
            if (faceVisit.has(i)) return;
            const hit = this.state.faces.get(face.id);
            if (!hit || hit.record !== last.faceRecords[i] || !sameSurface(face, hit) || face.innerLoops.length !== 0
                || this.faceDigest(face, this.smoothOf(face.id), this.faceToken(face.id)) !== hit.digest) stale('face', face.id);
        });
    }
}

/** What {@link Frame.whole} and {@link Frame.splice} read. */
interface FrameOut {
    frame: TessellationFrame;
    faceList: Face[];
    faceRecords: Array<FaceTriangles | null>;
    edgeRecords: EdgePolyline[];
    smoothed: Set<number>;
    irregular: Set<Face>;
}

/** A half-edge of the last frame's edge list still in the mesh. */
function isDrawn(halfEdges: ReadonlyMap<string, HalfEdge>, h: HalfEdge): boolean {
    return halfEdges.get(h.id) === h;
}

const EMPTY_IDS: readonly string[] = [];
const EMPTY_SLOTS: readonly number[] = [];

function stale(kind: 'face' | 'edge', id: string): never {
    throw new Error(`TessellationCache: ${kind} ${id} changed behind the journal`);
}

function anyIn(ids: readonly string[], set: ReadonlySet<string>): boolean {
    if (set.size === 0) return false;
    for (const id of ids) if (set.has(id)) return true;
    return false;
}

/** What changed, from the journal's entities. */
function dirtyOf(entities: readonly unknown[]): Dirty {
    const out: Dirty = { faces: new Set(), halves: new Set(), vertices: [], vertexIds: new Set(), halfEdgeWritten: false };
    for (const e of entities) {
        if (e instanceof JournaledFace) {
            out.faces.add(e);
        } else if (e instanceof JournaledHalfEdge) {
            out.halfEdgeWritten = true;
            out.halves.add(e);
            if (e.twin) out.halves.add(e.twin);
        } else if (e instanceof JournaledVertex) {
            out.vertices.push(e);
            out.vertexIds.add(e.id);
        }
    }
    // A face reads its loop's half-edges and their twins.
    for (const h of out.halves) if (h.face) out.faces.add(h.face);
    return out;
}

function sameSurface(face: Face, hit: Cached<FaceTriangles>): boolean {
    const s = face.surface;
    return s === hit.surface && (s.kind !== 'ruled' || (s.railA === hit.railA && s.railB === hit.railB));
}

/**
 * A face's cache entry. It is plain (carries its outline corner ids)
 * when everything its record reads is journaled: its own fields, its
 * outer loop's half-edges (straight), their twins, its corners, and a
 * surface that is flat or ruled between two of those half-edges. No hole.
 */
function plainEntry(face: Face, digest: number, record: FaceTriangles | null, bound: number): Cached<FaceTriangles> {
    const entry: Cached<FaceTriangles> = { digest, record, corners: null };
    const s = face.surface;
    if ((s.kind !== 'planar' && s.kind !== 'ruled') || face.innerLoops.length !== 0) return entry;
    const start = face.outerLoop;
    if (!start) return entry;
    const corners: string[] = [];
    let rails = 0;
    let h: HalfEdge | null = start;
    for (let i = 0; h && i < bound; i++) {
        if (h.curve.type !== 'line') return entry;
        if (s.kind === 'ruled' && (h === s.railA || h === s.railB)) rails++;
        corners.push(h.vertex.id);
        h = h.next;
        if (h === start) {
            if (s.kind === 'ruled' && (rails !== 2 || s.railA === s.railB)) return entry;
            entry.corners = corners;
            entry.surface = s;
            if (s.kind === 'ruled') { entry.railA = s.railA; entry.railB = s.railB; }
            return entry;
        }
    }
    return entry;
}
