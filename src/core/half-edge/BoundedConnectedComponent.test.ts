import { FaceLoopCorruption } from './DegeneracyErrors';
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { threadEveryWire } from './VertexRing.testutil';
import { addCuboidShell } from './CuboidBuilder';
import { VertexRingCorruption, writeRingFromThreading } from './VertexRing';
import { splitDisjointShells } from './DisjointShells';

/**
 * Arc-arc authoring triggers an infinite loop in
 * `HalfEdgeMesh.getConnectedComponent`, which crashes the renderer
 * with `RangeError: Invalid array length` (Chrome / V8 throws when
 * an array's length exceeds 2^32 − 1).
 *
 * Symptom stack (an earlier build):
 *
 *     at Array.push (<anonymous>)
 *     at HalfEdgeMesh.getConnectedComponent (HalfEdgeMesh.ts:5138:35)
 *     at findDisjointFaceShells (DisjointShells.ts:53:32)
 *     at splitDisjointShells (DisjointShells.ts:85:24)
 *     at (host frame)
 *     at (host frame)
 *
 * Root cause: the outer BFS/DFS uses a `visited` set keyed on string
 * id, which dedupes correctly. But the *inner* vertex-circulation
 * `do…while` walks via the standard DCEL step `h = h.twin.next` and
 * only closes when it reaches `v.halfEdge`. The same family of
 * transient mid-mutation state from `sortEdgesAtVertex` (called by
 * `linkEdgePairAtVertex` during `makeArcEdgeWithCrossings` — see
 * that hung `findHalfEdge` can leave the rotation
 * chasing a chain that never returns. Every step of the inner walk
 * pushes THREE ids onto the `stack`, so the unbounded inner walker
 * grows the array past 2^32 elements and `Array.push` throws.
 *
 * Same family as:
 *   - Bounded `getFaceHalfEdges` walker.
 *   - bounded `getFaceVertices` walker.
 *   - Bounded `findHalfEdge` + `findCommonFace`.
 *
 * The fix bounds the inner vertex-rotation by `halfEdges.size + 1`
 * steps, bounds the outer loop by a conservative product so a
 * runaway is caught even if the inner bound is ever bypassed, emits
 * a warning via `onWarning` on overrun, and returns the partial
 * reachable set. The renderer gets a partial component (visual
 * glitch at worst) instead of a `RangeError` that takes the whole
 * tab down.
 *
 * The fix also re-routes the face case from the legacy unbounded
 * `getFaceEdges` to the bounded `getFaceHalfEdges` so a
 * corrupted face boundary can't smuggle an unbounded inner walk
 * into the outer loop.
 */
