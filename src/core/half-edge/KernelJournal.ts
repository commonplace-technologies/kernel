/**
 * ADR-120 — the kernel change journal: which entities a write touched,
 * recorded at the write.
 *
 * A half-edge, face or vertex minted by {@link newHalfEdge},
 * {@link newFace} or {@link newVertex} keeps its fields behind accessors
 * (behind {@link KERNEL_JOURNAL_ON} until the readers land).
 * Each setter records its entity in the journal of the mesh that holds
 * it, so no call site has to report a change and none can forget to:
 * `h.next = x` reads and writes as it always did.
 *
 * ## Only while a reader listens
 *
 * The journal records nothing until a reader {@link KernelJournal.listen}s
 * (P0 measured a write-heavy build 6.7% slower when every write was
 * recorded). With no reader, a setter pays one load and one comparison.
 * While one listens, the first write to an entity in an epoch appends it
 * to the log; later writes in the epoch cost the comparison only.
 *
 * ## Never wrong, only slower
 *
 * A reader's answer is either the entities written since its last read,
 * or **untracked**: read everything, as before the journal. A reader is
 * told untracked when an entity the journal cannot see enters the mesh
 * (an object literal, from a test or a path not yet converted), when one
 * entity is put in two meshes at once, when a map is cleared, or when the
 * log outgrows its bound. A vertex's position (`JournaledPosition`) and a
 * face's `innerLoops` array (`JournaledLoops`) are journaled when written
 * in place. A curve record is never written in place: a writer assigns a
 * new one (`EdgeCurveCopy.ts`), and the kernel's own test run freezes each
 * record as it is assigned, so a write in place throws. What the journal
 * still does not cover (in-place writes to a face's surface record) is the
 * rest of ADR-120 P2: until it lands, no reader may key a cache of a
 * face's surface on the journal alone.
 *
 * Fields that never change what a reader reads are plain: a face's
 * `isSimpleCache` (a cache, written during reads). `lineage` (provenance)
 * is journaled: the kernel never reads it, but a checkpoint built from the
 * journal (plan 070 slice 8, `JournalCheckpoint.ts`) saves it. A half-edge's `crease` (ADR-123: a mark the
 * kernel never reads) is journaled because the viewport draws it, and so is
 * `hidden` (Hide and Show) on all three.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { KERNEL_SELF_CHECKS, hostEnvVar } from '../hostEnvironment';
import type { EdgeCurve } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import type { ParametricTrimCurve } from './ParametricTrim';
import type { EntityLineage } from '../lineage';
import type { CreaseMark } from '../folding/CreaseMark';
import type { CurvedFoldRecord } from './CurvedFoldRecord';
import type { TagSet } from '../tags/TagSet';
import type { RecognizedSurface } from './RecognizedSurface';
import type { FaceSource } from './FaceSource';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';

/**
 * A half-edge, a face or a vertex.
 * @internal
 */
export type JournalEntity = HalfEdge | Face | Vertex;

/**
 * What a reader reads off the journal.
 * @internal
 */
export interface JournalRead {
    /** Read everything: the entities below are not the whole change. */
    readonly untracked: boolean;
    /** Each entity written, added or removed since the reader's last read, once. */
    readonly entities: readonly JournalEntity[];
}

/**
 * One reader of a journal: {@link read} hands it what changed since its
 * last read. {@link close} when it stops listening.
 * @internal
 */
export interface JournalReader {
    read(): JournalRead;
    close(): void;
}

/** The longest log kept before readers are told to read everything. */
const MAX_LOG = 1 << 20;

interface ReaderState {
    cursor: number;
    untracked: boolean;
}

/**
 * The journal of one mesh.
 * @internal
 */
export class KernelJournal {
    /** Recording: some reader listens. */
    armed = false;
    /** Bumped by every read, so an entity is logged again after a reader has seen it. */
    epoch = 1;
    /** Bumped by every write to a vertex position in the mesh (`HalfEdgeMesh.vertexBounds`). */
    positionWrites = 0;
    /** Entities logged since the oldest reader's cursor; `base` is the index of `log[0]`. */
    private log: JournalEntity[] = [];
    private base = 0;
    private readers: ReaderState[] = [];
    /** An entity the journal cannot see is in the mesh: every read is untracked. */
    private blind = false;

