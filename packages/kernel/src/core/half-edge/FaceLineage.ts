/**
 * Where a face came from, recorded where the kernel makes it.
 *
 * A direct modeler replays nothing, so naming a face across an edit needs
 * only what the edit itself knows: the face it cut a piece from, the
 * faces it merged, the faces it built a new one from. The kernel knows
 * each of these at the moment it acts, and nowhere later: read after the
 * fact, the correspondence between two models is the matching problem,
 * ill-posed in general and, posed as matching faces by their adjacency,
 * NP-hard (maximum common subgraph). So the places that cut, merge or
 * build a face say so here, while someone listens.
 *
 * A reader opens a log with {@link recordFaceLineage}, runs the work
 * inside it, and reads what was noted. Logs nest: a note goes to the
 * innermost log, which passes what it holds to the one around it when it
 * closes, unless the work it held was thrown away
 * ({@link holdFaceLineage}). With no log open a note costs one length
 * check, so the places that note pay nothing in the work nobody is
 * asking about.
 *
 * Notes are by id, as the tag marks in `CreationTags.ts` are: a face
 * object can be rebuilt (a command commits by restoring its after-state),
 * and ids are what survive. A log is never saved.
 * @internal
 */
import type { FaceSource } from './FaceSource';

/**
 * What one log holds.
 * @internal
 */
export interface FaceLineageLog {
    /** A piece cut from a face: the piece's id, then the id of the face it was cut from. */
    readonly splitFrom: Map<string, string>;
    /** A face merged into another: its id, then the id of the face it went into. */
    readonly mergedInto: Map<string, string>;
    /** A face built from others (not a piece of any one): its id, then theirs. */
    readonly madeFrom: Map<string, readonly string[]>;
    /** The same three records for half-edges: a piece of a split edge's half, a half joined into the one it extended. */
    readonly halfEdges: LineageRecords;
    /** The same three records for vertices: a vertex parted from another, one welded into another. */
    readonly vertices: LineageRecords;
}

/**
 * Pieces, merges and builds of one kind of entity, by id.
 * @internal
 */
export interface LineageRecords {
    /** A piece: its id, then the id of what it was cut from. */
    readonly splitFrom: Map<string, string>;
    /** An entity joined into another: its id, then the id of the one it went into. */
    readonly mergedInto: Map<string, string>;
    /** An entity built from others: its id, then theirs. */
    readonly madeFrom: Map<string, readonly string[]>;
}

const open: FaceLineageLog[] = [];

/**
 * A log with nothing in it.
 * @internal
 */
function emptyFaceLineageLog(): FaceLineageLog {
    return { splitFrom: new Map(), mergedInto: new Map(), madeFrom: new Map(), halfEdges: records(), vertices: records() };
}

function records(): LineageRecords {
    return { splitFrom: new Map(), mergedInto: new Map(), madeFrom: new Map() };
}

/**
 * Note that `piece` was cut from `from`. A piece cut from itself, or
 * noted again, keeps its first note: the first cut is where it began.
 * @internal
 */
export function noteFaceSplit(piece: { readonly id: string }, from: { readonly id: string }): void {
    if (open.length === 0 || piece.id === from.id) return;
    const log = open[open.length - 1];
    if (!log.splitFrom.has(piece.id)) log.splitFrom.set(piece.id, from.id);
}

/**
 * A piece cut from a face: give it the face's color and source and note
 * the cut. A piece of a colored face keeps its color, as it keeps the
 * face's tags (ADR-128 D2; ruled 2026-12-17); a piece of a fitted face is
 * still fitted (`FaceSource.ts`). Called whether or not anyone listens.
 * @internal
 */
export function pieceCutFrom(piece: { readonly id: string; color?: string; source?: FaceSource }, from: { readonly id: string; readonly color?: string; readonly source?: FaceSource }): void {
    if (from.color !== undefined && piece.color === undefined) piece.color = from.color;
    if (from.source !== undefined && piece.source === undefined) piece.source = from.source;
    noteFaceSplit(piece, from);
}

/**
 * Note that `absorbed` was merged into `into`.
 * @internal
 */
export function noteFaceMerged(absorbed: { readonly id: string }, into: { readonly id: string }): void {
    if (open.length === 0 || absorbed.id === into.id) return;
    open[open.length - 1].mergedInto.set(absorbed.id, into.id);
}

/**
 * Note that `face` was built from the faces `from` (ids), and is a piece
 * of none of them.
 * @internal
 */
export function noteFaceMade(face: { readonly id: string }, from: Iterable<string>): void {
    if (open.length === 0) return;
    const ids = [...new Set(from)].filter((id) => id !== face.id);
    const log = open[open.length - 1];
    if (!log.madeFrom.has(face.id)) log.madeFrom.set(face.id, ids);
}

/**
 * The innermost log open now, or `null`.
 * @internal
 */
export function currentFaceLineage(): FaceLineageLog | null {
    return open.length > 0 ? open[open.length - 1] : null;
}

/**
 * Whether any reader listens: a place whose note costs work to make asks first.
 * @internal
 */
export function faceLineageListening(): boolean {
    return open.length > 0;
}

