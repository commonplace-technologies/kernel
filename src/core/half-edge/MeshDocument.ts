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
import { EditLaneNotLoaded } from './EditLane';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { meshToJSON } from './HalfEdgeMeshIO';

/**
 * What a mesh document's `format` says.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const MESH_DOCUMENT_FORMAT = 'commonplace-kernel-mesh' as const;

/**
 * The mesh payload's shape version: an ISO date, equal to the host's
 * document `formatVersion` (the app's own test keeps them equal).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const MESH_FORMAT_VERSION = '2026-05-06' as const;

/**
 * One mesh saved as JSON: `JSON.stringify` it to write a file.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshDocument {
    /** Always {@link MESH_DOCUMENT_FORMAT}: names the kind of file. */
    readonly format: typeof MESH_DOCUMENT_FORMAT;
    /** The version of the format the document was saved in, such as {@link MESH_FORMAT_VERSION}. */
    readonly formatVersion: string;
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
 * Why a document did not load.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshLoadRefusal =
    /** Not a mesh document, nor a bare `toJSON()` payload. */
    | 'not-a-mesh'
    /** Saved by a newer kernel, in a shape this one does not know. */
    | 'newer-format'
    /** The records do not make a mesh (a dangling reference, a broken loop). */
    | 'unreadable';

/**
 * What {@link loadMesh} returns: the mesh, or why not.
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
            readonly code: MeshLoadRefusal;
            /** The reason, in a sentence. */
            readonly message: string;
        };
    };

/**
 * Save a mesh as a {@link MeshDocument}: plain JSON, every entity under the
 * id it has now. Reads the mesh; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function saveMesh(mesh: HalfEdgeMesh): MeshDocument {
    return { format: MESH_DOCUMENT_FORMAT, formatVersion: MESH_FORMAT_VERSION, mesh: meshToJSON(mesh) };
}

function isPayload(x: unknown): x is MeshDocument['mesh'] {
    if (!x || typeof x !== 'object') return false;
    const r = x as Record<string, unknown>;
    return Array.isArray(r.vertices) && Array.isArray(r.halfEdges) && Array.isArray(r.faces);
}

/**
 * The first way the records of `payload` fail to join up, or `null`: two
 * records of one kind with one id, or a reference (an id where an id is
 * written) to a record the document does not hold. An absent or `null`
 * reference is "none", as written.
 */
function recordProblem(payload: MeshDocument['mesh']): string | null {
    const tables = { vertex: payload.vertices, 'half-edge': payload.halfEdges, face: payload.faces } as const;
    const ids: Record<keyof typeof tables, Set<unknown>> = { vertex: new Set(), 'half-edge': new Set(), face: new Set() };
    for (const kind of Object.keys(tables) as Array<keyof typeof tables>) {
        for (const r of tables[kind] as unknown[]) {
            if (!r || typeof r !== 'object') return `A ${kind} record is not an object.`;
            const id = (r as { id?: unknown }).id;
            if (ids[kind].has(id)) return `Two ${kind} records have the id ${JSON.stringify(id)}.`;
            ids[kind].add(id);
        }
    }
    const check = (owner: string, key: string, ref: unknown, kind: keyof typeof tables): string | null =>
        typeof ref === 'string' && !ids[kind].has(ref) ? `${owner}'s ${key} is ${kind} ${JSON.stringify(ref)}, which the document does not hold.` : null;
    for (const v of payload.vertices as Array<Record<string, unknown>>) {
        const p = check(`Vertex ${String(v.id)}`, 'halfEdge', v.halfEdge, 'half-edge');
        if (p) return p;
    }
    for (const h of payload.halfEdges as Array<Record<string, unknown>>) {
        const owner = `Half-edge ${String(h.id)}`;
        const p = check(owner, 'vertex', h.vertex, 'vertex') ?? check(owner, 'face', h.face, 'face')
            ?? check(owner, 'twin', h.twin, 'half-edge') ?? check(owner, 'next', h.next, 'half-edge')
            ?? check(owner, 'prev', h.prev, 'half-edge') ?? check(owner, 'rotationNext', h.rotationNext, 'half-edge')
            ?? check(owner, 'radialNext', h.radialNext, 'half-edge');
        if (p) return p;
    }
    for (const f of payload.faces as Array<Record<string, unknown>>) {
        const owner = `Face ${String(f.id)}`;
        const p = check(owner, 'outerLoop', f.outerLoop ?? f.halfEdge, 'half-edge');
        if (p) return p;
        if (Array.isArray(f.innerLoops)) {
            for (const inner of f.innerLoops) {
                const q = check(owner, 'inner loop', inner, 'half-edge');
                if (q) return q;
            }
        }
    }
    return null;
}

