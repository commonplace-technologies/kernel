/**
 * Save and load for a kernel user: one mesh as a versioned JSON document
 * (docs/kernel/SAVE_AND_LOAD.md).
 *
 * The payload is `HalfEdgeMesh.toJSON()`, unchanged: the same records the
 * host's documents carry under each definition's `geometry`. The
 * wrapper adds what a file on
 * its own needs: what it is (`format`) and which shape it has
 * (`formatVersion`, the host's document format version, which moves
 * only when the shape needs a forward migration; new optional keys are
 * added without a bump). Ids are kept: an entity saved and loaded keeps
 * its id.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { EditLaneNotLoaded } from './EditLane';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import type { Model } from '../Model';
import { meshOf } from './ModelTable';
import type { VerbBecame } from '../verbs/VerbBecame';
import { meshToJSON } from './HalfEdgeMeshIO';
import { MAX_COORDINATE, loadedGeometryProblem, writtenGeometryProblem } from './StoredGeometryCheck';
import { toleranceContext } from '../ToleranceContext';
import { getLinearRel, getPlanarityRel, putRels } from './useExactTopology';
import { withModelTolerances } from '../ModelTolerances';

/**
 * What a saved model's `format` says.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export const MODEL_DOCUMENT_FORMAT = 'commonplace-kernel-mesh' as const;

/**
 * The saved model's shape version: an ISO date, equal to the host's
 * document `formatVersion` (the app's own test keeps them equal).
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export const MODEL_FORMAT_VERSION = '2026-05-06' as const;

/**
 * One model saved as JSON (what `saveModel` writes): `JSON.stringify` it to
 * write a file.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export interface ModelDocument {
    /** Always {@link MODEL_DOCUMENT_FORMAT}: names the kind of file. */
    readonly format: typeof MODEL_DOCUMENT_FORMAT;
    /** The version of the format the document was saved in, such as {@link MODEL_FORMAT_VERSION}. */
    readonly formatVersion: string;
    /**
     * The tolerances the model was made under, which `loadMesh` puts
     * back. Absent in a document saved before 2026-12-16, which loads
     * under whatever tolerances are in force, as it always did.
     * @experimental
     */
    readonly tolerances?: MeshTolerances;
    /**
     * This save's stamp, drawn anew at every `saveModel`. Absent in a
     * document saved before 2026-12-22, or by `saveMesh`.
     */
    readonly version?: string;
    /**
     * What became of the model's faces, edges and bodies since the version
     * it was copied from ({@link MeshSince}). Absent when the model was
     * never saved before, or when an edit since that version kept no
     * record of it.
     * @experimental
     */
    readonly since?: MeshSince;
    /**
     * How a merge made the model ({@link MeshMerged}): kept in every save
     * whose `since` reads from the merge's `mine`. Absent when no merge
     * made it.
     * @experimental
     */
    readonly merged?: MeshMerged;
    /** `HalfEdgeMesh.toJSON()`: vertices, half-edges and faces by id. */
    readonly mesh: {
        /** The saved vertices. */
        readonly vertices: readonly unknown[];
        /** The saved half-edges. */
        readonly halfEdges: readonly unknown[];
        /** The saved faces. */
        readonly faces: readonly unknown[];
        [key: string]: unknown;
    };
}

/**
 * What became of a saved model's ids since an earlier version: the
 * version it was copied from, and the lines of every edit since, chained,
 * in the five kinds an edit's `became` reports.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshSince {
    /** The version ({@link ModelDocument.version}) the model was copied from. */
    readonly version: string;
    /** What became of that version's faces, edges, corners and bodies, as one edit's `became` says it. */
    readonly became: VerbBecame;
    /**
     * The edits since that version, oldest first: each verb's name and the
     * operands it was given, so that a merge can run them again on another
     * copy. Absent when an edit since was not a verb's, or its operands
     * could not be written down.
     */
    readonly edits?: readonly MeshEdit[];
}

/**
 * How a merge made a model, kept in its saves ({@link ModelDocument.merged}):
 * the three versions it read, who merged and when, every conflict a pick
 * settled with the version not taken, and the edits run again.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshMerged {
    /** The version both copies were edited from. */
    readonly base: string;
    /** The owner's copy's version. */
    readonly mine: string;
    /** The colleague's copy's version. */
    readonly yours: string;
    /** The writer who merged: the name the kernel was loaded with, or the session's own tag. */
    readonly by: string;
    /** When, as an ISO 8601 time. */
    readonly at: string;
    /** Every conflict a pick settled, with the side it took; the other side's value is the version not taken. */
    readonly picked: readonly MergePicked[];
    /** The colleague's edits, run again on the owner's copy, oldest first. */
    readonly ran: readonly MeshEdit[];
}

