import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { threadEveryWire } from './VertexRing.testutil';
import { VertexRingCorruption, writeRingFromThreading } from './VertexRing';

/**
 * Vitest hangs at 99.9% CPU on a Linux x64 CI runner
 * while completing in ~7 s on macOS ARM64. Live inspector attach
 * (Node `--inspect` over the stuck fork worker, 2026-05-19) pinned
 * the spin to `HalfEdgeMesh.findHalfEdge`:
 *
 *     at findHalfEdge        (HalfEdgeMesh.ts ~2623)
 *     at makeArcEdge         (HalfEdgeMesh.ts:1490)
 *     at makeArcEdgeWithCrossings
 *     at ArcCompositionIntegration.test.ts (the first arc-arc crossing)
 *
 * Root cause family: `findHalfEdge` walks the vertex rotation via the
 * standard DCEL step `h = h.twin.next` and only terminates when
 * `h === v1.halfEdge` (back to the start) or `h.twin === null`. A
 * transient mid-construction state from `sortEdgesAtVertex` (called
 * by `linkEdgePairAtVertex` during `makeArcEdge`'s splice) can leave
 * the local rotation chasing a chain that never returns to
 * `v1.halfEdge`. On macOS ARM64 the floating-point cross-product
 * order in `legacyTangentPlaneSortAndRelink` happens to close the
 * cycle; on Linux x64 it does not — and the unbounded walker spins
 * forever, freezing the test runner.
 *
 * Same family as:
 *   - Bounded `getFaceHalfEdges` walker.
 *   - bounded `getFaceVertices` walker.
 *
 * The fix bounds both `findHalfEdge` and `findCommonFace` by
 * `mesh.halfEdges.size + 1` steps and emits a warning via
 * `onWarning` on overrun (returns null — the same semantics the
 * caller gets when no edge / common face exists). Callers that
 * legitimately expect an edge will see `null` and either fail their
 * assertion cleanly or fall through to the "create new edge" path —
 * not a frozen runtime.
 *
 * Why this is the right defense (vs. fixing `sortEdgesAtVertex` for
 * the Linux floating-point path): `findHalfEdge` is called from a
 * dozen tools and kernel ops; any future kernel-state corruption can
 * surface as an unbounded walker hang. Bounding the reader is the
 * defense-in-depth contract the codebase already adopted for face-
 * loop walks. The underlying Linux-specific sort divergence remains
 * worth investigating, but it doesn't have to block CI.
 */
describe('findHalfEdge is bounded', () => {
    it('returns the right edge on a normal rotation (control)', () => {
        // Build a simple star of 3 wire edges at vertex `c`.
        const m = new HalfEdgeMesh();
        const c = m.addVertex(new Vector3(0, 0, 0));
        const a = m.addVertex(new Vector3(1, 0, 0));
        const b = m.addVertex(new Vector3(0, 1, 0));
        const d = m.addVertex(new Vector3(-1, 0, 0));
        m.makeFaceEdge(c, a);
        m.makeFaceEdge(c, b);
        m.makeFaceEdge(c, d);
        // Each target reachable from c.
        expect(m.findHalfEdge(c, a)).not.toBeNull();
        expect(m.findHalfEdge(c, b)).not.toBeNull();
        expect(m.findHalfEdge(c, d)).not.toBeNull();
        // Non-adjacent vertices have no direct edge.
        expect(m.findHalfEdge(a, b)).toBeNull();
    });

    it('does NOT hang on a corrupted vertex rotation (twin.next walks off the rotation)', () => {
        // Build TWO disjoint wire fans in the same mesh: one at `c`
        // (the target of the walk), one at `q` (the foreign island
        // we'll redirect the rotation into). The kernel allows
        // disjoint sub-meshes; `findHalfEdge` only walks the rotation
        // of its first argument.
        const m = new HalfEdgeMesh();
        const c = m.addVertex(new Vector3(0, 0, 0));
        const a = m.addVertex(new Vector3(1, 0, 0));
        const b = m.addVertex(new Vector3(0, 1, 0));
        const d = m.addVertex(new Vector3(-1, 0, 0));
        m.makeFaceEdge(c, a);
        m.makeFaceEdge(c, b);
        m.makeFaceEdge(c, d);

        // Disjoint island around `q`. Its rotation is entirely
        // separate from c's rotation — every half-edge in this island
        // has origin/destination in {q, p, r, s}, never in {c, a, b, d}.
        const q = m.addVertex(new Vector3(100, 0, 0));
        const p = m.addVertex(new Vector3(101, 0, 0));
        const r = m.addVertex(new Vector3(100, 1, 0));
        const s = m.addVertex(new Vector3(99, 0, 0));
        m.makeFaceEdge(q, p);
        m.makeFaceEdge(q, r);
        m.makeFaceEdge(q, s);
        threadEveryWire(m); // ADR-109 phase 4: the free wires threaded, as the sabotage below expects

        // Sabotage: redirect c's rotation into q's island. The walker
        // `h = h.twin.next` starting at c.halfEdge will step:
        //    c.halfEdge -> c.halfEdge.twin.next = (a half-edge in
        //    q's island, origin q) -> q's rotation -> never returns
        //    to c.halfEdge.
        const startEdge = c.halfEdge!;
        // Pick a half-edge in the q island as the foreign target.
        const qOutgoing = q.halfEdge!;
        const originalNext = startEdge.twin!.next;
        startEdge.twin!.next = qOutgoing;
        writeRingFromThreading([startEdge.twin]); // ADR-109: the stored ring too

        const warnings: string[] = [];
        m.onWarning = (msg) => warnings.push(msg);

        try {
            const start = Date.now();
            // Search for an edge that doesn't exist (c → e). The
            // walker will start at c.halfEdge, rotate into q's
            // island, and never return to c.halfEdge.
            // Without the bound: spins forever (the CI runner hang).
            // With the bound: returns null in maxSteps, warning fired.
            // ADR-109 phase 3: the walk reports the corrupt ring with a
            // typed throw instead of answering `null` ("no such edge"),
            // which a caller would read as license to add one.
            const e = m.addVertex(new Vector3(0, -1, 0));
            let thrown: unknown = null;
            try {
                m.findHalfEdge(c, e);
            } catch (err) {
                thrown = err;
            }
            const elapsed = Date.now() - start;

            expect(elapsed).toBeLessThan(1000);
            expect(thrown).toBeInstanceOf(VertexRingCorruption);
            expect((thrown as VertexRingCorruption).site).toBe('findHalfEdge');
            expect((thrown as VertexRingCorruption).reason).toBe('foreign-member');
            expect(() => m.findCommonFace(c, e)).toThrow(VertexRingCorruption);
        } finally {
            // Restore so vitest's post-test mesh checks don't trip.
            startEdge.twin!.next = originalNext;
            writeRingFromThreading([startEdge.twin]);
        }
    });

    it('completes the regression-trigger scenario (two coplanar crossing arcs) without hanging', async () => {
        // Direct copy of `ArcCompositionIntegration.test.ts`'s first
        // scenario — the live trigger that pegged the CI runner fork
        // worker at 99.9% CPU. With the bounded `findHalfEdge`, the
        // call returns in well under a second regardless of whether
        // the Linux-x64 floating-point sort path produces a clean
        // rotation or not.
        const { arcFromThreePoints } = await import('../math/ArcMath');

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

        const start = Date.now();
        // The unbounded walker would spin forever here on Linux x64.
        // With the bound, this returns in milliseconds — clean or
        // partial mesh, but always returns.
        mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);
        const elapsed = Date.now() - start;

        // Hard ceiling: 10 seconds. macOS ARM64 completes in <50 ms;
        // even a Linux x64 hit-the-bound + retry path stays well
        // under 1 s. 10 s is the "no longer hanging" floor.
        expect(elapsed).toBeLessThan(10_000);
    });
});