    /** Whether every entity in the mesh is one the journal sees (none was put in by hand). */
    get sighted(): boolean { return !this.blind; }

    /** Start listening. The first read is untracked (the reader has seen nothing yet). */
    listen(): JournalReader {
        const state: ReaderState = { cursor: this.base + this.log.length, untracked: true };
        this.readers.push(state);
        this.armed = true;
        return {
            read: () => this.read(state),
            close: () => this.close(state),
        };
    }

    /** Record `e` (its setter, or the map it entered or left, calls this). */
    record(e: JournalEntity & { _stamp: number }): void {
        if (e._stamp === this.epoch) return;
        e._stamp = this.epoch;
        if (this.log.length >= MAX_LOG) {
            this.untrackAll();
            return;
        }
        this.log.push(e);
    }

    /** Every reader reads everything next time (and, when `forever`, every time). */
    untrackAll(forever = false): void {
        if (forever) this.blind = true;
        for (const r of this.readers) r.untracked = true;
        this.base += this.log.length;
        this.log = [];
        for (const r of this.readers) r.cursor = this.base;
    }

    private read(state: ReaderState): JournalRead {
        const start = state.cursor - this.base;
        const entities = state.untracked || this.blind ? [] : this.log.slice(start);
        const untracked = state.untracked || this.blind;
        state.untracked = false;
        state.cursor = this.base + this.log.length;
        this.epoch++;
        this.compact();
        return { untracked, entities };
    }

    private close(state: ReaderState): void {
        const i = this.readers.indexOf(state);
        if (i < 0) return;
        this.readers.splice(i, 1);
        this.armed = this.readers.length > 0;
        this.compact();
    }

    /** Drop the log every reader has read. */
    private compact(): void {
        if (this.readers.length === 0) {
            this.base += this.log.length;
            this.log = [];
            return;
        }
        let min = Infinity;
        for (const r of this.readers) if (r.cursor < min) min = r.cursor;
        const drop = min - this.base;
        if (drop <= 0) return;
        this.log = drop >= this.log.length ? [] : this.log.slice(drop);
        this.base = min;
    }
}

// ─── Curve guard ────────────────────────────────────────────────────

/**
 * Whether a curve (or a parametric trim) is frozen when it is assigned to
 * a half-edge: in the kernel's own test run, so a write in place, which the
 * journal cannot see, throws where it is made.
 */
const FREEZE_CURVES: boolean = KERNEL_SELF_CHECKS && hostEnvVar('CPT_KERNEL_FREEZE_CURVES') !== '0';

/** Freeze `v` and what it holds, short of mesh entities and typed arrays: a curve or surface record. */
function freezeCurve(v: unknown): void {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
    if (v instanceof JournalRecord || ArrayBuffer.isView(v)) return;
    // A mesh entity a surface names (a rail half-edge), when the mesh
    // holds plain records rather than journaled ones.
    if ('twin' in v || 'outerLoop' in v || 'halfEdge' in v) return;
    Object.freeze(v);
    for (const k of Object.keys(v)) freezeCurve((v as Record<string, unknown>)[k]);
}

// ─── Entities ────────────────────────────────────────────────────────

/**
 * What every record carries: the journal of the mesh that holds it, and
 * the epoch it was last logged in. Its setters log it inline: one load
 * and one comparison while no reader listens.
 * @internal
 */
export abstract class JournalRecord {
    /** The journal of the mesh that holds it, or `null` while in none. */
    _j: KernelJournal | null = null;
    /** The journal epoch it was last logged in. */
    _stamp = 0;
    /** When it last entered a mesh's map ({@link insertionSerial}; `PresenceMark.ts`). */
    _inserted = 0;
}

let insertions = 0;

