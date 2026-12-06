/**
 * The checks the drawing tools' fuzzer finds are replayed with
 * (`*.soakFinds.test.ts`): a commit as the tool makes it, then the commit
 * imprint, then the validator with planar flatness and radial rings,
 * every face loop's `prev` links the inverse of its `next` links, every
 * radial ring walked back to its start, and undo and redo byte for byte.
 * @internal
 */
import { expect } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { facesAroundEdge } from '../half-edge/RadialRingCore';
import { loadCommitImprint, type CommitImprintImpl } from '../half-edge/CommitImprintCore';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';

const OPTS = { checkPlanarFlatness: true, checkRadialRing: true } as const;
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

let impl: CommitImprintImpl | null = null;

/**
 * Load the commit imprint (call from `beforeAll`).
 * @internal
 */
export async function loadSoakFindChecks(): Promise<void> {
    impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL;
}

/**
 * Half-edges whose `prev` is not the half-edge whose `next` they are.
 * @internal
 */
export function brokenLinks(mesh: HalfEdgeMesh): string[] {
    const out: string[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.prev && (mesh.halfEdges.get(h.prev.id) !== h.prev || h.prev.next !== h)) out.push(`${h.id}.prev`);
        if (h.next && h.next.prev !== h) out.push(`${h.id}.next`);
    }
    return out;
}

/**
 * Half-edges whose radial ring does not walk back to its start.
 * @internal
 */
export function openRings(mesh: HalfEdgeMesh): string[] {
    const out: string[] = [];
    for (const h of mesh.halfEdges.values()) {
        try {
            facesAroundEdge(h);
        } catch {
            out.push(h.id);
        }
    }
    return out;
}

/**
 * Commit `make(mesh)`'s commands in order, each followed by the commit
 * imprint of what it added, and check the result. `refused`: the last
 * command is refused instead, typed (an error named `*Rejection`, such as
 * `NonManifoldRejection`), the model as it was before it.
 * @internal
 */
export function commitAndCheck(mesh: HalfEdgeMesh, steps: readonly (() => SnapshotCommand)[], refused = false): void {
    if (!impl) throw new Error('commitAndCheck: call loadSoakFindChecks first');
    const history = new MeshHistory();
    const before = bytes(mesh);
    let executed = 0;
    for (let i = 0; i < steps.length; i++) {
        const last = i === steps.length - 1;
        const start = mesh.toJSON();
        const prior = bytes(mesh);
        const ok = history.execute(steps[i]());
        if (last && refused) {
            expect(ok).toBe(false);
            const refusal = history.lastRefusal();
            expect(refusal?.kind === 'threw' ? refusal.error.name : String(refusal?.kind)).toMatch(/Rejection$/);
            expect(bytes(mesh)).toBe(prior);
            return;
        }
        expect(ok).toBe(true);
        // The imprint's subject as a drawing tool's commit reads it: what
        // the draw added, not the vertices it moved.
        const { halfEdgeIds, faceIds } = impl.subjectSince(mesh, start);
        expect(history.execute(new SnapshotCommand(mesh, () => { impl!.imprintCommitted(mesh, { halfEdgeIds, faceIds }); }, 'Imprint'))).toBe(true);
        executed += 2;
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        expect(brokenLinks(mesh)).toEqual([]);
        expect(openRings(mesh)).toEqual([]);
    }
    const after = bytes(mesh);
    for (let i = 0; i < executed; i++) history.undo();
    expect(bytes(mesh)).toBe(before);
    for (let i = 0; i < executed; i++) history.redo();
    expect(bytes(mesh)).toBe(after);
}
