/**
 * Try an edit on the mesh itself and put the mesh back exactly when it
 * does not take (plan 080 A2).
 *
 * A draw route that may decline (a sheet turned over first, a draw split
 * where it crosses an edge in space, a loop closed in two planes) was
 * tried on `mesh.clone()` and, when it took, run again on the mesh. Here
 * it runs once, on the mesh: a run that takes is kept, and one that
 * declines or throws is rolled back from the change journal (ADR-120).
 * The rollback writes back only what the run changed, through the undo
 * replay (`replayIntoMesh`), and an entity the run removed comes back as
 * the same object, so a caller holding a vertex across the attempt (the
 * draw's ends, the Line tool's chain) still holds a live one.
 *
 * A mesh the journal cannot follow (journal off, or an entity put in by
 * hand) takes the copy as before. Under vitest every rollback is compared
 * with the mesh's JSON before the run, and a difference throws.
 * @internal
 */
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { checkpointFrom } from './JournalCheckpoint';
import { changesBack } from './JournalChangesBack';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, insertionSerial, type JournalEntity, type JournalReader } from './KernelJournal';
import { replayIntoMesh, type ReplayRevive } from './MeshDeltaReplay';
import { jsonEqual } from './RestoreInPlace';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';

type Json = Record<string, unknown>;

/**
 * An attempt: run on `mesh` with `ends` (the caller's vertices, or their
 * counterparts on a copy). `null` means it did not take.
 * @internal
 */
export type Attempt<T> = (mesh: HalfEdgeMesh, ends: readonly Vertex[]) => T | null;

/** How many attempts ran on a copy, for the plan's measurement (A0's clone count). */
let copies = 0;

/**
 * The attempts that ran on a copy of the mesh since the count was last
 * reset (plan 080: 0 while the journal follows the mesh).
 * @internal
 */
export function speculationCopies(reset = false): number {
    const n = copies;
    if (reset) copies = 0;
    return n;
}

/**
 * Run `attempt` on `mesh` and keep what it did when it returns non-null;
 * otherwise (`null`, or a throw) leave the mesh exactly as it was and
 * return `null`.
 * @internal
 */
export function tryOnMesh<T>(mesh: HalfEdgeMesh, ends: readonly Vertex[], attempt: Attempt<T>): T | null {
    return speculate(mesh, ends, attempt, true);
}

/**
 * Run `attempt` on `mesh` for what it returns, then leave the mesh
 * exactly as it was (a plan read off an edit, whether a route would
 * take). A throw reads as `null`. What the result holds of the mesh is
 * good for its ids only.
 * @internal
 */
export function probeOnMesh<T>(mesh: HalfEdgeMesh, ends: readonly Vertex[], attempt: Attempt<T>): T | null {
    return speculate(mesh, ends, attempt, false);
}

function speculate<T>(mesh: HalfEdgeMesh, ends: readonly Vertex[], attempt: Attempt<T>, keep: boolean): T | null {
    if (!followed(mesh)) return onCopy(mesh, ends, attempt, keep);
    const snapshot = mesh.toJSON() as Json;
    const reader = mesh.journal.listen();
    // A reader's first read is untracked (it has seen nothing yet).
    reader.read();
    const since = insertionSerial();
    try {
        let out: T | null;
        try {
            out = attempt(mesh, ends);
        } catch {
            out = null;
        }
        if (keep && out !== null) return out;
        rollback(mesh, snapshot, reader, since);
        return keep ? null : out;
    } finally {
        reader.close();
    }
}

/** Whether the journal sees every write to `mesh`. */
function followed(mesh: HalfEdgeMesh): boolean {
    return mesh.vertices instanceof JournalMap && mesh.halfEdges instanceof JournalMap
        && mesh.faces instanceof JournalMap && mesh.journal.sighted;
}

/** As before the journal: the attempt on a copy, and again on `mesh` when it took and is to be kept. */
function onCopy<T>(mesh: HalfEdgeMesh, ends: readonly Vertex[], attempt: Attempt<T>, keep: boolean): T | null {
    copies++;
    const copy = mesh.clone();
    const mapped: Vertex[] = [];
    for (const v of ends) {
        const c = copy.vertices.get(v.id);
        if (!c) return null;
        mapped.push(c);
    }
    let out: T | null;
    try {
        out = attempt(copy, mapped);
    } catch {
        return null;
    }
    if (!keep || out === null) return out;
    return attempt(mesh, ends);
}

/** Put `mesh` back at `snapshot`, its JSON when `reader` last read. */
function rollback(mesh: HalfEdgeMesh, snapshot: Json, reader: JournalReader, since: number): void {
    const read = reader.read();
    if (!read.untracked) {
        const now = checkpointFrom(mesh, snapshot, read.entities, since) as Json | null;
        // A part whose JSON shares its edges' surfaces (`curveGrids`) has
        // no checkpoint from the journal: it is loaded whole.
        if (now === null) {
            mesh.fromJSON(snapshot);
            return;
        }
        const changes = changesBack(now, snapshot);
        if (changes !== null) {
            try {
                if (Object.keys(changes).length === 0 || replayIntoMesh(mesh, snapshot, changes, removedBy(mesh, read.entities))) {
                    if (KERNEL_SELF_CHECKS && !jsonEqual(mesh.toJSON(), snapshot)) {
                        throw new Error('LiveSpeculation: the mesh rolled back differs from the mesh before the attempt');
                    }
                    return;
                }
            } catch (e) {
                if (KERNEL_SELF_CHECKS) throw e;
            }
        }
    }
    // The journal could not say: load the mesh whole (new entity objects).
    if (KERNEL_SELF_CHECKS) throw new Error('LiveSpeculation: the rollback could not be written back from the journal');
    mesh.fromJSON(snapshot);
}

/** The entities the run removed from `mesh`, by id, for the replay to put back as themselves. */
function removedBy(mesh: HalfEdgeMesh, written: readonly JournalEntity[]): ReplayRevive {
    const vertices = new Map<string, Vertex>();
    const halfEdges = new Map<string, HalfEdge>();
    const faces = new Map<string, Face>();
    for (const e of written) {
        if (e instanceof JournaledVertex) {
            if (mesh.vertices.get(e.id) !== e) vertices.set(e.id, e);
        } else if (e instanceof JournaledHalfEdge) {
            if (mesh.halfEdges.get(e.id) !== e) halfEdges.set(e.id, e);
        } else if (e instanceof JournaledFace) {
            if (mesh.faces.get(e.id) !== e) faces.set(e.id, e);
        }
    }
    return { vertices, halfEdges, faces };
}