/**
 * The count of entities entered into any journaled map so far: an entity
 * whose `_inserted` is above a value read before an edit entered its
 * mesh during the edit (`PresenceMark.ts`).
 * @internal
 */
export function insertionSerial(): number {
    return insertions;
}

/**
 * Plan 122 H2/H4/H5: a half-edge's rarely set fields. The sheet attachment
 * (`attachedToEdgeId`, a sheet closed on a solid edge that is not joined
 * yet) and the fold steps are here too.
 */
type RareHalfEdgeFields = { hidden?: true; tags?: TagSet; tol?: number; crease?: CreaseMark; paramTrim?: ParametricTrimCurve; lineage?: EntityLineage; attachedToEdgeId?: string; foldSteps?: number[]; foldStrain?: number; curvedFold?: CurvedFoldRecord; curveForward?: boolean; glued?: number };

/**
 * A half-edge whose writes are journaled.
 * @internal
 */
export class JournaledHalfEdge extends JournalRecord implements HalfEdge {
    id: string;
    /**
     * Plan 122 H4/H5: the fields most entities never set, in one record
     * made on first write, instead of a slot each on every entity.
     */
    private _rare: RareHalfEdgeFields | undefined;
    private _vertex: Vertex;
    private _twin: HalfEdge | null;
    private _next: HalfEdge | null;
    private _prev: HalfEdge | null;
    private _rotationNext: HalfEdge | null;
    private _radialNext: HalfEdge | null;
    private _face: Face | null;
    private _isSoft: boolean | undefined;
    private _curve: EdgeCurve;

    constructor(init: HalfEdge) {
        super();
        this.id = init.id;
        this._vertex = init.vertex;
        this._twin = init.twin;
        this._next = init.next;
        this._prev = init.prev;
        this._rotationNext = init.rotationNext;
        this._radialNext = init.radialNext;
        this._face = init.face;
        this._isSoft = init.isSoft;
        this._curve = init.curve;
        if (FREEZE_CURVES) freezeCurve(init.curve);
        if (init.attachedToEdgeId !== undefined) this.rare().attachedToEdgeId = init.attachedToEdgeId;
        if (init.paramTrim !== undefined) { this.rare().paramTrim = init.paramTrim; if (FREEZE_CURVES) freezeCurve(init.paramTrim); }
        if (init.lineage !== undefined) this.rare().lineage = init.lineage;
        if (init.crease !== undefined) this.rare().crease = init.crease;
        if (init.tags !== undefined) this.rare().tags = init.tags;
        if (init.hidden !== undefined) this.rare().hidden = init.hidden;
        if (init.tol !== undefined) this.rare().tol = init.tol;
        if (init.foldSteps !== undefined) this.rare().foldSteps = init.foldSteps;
        if (init.foldStrain !== undefined) this.rare().foldStrain = init.foldStrain;
        if (init.curvedFold !== undefined) this.rare().curvedFold = init.curvedFold;
        if (init.curveForward !== undefined) this.rare().curveForward = init.curveForward;
        if (init.glued !== undefined) this.rare().glued = init.glued;
    }