describe('findCommonFace is bounded', () => {
    it('returns the right face on a normal rotation (control: a cube corner)', async () => {
        const { addCuboidShell } = await import('./CuboidBuilder');
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        // Pick any two adjacent cube corners and confirm they share
        // a face (cube vertices have 3 faces each, adjacent pairs
        // share 2 of those 3 faces).
        const verts = [...mesh.vertices.values()];
        // Corner at (0,0,0) and corner at (1,0,0) — adjacent along x.
        const v00 = verts.find(v => v.position.distanceTo(new Vector3(0, 0, 0)) < 1e-6)!;
        const v10 = verts.find(v => v.position.distanceTo(new Vector3(1, 0, 0)) < 1e-6)!;
        expect(v00).toBeDefined();
        expect(v10).toBeDefined();
        const common = mesh.findCommonFace(v00, v10);
        expect(common).not.toBeNull();
    });

    it('does NOT hang on a corrupted vertex rotation', () => {
        // Two disjoint wire fans (mirror of the findHalfEdge case).
        const mesh = new HalfEdgeMesh();
        const c = mesh.addVertex(new Vector3(0, 0, 0));
        const a = mesh.addVertex(new Vector3(1, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(c, a);
        mesh.makeFaceEdge(c, b);

        const q = mesh.addVertex(new Vector3(100, 0, 0));
        const p = mesh.addVertex(new Vector3(101, 0, 0));
        const r = mesh.addVertex(new Vector3(100, 1, 0));
        mesh.makeFaceEdge(q, p);
        mesh.makeFaceEdge(q, r);
        threadEveryWire(mesh); // ADR-109 phase 4: the free wires threaded, as the sabotage below expects

        // Sabotage: redirect c's rotation into q's island.
        const startEdge = c.halfEdge!;
        const qOutgoing = q.halfEdge!;
        const originalNext = startEdge.twin!.next;
        startEdge.twin!.next = qOutgoing;
        writeRingFromThreading([startEdge.twin]); // ADR-109: the stored ring too

        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        try {
            const start = Date.now();
            // Ask for a common face on a vertex pair with no shared
            // face — the walker must traverse the full rotation
            // (corrupted into q's island) and return null.
            // ADR-109 phase 3: reported as corruption, typed, not
            // answered `null`.
            const vGhost = mesh.addVertex(new Vector3(99, 99, 99));
            expect(() => mesh.findCommonFace(c, vGhost)).toThrow(VertexRingCorruption);
            const elapsed = Date.now() - start;

            expect(elapsed).toBeLessThan(1000);
        } finally {
            startEdge.twin!.next = originalNext;
            writeRingFromThreading([startEdge.twin]);
        }
    });
});
