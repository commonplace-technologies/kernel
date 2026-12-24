/**
 * The faces with a loop (outer or inner) holding a half-edge whose face is
 * not the face: what validator rule 3 rejects, and what a plain line
 * (`ArrangementFaceSync.drawPlainLine`) reads before and after each segment
 * to refuse one that made such a face.
 *
 * Read off the whole mesh, that walked every face's loops twice per
 * segment (on a 50,000-face model, about a tenth of a straight draw). Here
 * each face's loops are walked once and kept, with the faces each
 * half-edge is walked from, and only the faces the change journal (ADR-120)
 * says may have changed are walked again:
 *
 * - a face written (its outer loop, or its list of inner loops, which is
 *   journaled in place);
 * - every face whose walk passed a written half-edge (its `next` or its
 *   `face` changed). A walk that passes no written half-edge, from a root
 *   that did not change, reads what it read before.
 *
 * **Never wrong, only slower.** When the journal cannot say what changed
 * (a reader's first read, an entity it cannot see, a map cleared, an
 * overgrown log), every face is walked again; when the mesh's maps are not
 * journaled at all, the whole mesh is read as before.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { JournalMap, JournaledFace, JournaledHalfEdge, type JournalReader } from './KernelJournal';

interface MembersState {
    readonly reader: JournalReader;
    /**
     * Faces whose walk reached each half-edge (almost always one): every
     * face whose last walk reached it is here, and perhaps a face whose
     * walk no longer does (dropped when the half-edge is next written).
     */
    readonly walkedFrom: Map<HalfEdge, Face | Face[]>;
    /** The faces whose walk found a foreign member. */
    readonly foreign: Set<Face>;
    /**
     * At least the most steps a walk kept here took to reach all it
     * reaches (`Infinity` when one was cut short by the scan's bound).
     * The scan bounds each walk by the mesh's half-edge count: while that
     * count is above this, the scan reads what the walks kept read.
     */
    longest: number;
    /** Faces walked since the state was made (for the count gate in the tests). */
    walkCount: number;
}

const states = new WeakMap<HalfEdgeMesh, MembersState>();

/**
 * The ids of the faces with a loop holding a half-edge of another face,
 * in no particular order (callers ask `has`; {@link facesWithForeignLoopMemberScan}
 * lists them in the mesh's order).
 * @internal
 */
export function facesWithForeignLoopMember(mesh: HalfEdgeMesh): Set<string> {
    if (!(mesh.faces instanceof JournalMap) || !(mesh.halfEdges instanceof JournalMap) || !mesh.journal.sighted) {
        return facesWithForeignLoopMemberScan(mesh);
    }
    let s = states.get(mesh);
    if (!s) {
        s = { reader: mesh.journal.listen(), walkedFrom: new Map(), foreign: new Set(), longest: 0, walkCount: 0 };
        states.set(mesh, s);
    }
    const read = s.reader.read();
    const cap = mesh.halfEdges.size;
    if (read.untracked || s.longest >= cap) {
        s.walkedFrom.clear();
        s.foreign.clear();
        s.longest = 0;
        for (const face of mesh.faces.values()) record(s, face, cap);
    } else if (read.entities.length > 0) {
        const touched = new Set<Face>();
        for (const e of read.entities) {
            if (e instanceof JournaledFace) touched.add(e);
            else if (e instanceof JournaledHalfEdge) {
                const from = s.walkedFrom.get(e);
                if (from === undefined) continue;
                // Each face here is walked again, and notes the half-edge
                // again if its walk still reaches it.
                s.walkedFrom.delete(e);
                if (Array.isArray(from)) for (const f of from) touched.add(f);
                else touched.add(from);
            }
        }
        for (const face of touched) {
            s.foreign.delete(face);
            if (mesh.faces.get(face.id) === face) record(s, face, cap);
        }
    }
    const out = new Set<string>();
    for (const f of s.foreign) out.add(f.id);
    return out;
}

/**
 * {@link facesWithForeignLoopMember} read off every face's loops, in the
 * mesh's order.
 * @internal
 */
export function facesWithForeignLoopMemberScan(mesh: HalfEdgeMesh): Set<string> {
    const out = new Set<string>();
    const cap = mesh.halfEdges.size;
    for (const face of mesh.faces.values()) if (facesWithForeignLoopMemberOf(face, cap)) out.add(face.id);
    return out;
}

/** Whether a walk of one of `face`'s loops, each cut after `cap` steps, meets another face's half-edge. */
function facesWithForeignLoopMemberOf(face: Face, cap: number): boolean {
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        if (!root) continue;
        let h: HalfEdge | null = root;
        let steps = 0;
        do {
            if (h.face !== face) return true;
            h = h.next;
        } while (h && h !== root && ++steps < cap);
    }
    return false;
}

/**
 * Walk `face`'s loops as the scan does, keep every half-edge reached, and
 * note whether one is another face's. A walk that does not come back to
 * its root (a corrupt loop) is stopped where it meets a half-edge again,
 * having reached all it can; one the scan's bound (`cap`) cuts short is
 * read as the scan reads it, and the next read walks every face again.
 */
function record(s: MembersState, face: Face, cap: number): void {
    s.walkCount++;
    const members: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    let foreign = false;
    let capped = false;
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        if (!root) continue;
        let h: HalfEdge | null = root;
        let steps = 0;
        let met = false;
        do {
            if (seen.has(h) && h !== root) {
                // Met again: a loop that does not close on its root, or a
                // second root on a loop already walked, reaches nothing new.
                met = true;
                break;
            }
            if (!seen.has(h)) {
                seen.add(h);
                members.push(h);
            }
            if (h.face !== face) foreign = true;
            h = h.next;
        } while (h && h !== root && ++steps < cap);
        if (!met && h && h !== root) capped = true;
        if (steps + 1 > s.longest) s.longest = steps + 1;
    }
    if (capped) {
        // The scan's own reading, root by root, each cut where it cuts.
        foreign = facesWithForeignLoopMemberOf(face, cap);
        s.longest = Infinity;
    }
    for (const h of members) {
        const from = s.walkedFrom.get(h);
        if (from === undefined) s.walkedFrom.set(h, face);
        else if (Array.isArray(from)) { if (!from.includes(face)) from.push(face); }
        else if (from !== face) s.walkedFrom.set(h, [from, face]);
    }
    if (foreign) s.foreign.add(face);
}

/**
 * How many faces {@link facesWithForeignLoopMember} has walked on `mesh`
 * (its count gate: a draw walks the faces it touched, not the model).
 * @internal
 */
export function foreignLoopWalkCount(mesh: HalfEdgeMesh): number {
    return states.get(mesh)?.walkCount ?? 0;
}
