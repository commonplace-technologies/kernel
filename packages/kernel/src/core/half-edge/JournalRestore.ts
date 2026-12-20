/**
 * Put a mesh back to a gesture's snapshot by writing back only what the
 * gesture changed, read off the change journal (ADR-120).
 *
 * A Move, Rotate, Scale or Offset preview restores its start snapshot on
 * every pointer move and edits again from there. `restoreFromSnapshot`
 * (`RestoreInPlace.ts`) did that in place only when the preview had
 * moved vertices and nothing else, and even then serialized the whole
 * mesh to find out (`toJSON`, about 120 ms at 48k faces); a preview that
 * added or removed anything, as a push or a hinge does, fell back to
 * `fromJSON` (about 1 s at 48k faces) on every frame.
 *
 * Here a journal reader opens when the mesh is known to stand at the
 * snapshot. A restore builds the mesh's current checkpoint from the
 * snapshot and the entities the journal saw written (`checkpointFrom`,
 * which also checks the writes the journal does not see), takes the
 * records that differ by identity, and writes the snapshot's records
 * back through the undo replay (`replayIntoMesh`). Nothing is rebuilt
 * that the gesture did not touch, and the spatial index is updated for
 * what moved. The cost is what changed plus a pass over the record
 * arrays.
 *
 * It declines (returns `false`, having written nothing) whenever it
 * cannot be sure: no reader at this snapshot yet, the journal untracked,
 * a top-level record it does not know.
 * The caller then restores as before. Under vitest every restore is
 * compared with `toJSON` and a difference throws.
 * @internal
 */
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { adoptLoaded, checkpointFrom } from './JournalCheckpoint';
import { changesBack } from './JournalChangesBack';
import { JournalMap, insertionSerial, type JournalReader } from './KernelJournal';
import { replayIntoMesh } from './MeshDeltaReplay';
import { jsonEqual, registerJournalRestore } from './RestoreInPlace';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';

type Json = Record<string, unknown>;

const CHECK: boolean = KERNEL_SELF_CHECKS;

/** A snapshot the mesh stood at, a reader opened there, and the insertion serial at its last read. */
interface RestorePoint { snapshot: Json; reader: JournalReader; serial: number }

/**
 * Per mesh: the snapshots it was last known to stand at, newest first,
 * each with a reader opened there. Two, so that a commit that takes its
 * end state, goes back to its start and is then executed forward (a
 * `StateChangeCommand`), and its undo and redo, each write back only
 * what changed between the two.
 */
const points = new WeakMap<HalfEdgeMesh, RestorePoint[]>();
const MAX_POINTS = 2;

function journaled(mesh: HalfEdgeMesh): boolean {
    return mesh.halfEdges instanceof JournalMap;
}

/**
 * Record that `mesh` stands exactly at `snapshot` (its `toJSON()` just
 * taken, or a restore just made), so the next restore to it can read the
 * journal.
 */
function mark(mesh: HalfEdgeMesh, snapshot: Json): void {
    if (!journaled(mesh)) return;
    // The next restore builds the mesh's records from `snapshot` by index.
    adoptLoaded(mesh, snapshot);
    let list = points.get(mesh);
    if (!list) points.set(mesh, list = []);
    const at = list.findIndex((p) => p.snapshot === snapshot);
    if (at >= 0) {
        const [point] = list.splice(at, 1);
        point.reader.read();
        point.serial = insertionSerial();
        list.unshift(point);
        return;
    }
    // A reader keeps tracking from where it last read, whatever happens
    // in between, so the other point stays good.
    const reader = mesh.journal.listen();
    // A reader's first read is untracked (it has seen nothing yet).
    reader.read();
    list.unshift({ snapshot, reader, serial: insertionSerial() });
    while (list.length > MAX_POINTS) list.pop()!.reader.close();
}

/**
 * Restore `mesh` to `snapshot` from the journal; `false` (nothing
 * written) when it cannot. May throw part-way through the write, after
 * which the caller loads `snapshot` whole.
 */
function restore(mesh: HalfEdgeMesh, snapshot: Json): boolean {
    const list = points.get(mesh);
    const point = list?.find((p) => p.snapshot === snapshot);
    if (!list || !point) return false;
    list.splice(list.indexOf(point), 1);
    list.unshift(point);
    const read = point.reader.read();
    const since = point.serial;
    point.serial = insertionSerial();
    if (read.untracked) return false;
    const now = checkpointFrom(mesh, snapshot, read.entities, since) as Json | null;
    // No checkpoint from the journal (a part that shares its edges' surfaces, `curveGrids`): the caller loads it whole.
    if (now === null) return false;
    const changes = changesBack(now, snapshot);
    if (changes === null) return false;
    if (Object.keys(changes).length > 0 && !replayIntoMesh(mesh, snapshot, changes)) return false;
    // The replay's own writes: the mesh stands at the snapshot again.
    point.reader.read();
    point.serial = insertionSerial();
    if (CHECK && !jsonEqual(Object.getPrototypeOf(mesh).toJSON.call(mesh), snapshot)) {
        throw new Error('JournalRestore: the mesh restored from the journal differs from the snapshot');
    }
    return true;
}

/**
 * `mesh` stood at the point `from` and now stands at `to`: the point
 * moves, so the other point (the other end of a step) is kept.
 */
function rebase(mesh: HalfEdgeMesh, from: Json, to: Json): void {
    const point = points.get(mesh)?.find((p) => p.snapshot === from);
    if (!point) { mark(mesh, to); return; }
    point.snapshot = to;
    mark(mesh, to);
}

registerJournalRestore({ mark, restore, rebase });