/**
 * The kinds of {@link MergeConflict}: both sides changed one field of one
 * thing (`changed-both`); one side changed what the other removed
 * (`changed-removed`); both sides cut one face (`edited-both`); a corner
 * lies off its face's carrier (`off-carrier`); the merged model fails the
 * kernel's checks (`invalid`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MergeConflictKind = 'changed-both' | 'changed-removed' | 'edited-both' | 'off-carrier' | 'invalid';

/**
 * A place two copies disagree, with the version both started from and
 * each side's.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MergeConflict {
    /** What kind of disagreement it is. */
    readonly kind: MergeConflictKind;
    /** The face, edge or vertex it is on, when it is on one. */
    readonly id?: string;
    /** For `changed-both`, the field both changed, such as `position`. */
    readonly field?: string;
    /** The value in the version both started from. */
    readonly base?: unknown;
    /** The owner's value (`null` when removed). */
    readonly mine?: unknown;
    /** The colleague's value (`null` when removed). */
    readonly yours?: unknown;
}

/**
 * A conflict a pick settled, and the side it took.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MergePicked extends MergeConflict {
    /** The side taken. */
    readonly side: 'mine' | 'yours';
}

/**
 * One edit, as a save records it ({@link MeshSince.edits}): the verb's
 * name (`draw.line`, `offset`, …), the operands it was given and the first
 * id it drew.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshEdit {
    /** The verb's name, as `canRun` and `refusalCodes` name it: `draw.line`, `offset`, `subtract`. */
    readonly verb: string;
    /** The operands the verb was given, as JSON: ids name the entities of the model as it stood then. */
    readonly params: unknown;
    /**
     * The first id the edit drew. An edit draws its ids in a row, so this
     * says which ids it made, whatever was drawn between it and the edit
     * before (by an edit since undone, or on another model). Absent when
     * the edit drew none, and in a document saved before 2026-12-23.
     */
    readonly firstId?: string;
}

/**
 * The tolerances a {@link ModelDocument} records: the weld the host set and
 * the two ratios a host may tune (`ToleranceSettings`). A model welded at
 * 0.4 mm on a 300 m site reopens welded at 0.4 mm, not at whatever the
 * opening session would derive.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshTolerances {
    /**
     * The weld the host set (`toleranceContext.linear`, by hand or scaled
     * from the model's size), in model units. Absent when the host left it
     * unset, so each operation welds at its own operand's size; a load then
     * leaves the weld as it finds it.
     */
    readonly weld?: number;
    /** Weld ratio (`ToleranceSettings.linearRatio`). */
    readonly linearRatio: number;
    /** Face-planarity ratio (`ToleranceSettings.planarityRatio`). */
    readonly planarityRatio: number;
}

/**
 * How `loadMesh` reads a document.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export interface LoadOptions {
    /**
     * The tolerances to load under. Left out, the document's own
     * ({@link ModelDocument.tolerances}) are put in force. A value given
     * here wins over the document's, one setting at a time. `'keep'`
     * leaves every tolerance as it is, whatever the document says (a copy
     * or an undo inside one session).
     * @experimental
     */
    readonly tolerances?: Partial<MeshTolerances> | 'keep';
}

/**
 * Why a document did not load.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export type LoadRefusal =
    /** Not a mesh document, nor a bare `toJSON()` payload. */
    | 'not-a-mesh'
    /** Saved by a newer kernel, in a shape this one does not know. */
    | 'newer-format'
    /** The records do not make a mesh (a dangling reference, a broken loop). */
    | 'unreadable';

/**
 * What `loadMesh` returns: the mesh, or why not.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshLoadResult =
    | {
        /** The document loaded. */
        readonly ok: true;
        /** The loaded mesh. */
        readonly mesh: HalfEdgeMesh;
    }
    | {
        /** The document did not load. */
        readonly ok: false;
        /** Why not. */
        readonly error: {
            /** The reason, as a code to branch on. */
            readonly code: LoadRefusal;
            /** What kind of refusal it is: always `'operands'`, the document given. */
            readonly kind: 'operands';
            /** The reason, in a sentence. */
            readonly message: string;
        };
    };

