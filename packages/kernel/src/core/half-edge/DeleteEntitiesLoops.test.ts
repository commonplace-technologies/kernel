/**
 * `HalfEdgeMesh.deleteEntities` keeps a surviving
 * face's loops its own, and does its bookkeeping without a walk of the
 * whole mesh per deleted entity.
 *
 * - A loop root that is deleted moves along its own loop. It used to
 *   become the first half-edge of the face in map order, so deleting the
 *   outline of a face with a hole made the hole its outer loop (and left
 *   the hole listed as an inner loop too).
 * - A loop deleted whole leaves the face's loop list (a deleted inner
 *   loop used to stay listed, a root that is not in the mesh).
 * - Deleting K vertices walks the half-edges once, not K times; deleting
 *   a face from a mesh with no trimmed or patched face walks no face.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addOrientedCuboidShell } from './CuboidBuilder';

/** An axis-aligned square of half-width `r` about (c, c) on z = 0, drawn edge by edge. */
function square(mesh: HalfEdgeMesh, c: number, r: number): void {
    const vs = [[c - r, c - r], [c + r, c - r], [c + r, c + r], [c - r, c + r]]
        .map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
}

/** A 4 × 4 square with a 2 × 2 hole (outline drawn first, so it is first in map order). */
function holedSquare(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    square(mesh, 0, 2);
    square(mesh, 0, 1);
    const face = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1);
    if (!face) throw new Error('fixture: no face with a hole');
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, face };
}

function loopOf(root: HalfEdge): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = root;
    do { out.push(h!); h = h!.next; } while (h && h !== root && out.length < 100);
    return out;
}

/** Both halves of every edge of `loop`. */
const pairIds = (loop: HalfEdge[]): Set<string> => new Set(loop.flatMap((h) => [h.id, h.twin!.id]));

/** Count full walks of `map` (iterator, values, entries, keys, forEach) while `fn` runs. */
function countWalks<K, V>(map: Map<K, V>, fn: () => void): number {
    let n = 0;
    const m = map as unknown as Record<string | symbol, (...a: unknown[]) => unknown>;
    const names: (string | symbol)[] = [Symbol.iterator, 'values', 'entries', 'keys', 'forEach'];
    const saved = names.map((k) => m[k]);
    names.forEach((k, i) => {
        m[k] = function (this: unknown, ...a: unknown[]) { n++; return saved[i].apply(this, a); };
    });
    try { fn(); } finally { names.forEach((k) => { delete m[k]; }); }
    return n;
}

describe('deleteEntities keeps a surviving face\'s loops its own', () => {
    it('deleting the whole outline of a face with a hole does not make the hole its outer loop', () => {
        const { mesh, face } = holedSquare();
        const hole = face.innerLoops[0];
        const holeLoop = new Set(loopOf(hole));
        mesh.deleteEntities(pairIds(loopOf(face.outerLoop!)));
        expect(mesh.faces.get(face.id)).toBe(face);
        // The outline is gone; nothing of it is left to be the root.
        expect(face.outerLoop).toBeNull();
        expect(face.innerLoops).toEqual([hole]);
        expect(holeLoop.has(hole)).toBe(true);
        for (const r of face.innerLoops) expect(mesh.halfEdges.get(r.id)).toBe(r);
    });

    it('deleting the outer root\'s edge moves the root along the outline, not into the hole', () => {
        for (let k = 0; k < 4; k++) {
            const { mesh, face } = holedSquare();
            const outline = loopOf(face.outerLoop!);
            const holeLoop = new Set(loopOf(face.innerLoops[0]));
            const doomed = outline[k];
            // Make the doomed half-edge the root, as any earlier edit may have.
            face.outerLoop = doomed;
            mesh.deleteEntities(new Set([doomed.id, doomed.twin!.id]));
            expect(face.outerLoop).not.toBeNull();
            expect(holeLoop.has(face.outerLoop!)).toBe(false);
            expect(outline).toContain(face.outerLoop);
            expect(mesh.halfEdges.get(face.outerLoop!.id)).toBe(face.outerLoop);
        }
    });

    it('deleting a hole whole takes it out of the face\'s inner loops', () => {
        const { mesh, face } = holedSquare();
        mesh.deleteEntities(pairIds(loopOf(face.innerLoops[0])));
        expect(mesh.faces.get(face.id)).toBe(face);
        expect(face.innerLoops).toEqual([]);
    });

    it('deleting the hole\'s root edge moves the root along the hole', () => {
        const { mesh, face } = holedSquare();
        const holeLoop = loopOf(face.innerLoops[0]);
        const doomed = holeLoop[0];
        mesh.deleteEntities(new Set([doomed.id, doomed.twin!.id]));
        expect(face.innerLoops).toHaveLength(1);
        expect(face.innerLoops[0]).not.toBe(doomed);
        expect(holeLoop).toContain(face.innerLoops[0]);
        expect(mesh.halfEdges.get(face.innerLoops[0].id)).toBe(face.innerLoops[0]);
    });
});

describe('deleteEntities walks the mesh once, not per entity', () => {
    /** A row of `n` separate boxes. */
    function boxes(n: number): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < n; i++) {
            const x = 3 * i;
            addOrientedCuboidShell(mesh, [new Vector3(x, 0, 0), new Vector3(x + 1, 0, 0), new Vector3(x + 1, 1, 0), new Vector3(x, 1, 0)], 1);
        }
        return mesh;
    }

    it('deleting K vertices walks the half-edges at most twice, whatever K is', () => {
        for (const k of [1, 8, 24]) {
            const mesh = boxes(6);
            const ids = new Set([...mesh.vertices.keys()].slice(0, k));
            const walks = countWalks(mesh.halfEdges, () => mesh.deleteEntities(ids));
            expect(walks).toBeLessThanOrEqual(2);
            for (const h of mesh.halfEdges.values()) {
                expect(ids.has(h.vertex.id)).toBe(false);
                if (h.twin) expect(ids.has(h.twin.vertex.id)).toBe(false);
            }
        }
    });

    it('deleting a face from a mesh with no patched or trimmed face walks neither map once warm', () => {
        const mesh = boxes(6);
        const faces = [...mesh.faces.keys()];
        mesh.deleteEntities(new Set([faces[0]])); // the first read of the journal walks everything
        const faceWalks = countWalks(mesh.faces, () => {
            const heWalks = countWalks(mesh.halfEdges, () => mesh.deleteEntities(new Set([faces[7]])));
            expect(heWalks).toBe(0);
        });
        expect(faceWalks).toBe(0);
        expect(mesh.faces.has(faces[7])).toBe(false);
    });
});