const alwaysKeep = (): boolean => true;

/**
 * Run `work` with a log open, and return what it noted. The log closes
 * whether `work` returns or throws, and passes its notes to the log
 * around it, if any.
 * @internal
 */
export function recordFaceLineage<T>(work: () => T): { value: T; log: FaceLineageLog } {
    return holdFaceLineage(work, alwaysKeep);
}

/**
 * Run `work` with a log open, and pass what it noted to the log around
 * it only when `keep` says its answer is used: an attempt that is thrown
 * away (an engine that refused, before another one runs) leaves no note.
 * @internal
 */
export function holdFaceLineage<T>(work: () => T, keep: (value: T) => boolean): { value: T; log: FaceLineageLog } {
    const log = emptyFaceLineageLog();
    open.push(log);
    let value: T;
    let kept = false;
    try {
        value = work();
        kept = keep(value);
    } finally {
        closeLog(log, kept);
    }
    return { value, log };
}

/**
 * Take `log` off the stack, with any log still open above it (one whose
 * work threw before it could close: its notes are dropped), and pass its
 * notes to the log around it when `keep`.
 */
function closeLog(log: FaceLineageLog, keep: boolean): void {
    const at = open.lastIndexOf(log);
    if (at < 0) return;
    open.splice(at);
    if (keep && at > 0) passOn(log, open[at - 1]);
}

/**
 * A log opened around one edit step by the command manager, which cannot
 * wrap the step in a call: {@link openStepLineage} before the command
 * runs, {@link closeStepLineage} after. It nests as {@link recordFaceLineage}
 * does: the notes go on to any log around it when it closes.
 * @internal
 */
export interface StepLineage {
    readonly log: FaceLineageLog;
}

/**
 * Open a log for one edit step (`commands/MeshStep.ts`).
 * @internal
 */
export function openStepLineage(): StepLineage {
    const log = emptyFaceLineageLog();
    open.push(log);
    return { log };
}

/**
 * Close a step's log and return what it noted, or `null` when it was
 * closed already (a step finished twice) or dropped by a log below it.
 * @internal
 */
export function closeStepLineage(step: StepLineage): FaceLineageLog | null {
    if (open.lastIndexOf(step.log) < 0) return null;
    closeLog(step.log, true);
    return step.log;
}

function passOn(from: FaceLineageLog, to: FaceLineageLog): void {
    passRecords(from, to);
    passRecords(from.halfEdges, to.halfEdges);
    passRecords(from.vertices, to.vertices);
}

function passRecords(from: LineageRecords, to: LineageRecords): void {
    for (const [k, v] of from.splitFrom) if (!to.splitFrom.has(k)) to.splitFrom.set(k, v);
    for (const [k, v] of from.mergedInto) to.mergedInto.set(k, v);
    for (const [k, v] of from.madeFrom) if (!to.madeFrom.has(k)) to.madeFrom.set(k, v);
}

/**
 * Note that the half-edge `piece` was cut from the half-edge `from` (an
 * edge split at a new vertex: each half's far part is a piece of it).
 * @internal
 */
export function noteHalfEdgeSplit(piece: { readonly id: string }, from: { readonly id: string }): void {
    if (open.length === 0 || piece.id === from.id) return;
    const log = open[open.length - 1].halfEdges;
    if (!log.splitFrom.has(piece.id)) log.splitFrom.set(piece.id, from.id);
}

/**
 * Note that the half-edge `absorbed` was joined into `into` (a vertex
 * between two edges in line removed: the survivor runs over both).
 * @internal
 */
export function noteHalfEdgeMerged(absorbed: { readonly id: string }, into: { readonly id: string }): void {
    if (open.length === 0 || absorbed.id === into.id) return;
    open[open.length - 1].halfEdges.mergedInto.set(absorbed.id, into.id);
}

/**
 * The face `id` was first cut from, following pieces of pieces back to
 * one that was not cut from anything in `log`: `id` itself when it was
 * never cut.
 * @internal
 */
export function splitRoot(log: FaceLineageLog, id: string): string {
    let at = id;
    // A chain, never a cycle: each piece is noted once, after the face it came from existed.
    for (let i = 0; i <= log.splitFrom.size; i++) {
        const up = log.splitFrom.get(at);
        if (up === undefined) return at;
        at = up;
    }
    return at;
}

/**
 * Note that the vertex `piece` was parted from the vertex `from` (a
 * corner two sheets shared, parted so each has its own).
 * @internal
 */
export function noteVertexSplit(piece: { readonly id: string }, from: { readonly id: string }): void {
    if (open.length === 0 || piece.id === from.id) return;
    const log = open[open.length - 1].vertices;
    if (!log.splitFrom.has(piece.id)) log.splitFrom.set(piece.id, from.id);
}

/**
 * Note that the vertex `absorbed` was welded into `into` (two corners
 * joined: the survivor stands for both).
 * @internal
 */
export function noteVertexMerged(absorbed: { readonly id: string }, into: { readonly id: string }): void {
    if (open.length === 0 || absorbed.id === into.id) return;
    open[open.length - 1].vertices.mergedInto.set(absorbed.id, into.id);
}