describe('getConnectedComponent is bounded', () => {
    it('walks a normal cube shell correctly (control)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        // Pick a face and walk from its id. A cube has one
        // connected shell, so the component must include all 8
        // vertices, all 24 half-edges, and all 6 faces.
        const firstFace = [...mesh.faces.values()][0];
        const component = mesh.getConnectedComponent(firstFace.id);

        let faceCount = 0;
        let vertexCount = 0;
        let halfEdgeCount = 0;
        for (const id of component) {
            if (mesh.faces.has(id)) faceCount++;
            else if (mesh.vertices.has(id)) vertexCount++;
            else if (mesh.halfEdges.has(id)) halfEdgeCount++;
        }
        expect(faceCount).toBe(6);
        expect(vertexCount).toBe(8);
        expect(halfEdgeCount).toBe(24);
    });

    it('returns disjoint shells separately (control: two non-touching cuboids)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        addCuboidShell(mesh, {
            min: new Vector3(10, 0, 0),
            max: new Vector3(11, 1, 1),
        });
        const faces = [...mesh.faces.values()];
        // The first 6 faces belong to cube A; the next 6 to cube B.
        const compA = mesh.getConnectedComponent(faces[0].id);
        const compB = mesh.getConnectedComponent(faces[6].id);
        // Both components must be the same size (12 vertices + 12
        // halfEdges per face × 4 unique + 6 faces, but the precise
        // count depends on the cube builder; the symmetry is what
        // matters).
        expect(compA.size).toBe(compB.size);
        // No id is in both.
        for (const id of compA) {
            expect(compB.has(id)).toBe(false);
        }
    });

    it('does NOT crash on a corrupted vertex rotation (the RangeError reproducer)', () => {
        // Build TWO disjoint wire fans in the same mesh: one at `c`
        // (the walk's start), one at `q` (a foreign island we'll
        // redirect c's rotation into). Mirrors the sabotage
        // pattern. Before the fix, the inner vertex-circulation
        // `do…while` would chase the corrupted rotation forever,
        // pushing 3 ids per iteration onto the stack — eventually
        // hitting `RangeError: Invalid array length`. With the
        // bound, the inner walker bails on overrun, the outer loop
        // continues, and the function returns a partial reachable
        // set with a warning surfaced.
        const mesh = new HalfEdgeMesh();
        const c = mesh.addVertex(new Vector3(0, 0, 0));
        const a = mesh.addVertex(new Vector3(1, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 1, 0));
        const d = mesh.addVertex(new Vector3(-1, 0, 0));
        mesh.makeFaceEdge(c, a);
        mesh.makeFaceEdge(c, b);
        threadEveryWire(mesh); // ADR-109 phase 4: the free wires threaded, as the sabotage below expects
        mesh.makeFaceEdge(c, d);

        // Disjoint island around `q`.
        const q = mesh.addVertex(new Vector3(100, 0, 0));
        const p = mesh.addVertex(new Vector3(101, 0, 0));
        const r = mesh.addVertex(new Vector3(100, 1, 0));
        const s = mesh.addVertex(new Vector3(99, 0, 0));
        mesh.makeFaceEdge(q, p);
        mesh.makeFaceEdge(q, r);
        mesh.makeFaceEdge(q, s);
        threadEveryWire(mesh); // ADR-109 phase 4: the free wires threaded, as the sabotage below expects

        // Sabotage: redirect c's rotation into q's island. The
        // walker `h = h.twin.next` starting at c.halfEdge steps
        // into q's island and never returns to c.halfEdge.
        const startEdge = c.halfEdge!;
        const qOutgoing = q.halfEdge!;
        const originalNext = startEdge.twin!.next;
        startEdge.twin!.next = qOutgoing;
        writeRingFromThreading([startEdge.twin!]); // ADR-109: the stored ring too

        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        try {
            const start = Date.now();
            // Without the bound: inner do…while spins, stack grows
            // past 2^32 ids, push throws RangeError.
            // ADR-109 phase 3: a ring that does not close is
            // corruption, reported by a typed throw rather than a
            // partial reachable set (the walk leaves `c` at its second
            // step, so it is caught at once).
            let thrown: unknown = null;
            try {
                mesh.getConnectedComponent(c.id);
            } catch (e) {
                thrown = e;
            }
            const elapsed = Date.now() - start;

            expect(elapsed).toBeLessThan(1000);
            expect(thrown).toBeInstanceOf(VertexRingCorruption);
            expect((thrown as VertexRingCorruption).site).toBe('getConnectedComponent');
            expect((thrown as VertexRingCorruption).vertexId).toBe(c.id);
            // The paint-time caller reports it and leaves the mesh
            // unsplit instead of crashing.
            expect(splitDisjointShells(mesh)).toEqual([mesh]);
        } finally {
            // Restore so vitest's post-test mesh checks don't trip.
            startEdge.twin!.next = originalNext;
            writeRingFromThreading([startEdge.twin!]); // ADR-109: the stored ring too
        }
    });

    it('does NOT crash on a self-referential twin (h.twin === h family)', () => {
        // Pathological state: a half-edge whose twin points to
        // itself. Then `h = h.twin.next` becomes `h = h.next`, which
        // — if the face's .next is also broken — can cycle forever.
        // Tests that the inner-walker bound catches this case too.
        const mesh = new HalfEdgeMesh();
        const c = mesh.addVertex(new Vector3(0, 0, 0));
        const a = mesh.addVertex(new Vector3(1, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(c, a);
        mesh.makeFaceEdge(c, b);
        threadEveryWire(mesh); // ADR-109 phase 4: the free wires threaded, as the sabotage below expects

        const startEdge = c.halfEdge!;
        const twin = startEdge.twin!;
        const savedTwinNext = twin.next;
        // Make twin.next point back to startEdge (closes the cycle
        // immediately at the wrong place — never reaches the real
        // rotation). The walker will see `h === v.halfEdge` on the
        // first step and terminate naturally. So this case is
        // actually fine and confirms the bound only fires on
        // *runaway* walks.
        twin.next = startEdge;
        writeRingFromThreading([twin]); // ADR-109: the stored ring too

        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        try {
            const start = Date.now();
            const reachable = mesh.getConnectedComponent(c.id);
            const elapsed = Date.now() - start;
            expect(elapsed).toBeLessThan(1000);
            // Walker terminates naturally (no warning needed
            // because the immediate cycle counts as "closed").
            expect(reachable.size).toBeGreaterThan(0);
        } finally {
            twin.next = savedTwinNext;
            writeRingFromThreading([twin]); // ADR-109: the stored ring too
        }
    });

    it('handles a corrupted face boundary without smuggling an unbounded walk', () => {
        // The face case in `getConnectedComponent` calls
        // `getFaceHalfEdges` (which is bounded) to
        // enumerate boundary edges. Even if a face's `.next` chain
        // is corrupted, the inner walker bails with a partial loop
        // instead of spinning forever.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        const faces = [...mesh.faces.values()];
        const targetFace = faces[0];
        const otherFace = faces[1];

        const targetStart = targetFace.outerLoop!;
        const targetSecond = targetStart.next!;
        const foreignEdge = otherFace.outerLoop!;
        const originalNext = targetSecond.next;
        // Sabotage: redirect targetSecond.next into the other face's
        // loop — `getFaceHalfEdges` will overrun its bound.
        targetSecond.next = foreignEdge;
        writeRingFromThreading([targetSecond]); // ADR-109: the stored ring too

        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        try {
            const start = Date.now();
            // ADR-109 phase 3: the hand relink above wrote the same
            // corruption into the stored ring (the entry it changed
            // leads to a half-edge of another vertex), so the walk
            // reports it, typed, rather than returning part of the
            // component.
            // Whichever walk meets it first (the ring, or now the
            // face loop itself) reports it typed.
            let thrown: unknown = null;
            try { mesh.getConnectedComponent(targetFace.id); } catch (e) { thrown = e; }
            expect(thrown instanceof VertexRingCorruption || thrown instanceof FaceLoopCorruption).toBe(true);
            const elapsed = Date.now() - start;
            expect(elapsed).toBeLessThan(1000);
        } finally {
            targetSecond.next = originalNext;
            writeRingFromThreading([targetSecond]); // ADR-109: the stored ring too
        }
    });

    it('terminates on the arc-arc trigger scenario (no RangeError, no hang)', async () => {
        // Direct copy of the reproduction recipe — two
        // coplanar crossing arcs authored via `makeArcEdgeWithCrossings`,
        // then call `findDisjointFaceShells` (which is what the
        // renderer's scene graph does at paint
        // time). With the bound in place, this completes without
        // throwing — clean or partial result, but always returns.
        const { arcFromThreePoints } = await import('../math/ArcMath');
        const { findDisjointFaceShells } = await import('./DisjointShells');

        const mesh = new HalfEdgeMesh();
        const arcA = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
        const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);

        const arcB = arcFromThreePoints(
            new Vector3(-1, 1.5, 0),
            new Vector3(0, 0.5, 0),
            new Vector3(1, 1.5, 0),
        );
        const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
        const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
        mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        const start = Date.now();
        // Before fix (under the corrupted post-arc-arc state):
        // throws RangeError on the unbounded inner walker.
        // After fix: completes in milliseconds. May or may not
        // emit a warning depending on whether the actual repro
        // mesh hits the bound (platform-dependent, as with the `findHalfEdge` hang).
        const components = findDisjointFaceShells(mesh);
        const elapsed = Date.now() - start;

        expect(elapsed).toBeLessThan(10_000);
        // The composer is supposed to find at least one face shell
        // (or zero if no faces — but the arcs+crossings ought to
        // form a face); either way the call must not throw.
        expect(Array.isArray(components)).toBe(true);
    });
});
