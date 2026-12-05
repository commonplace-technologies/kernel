/**
 * Rectangles the drawing tools' fuzzer drew into models that the commit
 * then left broken. Each case is the model as it stood before the
 * rectangle's commit and the rectangle's four corners, drawn here the way
 * the Rectangle tool commits them (`rectangleCommand`, then the commit
 * imprint). The result must pass the validator with planar flatness and
 * radial rings checked, keep every face loop's `prev` links the inverse of
 * its `next` links, walk every radial ring back to its start, and undo and
 * redo byte for byte.
 *
 * - `tilted-loop-at-wire-end`: a loop whose first corner is the end of a
 *   wire lying in a face, its other corners off the face's plane, was
 *   punched into that face as a hole (a loop through one vertex twice).
 * - `corner-on-two-shells`: a corner where two shells hold a vertex each
 *   was reached on one shell's vertex and left from the other's, so the
 *   rectangle bridged the shells and their coincident faces became one
 *   shell's (validator rule 36).
 * - `sheet-join-prev-links`: a sheet joined onto an edge left a face
 *   loop's `prev` pointing at a deleted half-edge; a rollback from the
 *   change journal then could not restore it.
 * - `erase-offset-radial-ring`: the imprint joined a face lying on another
 *   onto an edge whose half already had a second use; that use stayed out
 *   of the new ring with its old successor, and the next walk round the
 *   edge never returned.
 * - `chord-under-curved-wall`: a straight side between two points of a
 *   curved wall's boundary split the wall along a chord that runs under
 *   it, leaving a piece whose boundary is off its surface (rule 21). The
 *   side is a line now, not a split, and the rectangle it would close
 *   across the wall's opening is refused, typed, the model untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { facesAroundEdge } from '../half-edge/RadialRingCore';
import { loadCommitImprint, type CommitImprintImpl } from '../half-edge/CommitImprintCore';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { rectangleCommand, type RectangleCorners } from './RectangleDraw';
import { RECTANGLE_SOAK_FINDS } from './RectangleDraw.soakFinds.testutil';

const CASES = RECTANGLE_SOAK_FINDS;
/** Cases whose rectangle is refused, typed, rather than drawn. */
const REFUSED = new Set(['chord-under-curved-wall']);
const OPTS = { checkPlanarFlatness: true, checkRadialRing: true } as const;
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

let impl: CommitImprintImpl;
beforeAll(async () => { impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL; }, 60_000);

/** Half-edges whose `prev` is not the half-edge whose `next` they are. */
function brokenLinks(mesh: HalfEdgeMesh): string[] {
    const out: string[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.prev && (mesh.halfEdges.get(h.prev.id) !== h.prev || h.prev.next !== h)) out.push(`${h.id}.prev`);
        if (h.next && h.next.prev !== h) out.push(`${h.id}.next`);
    }
    return out;
}

/** Half-edges whose radial ring does not walk back to its start. */
function openRings(mesh: HalfEdgeMesh): string[] {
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

function draw(name: string): HalfEdgeMesh {
    const c = CASES[name];
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(c.mesh);
    const rect = c.rect.map(([x, y, z]) => new Vector3(x, y, z)) as unknown as RectangleCorners;
    const history = new MeshHistory();
    const before = bytes(mesh);
    const start = mesh.toJSON();
    const ok = history.execute(rectangleCommand(mesh, rect, { authoringCamera: 'world', operationId: 'soak' }));
    if (REFUSED.has(name)) {
        // A typed refusal, the model as it was.
        expect(ok).toBe(false);
        const refusal = history.lastRefusal();
        expect(refusal?.kind === 'threw' && refusal.error.name).toBe('NonManifoldRejection');
        expect(bytes(mesh)).toBe(before);
        return mesh;
    }
    expect(ok).toBe(true);
    // The imprint's subject as a drawing tool's commit reads it: what the
    // draw added, not the vertices it moved.
    const { halfEdgeIds, faceIds } = impl.subjectSince(mesh, start);
    expect(history.execute(new SnapshotCommand(mesh, () => { impl.imprintCommitted(mesh, { halfEdgeIds, faceIds }); }, 'Imprint'))).toBe(true);
    expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    expect(brokenLinks(mesh)).toEqual([]);
    expect(openRings(mesh)).toEqual([]);
    const after = bytes(mesh);
    history.undo();
    history.undo();
    expect(bytes(mesh)).toBe(before);
    history.redo();
    history.redo();
    expect(bytes(mesh)).toBe(after);
    return mesh;
}

describe('Rectangle commits found by the drawing tools fuzzer', () => {
    for (const name of Object.keys(CASES)) {
        it(name, () => { draw(name); }, 60_000);
    }
});