/**
 * Save a mesh as a {@link ModelDocument}: plain JSON, every entity under the
 * id it has now. Reads the mesh; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function saveMesh(model: Model | HalfEdgeMesh): ModelDocument {
    return { format: MODEL_DOCUMENT_FORMAT, formatVersion: MODEL_FORMAT_VERSION, tolerances: withModelTolerances(meshOf(model), tolerancesInForce), mesh: ownCarriers(meshToJSON(meshOf(model))) };
}

/**
 * `json` with its carrier records copied: the carrier table builds its saved
 * form once and shares it (`carrierTableToJSON`), and a host writing into
 * its document must not write into the model.
 */
function ownCarriers<T extends Record<string, unknown>>(json: T): T {
    for (const key of ['carriers', 'carrierOfFace', 'carrierOfHalfEdge']) {
        const records = json[key];
        if (Array.isArray(records)) (json as Record<string, unknown>)[key] = records.map((r: Record<string, unknown>) => JSON.parse(JSON.stringify(r)) as unknown);
    }
    return json;
}

/** The tolerances a save records: the host's weld, when set, and the two ratios. */
function tolerancesInForce(): MeshTolerances {
    const weld = toleranceContext.hostLinear;
    return { ...(weld !== null ? { weld } : {}), linearRatio: getLinearRel(), planarityRatio: getPlanarityRel() };
}

/** A finite positive number, or `undefined`: a hand-edited file's other values are not tolerances. */
function positive(x: unknown): number | undefined {
    return typeof x === 'number' && x > 0 && x < Infinity ? x : undefined;
}

/**
 * Put in force what a loaded document's tolerances say, each setting the
 * host gave in `override` taking its place. A document with no
 * `tolerances` (saved before they were recorded, or a bare payload)
 * changes nothing unless the host gave a value. A value that is not a
 * finite positive number is ignored, as `configureTolerances` ignores one.
 */
function applyTolerances(saved: unknown, override: LoadOptions['tolerances']): void {
    if (override === 'keep') return;
    const s = saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
    const o: Record<string, unknown> = override ?? {};
    const pick = (key: keyof MeshTolerances) => positive(o[key]) ?? positive(s[key]);
    const weld = pick('weld'), linearRatio = pick('linearRatio'), planarityRatio = pick('planarityRatio');
    // Put in force without counting a host write: a load sets this
    // model's tolerances, not every model's (`ModelTolerances.ts`), so
    // another model's own stay its own.
    putRels(linearRatio ?? getLinearRel(), planarityRatio ?? getPlanarityRel());
    if (weld !== undefined) toleranceContext.putWeldSettings({ weld, set: true, operandRatio: null });
}

function isPayload(x: unknown): x is ModelDocument['mesh'] {
    if (!x || typeof x !== 'object') return false;
    const r = x as Record<string, unknown>;
    return Array.isArray(r.vertices) && Array.isArray(r.halfEdges) && Array.isArray(r.faces);
}

/** `value` written as JSON for a message, or as text when JSON cannot write it. */
function safeJSON(value: unknown): string {
    try {
        return JSON.stringify(value) ?? typeof value;
    } catch {
        return typeof value;
    }
}

/**
 * The first way the records of `payload` fail to join up, or `null`: two
 * records of one kind with one id, or a reference (an id where an id is
 * written) to a record the document does not hold. An absent or `null`
 * reference is "none", as written.
 */