/**
 * Load a mesh from a {@link MeshDocument}, or from a bare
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
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadMesh(doc: unknown): MeshLoadResult {
    const refuse = (code: MeshLoadRefusal, message: string): MeshLoadResult => ({ ok: false, error: { code, message } });
    let payload: unknown = doc;
    if (doc && typeof doc === 'object' && 'format' in doc) {
        const d = doc as Partial<MeshDocument>;
        if (d.format !== MESH_DOCUMENT_FORMAT) return refuse('not-a-mesh', `The document's format is ${JSON.stringify(d.format)}, not ${MESH_DOCUMENT_FORMAT}.`);
        if (typeof d.formatVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.formatVersion)) {
            return refuse('not-a-mesh', 'The document has no formatVersion (a date, YYYY-MM-DD).');
        }
        // ISO dates compare as strings.
        if (d.formatVersion > MESH_FORMAT_VERSION) {
            return refuse('newer-format', `The document was saved in format ${d.formatVersion}; this kernel reads up to ${MESH_FORMAT_VERSION}.`);
        }
        payload = d.mesh;
    }
    if (!isPayload(payload)) return refuse('not-a-mesh', 'A mesh needs vertices, halfEdges and faces arrays.');
    // The records are checked as written, before they are read into a
    // mesh: reading keeps the last of two records with one id and turns a
    // reference to a record that is not there into "none", and nothing
    // after that can tell such a file from a sound one.
    const broken = recordProblem(payload);
    if (broken) return refuse('unreadable', broken);
    const mesh = new HalfEdgeMesh();
    try {
        mesh.fromJSON(payload);
    } catch (e) {
        // Not the document's fault: the host read it before the edit lane
        // loaded (docs/kernel/LOADING.md). Said as itself, not as a bad file.
        if (e instanceof EditLaneNotLoaded) throw e;
        return refuse('unreadable', `The records do not make a mesh: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Every id a string: a number or object id loads, then defeats every
    // lookup keyed by it (the spatial index loops on one).
    for (const records of [mesh.vertices, mesh.halfEdges, mesh.faces] as const) {
        for (const [id, e] of records as Map<unknown, { id: unknown }>) {
            if (typeof id !== 'string' || id.length === 0 || e.id !== id) {
                return refuse('unreadable', `An entity's id is ${JSON.stringify(id)}, not a non-empty string.`);
            }
        }
    }
    for (const h of mesh.halfEdges.values()) {
        if (!h.vertex) return refuse('unreadable', `Half-edge ${h.id} names a vertex the document does not hold.`);
    }
    // Loops are cycles: no two half-edges name the same next, and each
    // face's loops come back to where they start. A file whose loops run
    // into a cycle they did not start on (a ρ shape) would have every walk
    // round a face run forever.
    const named = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.next) continue;
        if (named.has(h.next)) return refuse('unreadable', `Two half-edges are followed by half-edge ${h.next.id}.`);
        named.add(h.next);
    }
    for (const f of mesh.faces.values()) {
        if (typeof f.color !== 'undefined' && typeof f.color !== 'string') {
            return refuse('unreadable', `Face ${f.id}'s color is not a string.`);
        }
        for (const start of [f.outerLoop, ...f.innerLoops]) {
            if (!start) continue;
            let h: HalfEdge | null = start, n = 0;
            do {
                h = h.next;
                if (++n > mesh.halfEdges.size) break;
            } while (h && h !== start);
            if (h !== start) return refuse('unreadable', `A loop of face ${f.id} does not close.`);
        }
    }
    // A coordinate that is not a finite number (JSON's null, or a NaN or
    // infinity a writer let through) would poison every measure, the
    // spatial index and the validator alike: refuse the document.
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (!(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) {
            return refuse('unreadable', `Vertex ${v.id} is at (${p.x}, ${p.y}, ${p.z}), not a finite point.`);
        }
    }
    return { ok: true, mesh };
}
