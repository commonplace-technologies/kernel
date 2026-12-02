import type { JournalReader } from './KernelJournal';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * A per-face memo of something read off the whole mesh, kept while the
 * mesh's change journal reads nothing written since: any write anywhere
 * (a face put, moved or removed) clears every face's entry, since any of
 * them may change what was read. Returns the memo to read and fill.
 * @internal
 */
export function journalFaceMemo<T>(): (mesh: HalfEdgeMesh) => WeakMap<Face, T> {
    const byMesh = new WeakMap<HalfEdgeMesh, { reader: JournalReader; byFace: WeakMap<Face, T> }>();
    return (mesh) => {
        let memo = byMesh.get(mesh);
        if (!memo) byMesh.set(mesh, (memo = { reader: mesh.journal.listen(), byFace: new WeakMap() }));
        const read = memo.reader.read();
        if (read.untracked || read.entities.length > 0) memo.byFace = new WeakMap();
        return memo.byFace;
    };
}