function recordProblem(payload: ModelDocument['mesh']): string | null {
    const tables = { vertex: payload.vertices, 'half-edge': payload.halfEdges, face: payload.faces } as const;
    const ids: Record<keyof typeof tables, Set<unknown>> = { vertex: new Set(), 'half-edge': new Set(), face: new Set() };
    for (const kind of Object.keys(tables) as Array<keyof typeof tables>) {
        for (const r of tables[kind] as unknown[]) {
            if (!r || typeof r !== 'object') return sentences(say('unreadable#record-not-object', { kind }));
            const id = (r as { id?: unknown }).id;
            // Before anything writes an id as text: an object id whose
            // `toString` is not a function would throw there.
            if (typeof id !== 'string' || id.length === 0) return sentences(say('unreadable#bad-id', { id: safeJSON(id) }));
            if (ids[kind].has(id)) return sentences(say('unreadable#duplicate-id', { kind, id: JSON.stringify(id) }));
            ids[kind].add(id);
        }
    }
    // A reference is an id, or absent or `null` for none: anything else (a
    // number, an object) names no record, and reading it as none would let
    // a half-edge lose its twin unseen.
    const check = (owner: readonly [keyof typeof tables, string], key: string, ref: unknown, kind: keyof typeof tables): string | null =>
        ref !== undefined && ref !== null && !(typeof ref === 'string' && ids[kind].has(ref))
            ? sentences(say('unreadable#missing-record', { kind: owner[0], owner: owner[1], field: key, ref: typeof ref === 'number' ? String(ref) : safeJSON(ref) }))
            : null;
    for (const v of payload.vertices as Array<Record<string, unknown>>) {
        const p = check(['vertex', String(v.id)], 'halfEdge', v.halfEdge, 'half-edge');
        if (p) return p;
    }
    for (const h of payload.halfEdges as Array<Record<string, unknown>>) {
        const owner = ['half-edge', String(h.id)] as const;
        const p = check(owner, 'vertex', h.vertex, 'vertex') ?? check(owner, 'face', h.face, 'face')
            ?? check(owner, 'twin', h.twin, 'half-edge') ?? check(owner, 'next', h.next, 'half-edge')
            ?? check(owner, 'prev', h.prev, 'half-edge') ?? check(owner, 'rotationNext', h.rotationNext, 'half-edge')
            ?? check(owner, 'radialNext', h.radialNext, 'half-edge');
        if (p) return p;
    }
    for (const f of payload.faces as Array<Record<string, unknown>>) {
        const owner = ['face', String(f.id)] as const;
        const p = check(owner, 'outerLoop', f.outerLoop ?? f.halfEdge, 'half-edge');
        if (p) return p;
        if (Array.isArray(f.innerLoops)) {
            for (const inner of f.innerLoops) {
                const q = check(owner, 'innerLoops', inner, 'half-edge');
                if (q) return q;
            }
        }
    }
    return null;
}