    get vertex(): Vertex { return this._vertex; }
    set vertex(v: Vertex) { this._vertex = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get twin(): HalfEdge | null { return this._twin; }
    set twin(v: HalfEdge | null) { this._twin = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get next(): HalfEdge | null { return this._next; }
    set next(v: HalfEdge | null) { this._next = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get prev(): HalfEdge | null { return this._prev; }
    set prev(v: HalfEdge | null) { this._prev = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get rotationNext(): HalfEdge | null { return this._rotationNext; }
    set rotationNext(v: HalfEdge | null) { this._rotationNext = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get radialNext(): HalfEdge | null { return this._radialNext; }
    set radialNext(v: HalfEdge | null) { this._radialNext = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get face(): Face | null { return this._face; }
    set face(v: Face | null) { this._face = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get isSoft(): boolean | undefined { return this._isSoft; }
    set isSoft(v: boolean | undefined) { this._isSoft = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get curve(): EdgeCurve { return this._curve; }
    set curve(v: EdgeCurve) { if (FREEZE_CURVES) freezeCurve(v); this._curve = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get attachedToEdgeId(): string | undefined { return this._rare?.attachedToEdgeId; }
    set attachedToEdgeId(v: string | undefined) { if (v !== undefined || this._rare) this.rare().attachedToEdgeId = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get paramTrim(): ParametricTrimCurve | undefined { return this._rare?.paramTrim; }
    set paramTrim(v: ParametricTrimCurve | undefined) { if (FREEZE_CURVES && v !== undefined) freezeCurve(v); if (v !== undefined || this._rare) this.rare().paramTrim = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get crease(): CreaseMark | undefined { return this._rare?.crease; }
    set crease(v: CreaseMark | undefined) { if (v !== undefined || this._rare) this.rare().crease = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get foldSteps(): number[] | undefined { return this._rare?.foldSteps; }
    set foldSteps(v: number[] | undefined) { if (v !== undefined || this._rare) this.rare().foldSteps = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get foldStrain(): number | undefined { return this._rare?.foldStrain; }
    set foldStrain(v: number | undefined) { if (v !== undefined || this._rare) this.rare().foldStrain = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get curvedFold(): CurvedFoldRecord | undefined { return this._rare?.curvedFold; }
    set curvedFold(v: CurvedFoldRecord | undefined) { if (v !== undefined || this._rare) this.rare().curvedFold = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get curveForward(): boolean | undefined { return this._rare?.curveForward; }
    set curveForward(v: boolean | undefined) { if (v !== undefined || this._rare) this.rare().curveForward = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get tags(): TagSet | undefined { return this._rare?.tags; }
    set tags(v: TagSet | undefined) { if (v !== undefined || this._rare) this.rare().tags = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get hidden(): true | undefined { return this._rare?.hidden; }
    set hidden(v: true | undefined) { if (v !== undefined || this._rare) this.rare().hidden = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get lineage(): EntityLineage | undefined { return this._rare?.lineage; }
    set lineage(v: EntityLineage | undefined) { if (v !== undefined || this._rare) this.rare().lineage = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get tol(): number | undefined { return this._rare?.tol; }
    set tol(v: number | undefined) { if (v !== undefined || this._rare) this.rare().tol = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get glued(): number | undefined { return this._rare?.glued; }
    set glued(v: number | undefined) { if (v !== undefined || this._rare) this.rare().glued = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    private rare(): RareHalfEdgeFields { return this._rare ??= {}; }
}

/**
 * A journaled face's list of inner loops: its mutating methods (`push`,
 * `splice`, …) journal the face, wherever the array is reached from, so a
 * hole added or spliced out in place is seen as a write to the face. An
 * index written directly (`loops[k] = h`) or a `length` set is not seen;
 * the kernel writes neither, and the checkpoint check under vitest would
 * report one. Methods that make a new array (`slice`, `map`, …) make a
 * plain one.
 *
 * Always made by its constructor, never by changing an array's prototype
 * in place (`Object.setPrototypeOf` gives every face's list a
 * shape of its own). So a face holds its own list, never the caller's:
 * see {@link adoptLoops}.
 * @internal
 */
class JournaledLoops extends Array<HalfEdge> {
    static override get [Symbol.species](): ArrayConstructor { return Array; }
    // Private: the list compares, prints and saves as a plain array. A
    // private field is also the cheap way to hold it (a property defined
    // non-enumerable costs about seventeen times as much to make).
    readonly #owner: JournaledFace;

    constructor(owner: JournaledFace, items: readonly HalfEdge[]) {
        super();
        this.#owner = owner;
        for (let i = 0; i < items.length; i++) super.push(items[i]);
    }

    /** The face whose list `loops` is, if it is a face's. */
    static ownerOf(loops: readonly HalfEdge[]): JournaledFace | undefined {
        return #owner in loops ? (loops as JournaledLoops).#owner : undefined;
    }

    override push(...items: HalfEdge[]): number { this.#owner.touch(); return super.push(...items); }
    override pop(): HalfEdge | undefined { this.#owner.touch(); return super.pop(); }
    override shift(): HalfEdge | undefined { this.#owner.touch(); return super.shift(); }
    override unshift(...items: HalfEdge[]): number { this.#owner.touch(); return super.unshift(...items); }
    override splice(start: number, deleteCount?: number, ...items: HalfEdge[]): HalfEdge[] {
        this.#owner.touch();
        return deleteCount === undefined && items.length === 0 ? super.splice(start) : super.splice(start, deleteCount ?? 0, ...items);
    }
    override sort(compare?: (a: HalfEdge, b: HalfEdge) => number): this { this.#owner.touch(); return super.sort(compare); }
    override reverse(): HalfEdge[] { this.#owner.touch(); return super.reverse(); }
    override fill(value: HalfEdge, start?: number, end?: number): this { this.#owner.touch(); return super.fill(value, start, end); }
    override copyWithin(target: number, start: number, end?: number): this { this.#owner.touch(); return super.copyWithin(target, start, end); }
}

/**
 * `owner`'s own journaled copy of `loops` (or `loops` itself, when it is
 * already `owner`'s). The caller's array is not the face's after this:
 * under vitest it is frozen, so a caller that went on changing it,
 * expecting the face to see the change, throws where it does
 * (another face's list is left alone).
 */
function adoptLoops(loops: HalfEdge[], owner: JournaledFace): HalfEdge[] {
    const owned = JournaledLoops.ownerOf(loops);
    if (owned === owner) return loops;
    const own = new JournaledLoops(owner, loops);
    if (KERNEL_SELF_CHECKS && owned === undefined && Object.isExtensible(loops)) Object.freeze(loops);
    return own;
}

/**
 * A face whose writes are journaled. Assigning `innerLoops` is recorded,
 * and so is changing the array in place through its methods
 * ({@link JournaledLoops}).
 * @internal
 */
export class JournaledFace extends JournalRecord implements Face {
    id: string;
    /**
     * Plan 122 H4/H5: the fields most entities never set, in one record
     * made on first write, instead of a slot each on every entity.
     */
    private _rare: { semanticType?: Face['semanticType']; color?: string; hidden?: true; tags?: TagSet; lineage?: EntityLineage; lid?: true; recognized?: RecognizedSurface; source?: FaceSource } | undefined;
    isSimpleCache?: boolean | null;
    /** Its row in the pick's sphere table (ADR-120 P3, `FaceSphereTable`), or -1. */
    _slot = -1;
    private _outerLoop: HalfEdge | null;
    private _innerLoops: HalfEdge[];
    private _kind: Face['kind'];
    private _surface: FaceSurface;

    constructor(init: Face) {
        super();
        this.id = init.id;
        this._outerLoop = init.outerLoop;
        this._innerLoops = adoptLoops(init.innerLoops, this);
        if (init.semanticType !== undefined) this.rare().semanticType = init.semanticType;
        if (init.color !== undefined) this.rare().color = init.color;
        this._kind = init.kind;
        if (init.lid !== undefined) this.rare().lid = init.lid;
        this._surface = init.surface;
        if (FREEZE_CURVES) freezeCurve(init.surface);
        if (init.tags !== undefined) this.rare().tags = init.tags;
        if (init.isSimpleCache !== undefined) this.isSimpleCache = init.isSimpleCache;
        if (init.lineage !== undefined) this.rare().lineage = init.lineage;
        if (init.hidden !== undefined) this.rare().hidden = init.hidden;
        if (init.recognized !== undefined) this.rare().recognized = init.recognized;
        if (init.source !== undefined) this.rare().source = init.source;
    }

    get outerLoop(): HalfEdge | null { return this._outerLoop; }
    set outerLoop(v: HalfEdge | null) { this._outerLoop = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get innerLoops(): HalfEdge[] { return this._innerLoops; }
    set innerLoops(v: HalfEdge[]) { this._innerLoops = adoptLoops(v, this); this.touch(); }
    /** Journal a write to this face that no setter saw (its inner loops changed in place). */
    touch(): void { const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get semanticType(): Face['semanticType'] { return this._rare?.semanticType; }
    set semanticType(v: Face['semanticType']) { if (v !== undefined || this._rare) this.rare().semanticType = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get color(): string | undefined { return this._rare?.color; }
    set color(v: string | undefined) { if (v !== undefined || this._rare) this.rare().color = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get kind(): Face['kind'] { return this._kind; }
    set kind(v: Face['kind']) { this._kind = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get lid(): true | undefined { return this._rare?.lid; }
    set lid(v: true | undefined) { if (v !== undefined || this._rare) this.rare().lid = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get hidden(): true | undefined { return this._rare?.hidden; }
    set hidden(v: true | undefined) { if (v !== undefined || this._rare) this.rare().hidden = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get surface(): FaceSurface { return this._surface; }
    set surface(v: FaceSurface) { if (FREEZE_CURVES) freezeCurve(v); this._surface = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get tags(): TagSet | undefined { return this._rare?.tags; }
    set tags(v: TagSet | undefined) { if (v !== undefined || this._rare) this.rare().tags = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get lineage(): EntityLineage | undefined { return this._rare?.lineage; }
    set lineage(v: EntityLineage | undefined) { if (v !== undefined || this._rare) this.rare().lineage = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get recognized(): RecognizedSurface | undefined { return this._rare?.recognized; }
    set recognized(v: RecognizedSurface | undefined) { if (v !== undefined || this._rare) this.rare().recognized = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get source(): FaceSource | undefined { return this._rare?.source; }
    set source(v: FaceSource | undefined) { if (v !== undefined || this._rare) this.rare().source = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    private rare(): { semanticType?: Face['semanticType']; color?: string; hidden?: true; tags?: TagSet; lineage?: EntityLineage; lid?: true; recognized?: RecognizedSurface; source?: FaceSource } { return this._rare ??= {}; }
}

/**
 * A vertex whose writes are journaled. Assigning `position` is recorded;
 * writing into the `Vector3` in place is not (ADR-120 P2).
 * @internal
 */
export class JournaledVertex extends JournalRecord implements Vertex {
    id: string;
    /**
     * Plan 122 H4/H5: the fields most entities never set, in one record
     * made on first write, instead of a slot each on every entity.
     */
    private _rare: { isPoint?: true; hidden?: true; tags?: TagSet; tol?: number } | undefined;
    private readonly _position: JournaledPosition;
    private _halfEdge: HalfEdge | null;

    constructor(init: Vertex) {
        super();
        this.id = init.id;
        this._position = JournaledPosition.of(this, init.position);
        this._halfEdge = init.halfEdge;
        if (init.isPoint !== undefined) this.rare().isPoint = init.isPoint;
        if (init.tags !== undefined) this.rare().tags = init.tags;
        if (init.hidden !== undefined) this.rare().hidden = init.hidden;
        if (init.tol !== undefined) this.rare().tol = init.tol;
    }

    /** The vertex's own point: writing into it in place is journaled too (ADR-120 D2). */
    get position(): Vector3 { return this._position; }
    /** Copies `v` in: the vertex never shares its point with the caller. */
    set position(v: Vector3) { this._position.copy(v); }
    get halfEdge(): HalfEdge | null { return this._halfEdge; }
    set halfEdge(v: HalfEdge | null) { this._halfEdge = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get isPoint(): true | undefined { return this._rare?.isPoint; }
    set isPoint(v: true | undefined) { if (v !== undefined || this._rare) this.rare().isPoint = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get tags(): TagSet | undefined { return this._rare?.tags; }
    set tags(v: TagSet | undefined) { if (v !== undefined || this._rare) this.rare().tags = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get hidden(): true | undefined { return this._rare?.hidden; }
    set hidden(v: true | undefined) { if (v !== undefined || this._rare) this.rare().hidden = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    get tol(): number | undefined { return this._rare?.tol; }
    set tol(v: number | undefined) { if (v !== undefined || this._rare) this.rare().tol = v; const j = this._j; if (j !== null && j.armed && this._stamp !== j.epoch) j.record(this); }
    private rare(): { isPoint?: true; hidden?: true; tags?: TagSet; tol?: number } { return this._rare ??= {}; }
}

/**
 * A journaled vertex's point (ADR-120 D2): a `Vector3` whose `x`, `y` and
 * `z` journal the vertex they belong to, as three.js keeps its
 * `Quaternion` and `Euler`. Owned by one vertex and never handed one by a
 * caller, so a write into it is a write to the vertex.
 * @internal
 */
export class JournaledPosition extends Vector3 {
    // Declared, not initialized: `Vector3`'s constructor writes `x`, `y`
    // and `z` through the setters below before this class's fields would be.
    declare private _x: number;
    declare private _y: number;
    declare private _z: number;
    declare private _v: JournaledVertex | undefined;

    /** Use {@link JournaledPosition.of}: this constructor exists for the type only. */
    private constructor() {
        super();
    }

    /**
     * `vertex`'s point, at `p`. Made without running `Vector3`'s
     * constructor: were that constructor ever run on a receiver whose `x`,
     * `y` and `z` are accessors, its three stores (and every `new Vector3`
     * it is inlined into, kernel-wide) would see two shapes, a field and a
     * setter, and slow down (`new Vector3` took 2.4 times as
     * long on NIST CTC-05 with the journal on as with it off). The fields
     * are written in one order, so every point has one shape.
     */
    static of(vertex: JournaledVertex, p: Vector3): JournaledPosition {
        const o = Object.create(JournaledPosition.prototype) as JournaledPosition;
        o._x = p.x;
        o._y = p.y;
        o._z = p.z;
        o._v = vertex;
        return o;
    }

    /** A plain `Vector3`: a copy belongs to no vertex. */
    override clone(): this {
        return new Vector3(this._x, this._y, this._z) as this;
    }

    // three declares x, y and z as fields, so a class accessor for each
    // would not type-check in the package's declarations (TS2611 in a
    // consumer). Defined on the prototype instead: the same accessors,
    // and the declaration keeps `Vector3`'s fields.
    static {
        const journal = (o: JournaledVertex | undefined): void => {
            if (o !== undefined) { const j = o._j; if (j !== null) { j.positionWrites++; if (j.armed && o._stamp !== j.epoch) j.record(o); } }
        };
        const define = (key: 'x' | 'y' | 'z', get: (this: JournaledPosition) => number, set: (this: JournaledPosition, n: number) => void): void => {
            Object.defineProperty(this.prototype, key, { get, set, configurable: true });
        };
        define('x', function () { return this._x; }, function (n) { this._x = n; journal(this._v); });
        define('y', function () { return this._y; }, function (n) { this._y = n; journal(this._v); });
        define('z', function () { return this._z; }, function (n) { this._z = n; journal(this._v); });
    }
}

/**
 * ADR-120's switch: entities are journaled records, on by default since
 * the decision of 2026-10-24. A build (or a test run) with
 * `VITE_KERNEL_JOURNAL=0` turns it off: every factory then hands back the
 * plain object and the mesh keeps plain maps, as before the journal.
 * @internal
 */
export let KERNEL_JOURNAL_ON: boolean =
    (import.meta as { env?: { VITE_KERNEL_JOURNAL?: string } }).env?.VITE_KERNEL_JOURNAL !== '0';

/**
 * Turn the switch for what is minted from now on, for a test that runs the
 * journal in a suite run with it off. A mesh keeps the maps it was built
 * with; build the test's meshes after turning it. Returns the old value.
 * @internal
 */
export function setKernelJournal(on: boolean): boolean {
    const was = KERNEL_JOURNAL_ON;
    KERNEL_JOURNAL_ON = on;
    return was;
}

/**
 * Mint a half-edge from its fields: a journaled record when {@link KERNEL_JOURNAL_ON}.
 * @internal
 */
export function newHalfEdge(init: HalfEdge): HalfEdge {
    return KERNEL_JOURNAL_ON ? new JournaledHalfEdge(init) : init;
}

/**
 * Mint a face from its fields: a journaled record when {@link KERNEL_JOURNAL_ON}.
 * @internal
 */
export function newFace(init: Face): Face {
    return KERNEL_JOURNAL_ON ? new JournaledFace(init) : init;
}

/**
 * Mint a vertex from its fields: a journaled record when {@link KERNEL_JOURNAL_ON}.
 * @internal
 */
export function newVertex(init: Vertex): Vertex {
    return KERNEL_JOURNAL_ON ? new JournaledVertex(init) : init;
}

/**
 * A mesh's entity map: a {@link JournalMap} when {@link KERNEL_JOURNAL_ON}.
 * @internal
 */
export function entityMap<V extends JournalEntity>(journal: KernelJournal): Map<string, V> {
    return KERNEL_JOURNAL_ON ? new JournalMap<V>(journal) : new Map();
}

/**
 * Whether `e` is a journaled record.
 * @internal
 */
export function isJournaled(e: unknown): boolean {
    return e instanceof JournalRecord;
}

/**
 * A mesh's entity map: binds what enters it to the mesh's journal and
 * records each entry and removal.
 *
 * A record that enters while another mesh's journal still holds it (a
 * splice moving entities from a spent mesh) is rebound here; the mesh it
 * left reads untracked from then on, since its map may still hold it.
 * @internal
 */
export class JournalMap<V extends JournalEntity> extends Map<string, V> {
    readonly journal: KernelJournal;
    /** Bumped when an entry is added, removed or cleared: the map's order may have changed. */
    shape = 0;
    /** Bumped when the map is cleared (a reload): every entry entered anew. */
    clears = 0;
    /** Bumped by every removal of an entry (`HalfEdgeMesh.vertexBounds` walks again after one). */
    deletions = 0;
    /**
     * While a presence mark is open on the map (`PresenceMark.ts`): each
     * id removed (by a delete or a clear), with when its entity had
     * entered, so an id removed and entered again is still known to have
     * been there.
     */
    graves: Map<string, number> | null = null;
    /** Presence marks open on the map. */
    marks = 0;
    /**
     * While a presence mark is open: each entity entered (a new key), in
     * the order entered, so the entities entered since a mark are read
     * without a walk of the map (`PresenceMark.addedSince`).
     */
    entered: V[] | null = null;

    constructor(journal: KernelJournal) {
        super();
        this.journal = journal;
    }

    override set(key: string, value: V): this {
        // `Map`'s constructor calls `set` before the field is assigned.
        const j = this.journal as KernelJournal | undefined;
        if (j !== undefined) {
            if (value instanceof JournalRecord) {
                const prior = value._j;
                if (prior !== j) {
                    if (prior !== null) prior.untrackAll(true);
                    value._j = j;
                }
                if (j.armed && value._stamp !== j.epoch) j.record(value);
            } else {
                j.untrackAll(true);
            }
        }
        const n = this.size;
        super.set(key, value);
        if (this.size !== n) {
            this.shape++;
            if (value instanceof JournalRecord) value._inserted = ++insertions;
            this.entered?.push(value);
        }
        return this;
    }

    override delete(key: string): boolean {
        const value = super.get(key);
        if (value instanceof JournalRecord) {
            const j = this.journal;
            if (j.armed && value._stamp !== j.epoch) j.record(value);
            if (value._j === j) value._j = null;
            if (this.graves && !this.graves.has(key)) this.graves.set(key, value._inserted);
        }
        if (!super.delete(key)) return false;
        this.shape++;
        this.deletions++;
        return true;
    }

    override clear(): void {
        for (const [key, value] of super.entries()) {
            if (value instanceof JournalRecord && value._j === this.journal) value._j = null;
            // An open presence mark keeps every id the clear removes, as a
            // delete's, so it still answers after a reload (`fromJSON`).
            if (this.graves && !this.graves.has(key)) this.graves.set(key, value instanceof JournalRecord ? value._inserted : 0);
        }
        this.journal.untrackAll();
        super.clear();
        this.shape++;
        this.clears++;
    }
}