/**
 * Load a mesh from a {@link ModelDocument}, or from a bare
 * `HalfEdgeMesh.toJSON()` payload (the host's `geometry`). Every entity
 * keeps its saved id. Older shapes are migrated on the way in; a
 * document from a newer
 * kernel is refused rather than half read. Never throws on a document;
 * throws {@link EditLaneNotLoaded} when called from the `./core` entry
 * before `loadEditLane()` (or `loadKernel()`) has landed. The load checks
 * the records join up (no two of one kind share an id, and every id a
 * record names is in the document), not that the model is valid: call
 * `validate` for that.
 *
 * A document that records its tolerances ({@link MeshTolerances}) puts
 * them in force once it has loaded, so the next edit welds as the model
 * was made; `options.tolerances` overrides them one setting at a time, or
 * keeps the current ones (`'keep'`). A document without them, and a
 * refused one, changes no tolerance.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadMesh(doc: unknown, options: LoadOptions = {}): MeshLoadResult {
    const refuse = (code: LoadRefusal, message: string): MeshLoadResult => ({ ok: false, error: { code, kind: 'operands', message } });
    let payload: unknown = doc;
    let saved: unknown;
    if (doc && typeof doc === 'object' && 'format' in doc) {
        const d = doc as Partial<ModelDocument>;
        if (d.format !== MODEL_DOCUMENT_FORMAT) return refuse('not-a-mesh', sentences(say('not-a-mesh#format', { format: JSON.stringify(d.format) ?? 'undefined', expected: MODEL_DOCUMENT_FORMAT })));
        if (typeof d.formatVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.formatVersion)) {
            return refuse('not-a-mesh', sentences(say('not-a-mesh#no-version')));
        }
        // ISO dates compare as strings.
        if (d.formatVersion > MODEL_FORMAT_VERSION) {
            return refuse('newer-format', sentences(say('newer-format', { version: d.formatVersion, latest: MODEL_FORMAT_VERSION })));
        }
        payload = d.mesh;
        saved = d.tolerances;
    }
    if (!isPayload(payload)) return refuse('not-a-mesh', sentences(say('not-a-mesh#no-arrays')));
    // The records are checked as written, before they are read into a
    // mesh: reading keeps the last of two records with one id and turns a
    // reference to a record that is not there into "none", and nothing
    // after that can tell such a file from a sound one.
    const broken = recordProblem(payload);
    if (broken) return refuse('unreadable', broken);
    // The same for a stored number that is not finite, and a sweep of many turns.
    const written = writtenGeometryProblem(payload as unknown as Record<string, unknown>);
    if (written) return refuse('unreadable', written);
    // And a vertex past any model's reach: reading the records around one
    // (binding curves to their faces) can take without end.
    for (const v of payload.vertices as Array<Record<string, unknown>>) {
        const at = v.position as Record<string, unknown> | unknown[] | undefined;
        // Numbers only: turning a list into a number writes it as text
        // first, and a list nested deep enough overflows the stack there.
        const [x, y, z] = (Array.isArray(at) ? at.slice(0, 3) : [at?.x, at?.y, at?.z]).map((c) => (typeof c === 'number' ? c : NaN));
        if (![x, y, z].every(Number.isFinite)) {
            const shown = (c: unknown) => (typeof c === 'number' ? String(c) : c === undefined ? 'undefined' : Array.isArray(c) ? 'a list' : safeJSON(c));
            const [sx, sy, sz] = (Array.isArray(at) ? [at[0], at[1], at[2]] : [at?.x, at?.y, at?.z]).map(shown);
            return refuse('unreadable', sentences(say('unreadable#not-finite', { vertex: String(v.id), x: sx, y: sy, z: sz })));
        }
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > MAX_COORDINATE) {
            return refuse('unreadable', sentences(say('unreadable#too-far', { vertex: String(v.id), x, y, z, limit: MAX_COORDINATE })));
        }
    }
    const mesh = new HalfEdgeMesh();
    try {
        mesh.fromJSON(payload);
    } catch (e) {
        // Not the document's fault: the host read it before the edit lane
        // loaded (docs/kernel/LOADING.md). Said as itself, not as a bad file.
        if (e instanceof EditLaneNotLoaded) throw e;
        return refuse('unreadable', sentences(say('unreadable#records', { why: e instanceof Error ? e.message : String(e) })));
    }
    // Every id a string: a number or object id loads, then defeats every
    // lookup keyed by it (the spatial index loops on one).
    for (const records of [mesh.vertices, mesh.halfEdges, mesh.faces] as const) {
        for (const [id, e] of records as Map<unknown, { id: unknown }>) {
            if (typeof id !== 'string' || id.length === 0 || e.id !== id) {
                return refuse('unreadable', sentences(say('unreadable#bad-id', { id: JSON.stringify(id) ?? String(id) })));
            }
        }
    }
    for (const h of mesh.halfEdges.values()) {
        if (!h.vertex) return refuse('unreadable', sentences(say('unreadable#no-vertex', { edge: h.id })));
    }
    // Loops are cycles: no two half-edges name the same next, and each
    // face's loops come back to where they start. A file whose loops run
    // into a cycle they did not start on (a ρ shape) would have every walk
    // round a face run forever.
    const named = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.next) continue;
        if (named.has(h.next)) return refuse('unreadable', sentences(say('unreadable#shared-next', { edge: h.next.id })));
        named.add(h.next);
    }
    for (const f of mesh.faces.values()) {
        if (typeof f.color !== 'undefined' && typeof f.color !== 'string') {
            return refuse('unreadable', sentences(say('unreadable#color', { face: f.id })));
        }
        for (const start of [f.outerLoop, ...f.innerLoops]) {
            if (!start) continue;
            let h: HalfEdge | null = start, n = 0;
            do {
                h = h.next;
                if (++n > mesh.halfEdges.size) break;
            } while (h && h !== start);
            if (h !== start) return refuse('unreadable', sentences(say('unreadable#open-loop', { face: f.id })));
        }
    }
    // A coordinate that is not a finite number (JSON's null, or a NaN or
    // infinity a writer let through) would poison every measure, the
    // spatial index and the validator alike: refuse the document.
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (!(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) {
            return refuse('unreadable', sentences(say('unreadable#not-finite', { vertex: v.id, x: String(p.x), y: String(p.y), z: String(p.z) })));
        }

    }
    // The numbers of stored curves and surfaces are copied as written, and
    // drawing or measuring them takes work that grows with the number, not
    // the file: refuse one that is left out.
    const missing = loadedGeometryProblem(mesh);
    if (missing) return refuse('unreadable', missing);
    applyTolerances(saved, options.tolerances);
    return { ok: true, mesh };
}

/**
 * The earlier name of {@link MODEL_DOCUMENT_FORMAT}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const MESH_DOCUMENT_FORMAT = MODEL_DOCUMENT_FORMAT;

/**
 * The earlier name of {@link MODEL_FORMAT_VERSION}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const MESH_FORMAT_VERSION = MODEL_FORMAT_VERSION;

/**
 * The earlier name of {@link ModelDocument}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshDocument = ModelDocument;

/**
 * The earlier name of {@link LoadOptions}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshLoadOptions = LoadOptions;

/**
 * The earlier name of {@link LoadRefusal}, kept until 0.5.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshLoadRefusal = LoadRefusal;
