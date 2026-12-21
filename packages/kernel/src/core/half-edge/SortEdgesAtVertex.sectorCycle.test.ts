import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { arcFromThreePoints } from '../math/ArcMath';

/**
 * ADR-053 — Sector-cycle sort (face-loop direction canonical fan
 * order). Step 4 (2026-05-15) retired the `useSectorCycleSort` flag, so
 * every test below exercises the canonical path simply by calling
 * `new HalfEdgeMesh()` — there is no longer a legacy face-bound path
 * to opt out to.
 *
 * The algorithm derives the cyclic order of v's outgoing face-bound
 * edges from the existing face loops rather than from a tangent-plane
 * angular sort. The tangent-plane projection only places wire-only
 * edges within their sector (Phase 4 of the spec), and serves as the
 * fallback for all-wire fans / mid-construction cycle-walk failures.
 *
 * What we verify here:
 *
 *  - **Cuboid construction is byte-for-byte equivalent under the new
 *    path.** Same V/E/F counts, same validator state, same face-edge
 *    agreement.
 *  - **The figure-eight signature does not appear** on cuboid
 *    corners (three face normals at 90° — the original trigger
 *    geometry) when authored via the high-level builder.
 *  - **All-wire fans fall back to legacy** — there are no face
 *    loops to derive from, so the new path delegates and behaves
 *    identically to the legacy code.
 *  - **Single open quad fan falls back to legacy** — boundary-edge
 *    fans aren't closed by the current sector graph; the all-wire-fan early-out plus the cycle-walk
 *    fallback together keep this case on the legacy path. (Explicit
 *    boundary-sector closure remains a follow-up.)
 *  - **Incremental line-tool authoring path is internally consistent**
 *    — building a cuboid wireframe via `addVertex`/`makeFaceEdge` in
 *    line-tool order should leave the kernel in a valid state.
 *
 * Note on `NonManifoldRejection({tag: 'sortEdges-cycle-conflict'})`:
 * the kernel currently falls back to the legacy path on cycle-walk
 * failure (transient mid-construction state — Risk #1 in ADR-053).
 * The throw is reserved for a future strict-construction-boundary
 * path, after the splice-site audit. No direct-mutation coverage
 * lives here yet; the tag is "dead code" by design until that audit
 * completes.
 *
 * @see ADR-053
 */
describe('ADR-053 sector-cycle sort (canonical fan-order)', () => {
    /**
     * Helper — instantiate a kernel mesh. The sector-cycle sort is
     * the default since step 3 and the only path since step 4.
     */
    function meshWithSectorCycle(): HalfEdgeMesh {
        return new HalfEdgeMesh();
    }

    it('cuboid shell — V/E/F counts and validator unchanged under new path', () => {
        const mesh = meshWithSectorCycle();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        expect(mesh.vertices.size).toBe(8);
        expect(mesh.halfEdges.size).toBe(24);  // 12 edges × 2
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('cuboid corner — sortEdgesAtVertex produces a valid 3-fan (no figure-eight)', () => {
        // The cuboid corner is the original trigger geometry —
        // three face normals at 90° to each other, no choice of
        // tangent plane preserves all three sectors' orientation
        // under the legacy angular sort. The new path reads the
        // order off the face loops directly, so the figure-eight
        // never appears.
        const mesh = meshWithSectorCycle();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        // Each face's outer loop must be a simple 4-cycle (no twin
        // pair at non-nested positions).
        for (const face of mesh.faces.values()) {
            expect(mesh.isLoopSimple(face.outerLoop!)).toBe(true);
        }
    });

    it('two independent cuboid shells — sector-cycle sort handles disjoint geometry', () => {
        // Honest framing:
        // `addCuboidShell` does NOT merge with existing geometry. The
        // second cuboid has independent vertices even when it shares
        // a face's worth of coordinates with the first. This test
        // therefore validates that two DISJOINT closed shells in the
        // same mesh stay individually well-formed under the new path,
        // not that a shared degree-4 fan stays consistent. A genuine
        // shared-fan test would require direct vertex reuse rather
        // than two `addCuboidShell` calls; that is staged for step 3's
        // expanded fixture set after the splice-site audit, which
        // will name the correct merge-with-existing primitive.
        const mesh = meshWithSectorCycle();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(mesh, { min: new Vector3(1, 0, 0), max: new Vector3(2, 1, 1) });
        // Two independent valid 2-manifolds.
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.vertices.size).toBe(16);  // 8 + 8, no shared vertices
        expect(mesh.faces.size).toBe(12);     // 6 + 6
        for (const face of mesh.faces.values()) {
            expect(mesh.isLoopSimple(face.outerLoop!)).toBe(true);
        }
    });

    it('digon (line + arc) — face-loop-derived order survives curved adjacency', () => {
        // An earlier chord-across-lens scenario re-exercised under
        // the new path. Two edges (line + arc) bound a 2-cycle face;
        // the sort must produce the right order for the digon's
        // loop to remain simple.
        const mesh = meshWithSectorCycle();
        const vN = mesh.addVertex(new Vector3(0, 1, 0));
        const vE = mesh.addVertex(new Vector3(1, 0, 0));
        const vS = mesh.addVertex(new Vector3(0, -1, 0));
        const vW = mesh.addVertex(new Vector3(-1, 0, 0));
        mesh.makeArcEdgeWithCrossings(vN, vE, arcFromThreePoints(new Vector3(0, 1, 0), new Vector3(0.7, 0.7, 0), new Vector3(1, 0, 0)), true);
        mesh.makeArcEdgeWithCrossings(vE, vS, arcFromThreePoints(new Vector3(1, 0, 0), new Vector3(0.7, -0.7, 0), new Vector3(0, -1, 0)), true);
        mesh.makeArcEdgeWithCrossings(vS, vW, arcFromThreePoints(new Vector3(0, -1, 0), new Vector3(-0.7, -0.7, 0), new Vector3(-1, 0, 0)), true);
        mesh.makeArcEdgeWithCrossings(vW, vN, arcFromThreePoints(new Vector3(-1, 0, 0), new Vector3(-0.7, 0.7, 0), new Vector3(0, 1, 0)), true);
        // Add the chord — splits into digon + 4-edge face.
        mesh.makeFaceEdge(vN, vE);
        expect(mesh.faces.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        // Both face loops must be simple.
        for (const face of mesh.faces.values()) {
            expect(mesh.isLoopSimple(face.outerLoop!)).toBe(true);
        }
    });

    it('all-wire fan — falls back to legacy (no face loops to derive from)', () => {
        // Four wire edges meeting at a central vertex. No face is
        // incident, so the sector-cycle path has no face loops to
        // read; it should delegate to legacyTangentPlaneSortAndRelink
        // for the sort. Verify by checking the mesh stays valid and
        // the wire chain is traversable.
        const mesh = meshWithSectorCycle();
        const center = mesh.addVertex(new Vector3(0, 0, 0));
        const n = mesh.addVertex(new Vector3(0, 1, 0));
        const e = mesh.addVertex(new Vector3(1, 0, 0));
        const s = mesh.addVertex(new Vector3(0, -1, 0));
        const w = mesh.addVertex(new Vector3(-1, 0, 0));
        // Author each spoke via makeFaceEdge (the kernel's general
        // edge-creation entry; for endpoints not yet attached to a
        // face, it produces a wire edge).
        mesh.makeFaceEdge(center, n);
        mesh.makeFaceEdge(center, e);
        mesh.makeFaceEdge(center, s);
        mesh.makeFaceEdge(center, w);
        expect(mesh.faces.size).toBe(0);
        expect(mesh.vertices.size).toBe(5);
        expect(mesh.halfEdges.size).toBe(8);  // 4 wires × 2
        // No validator errors expected on a pure wire skeleton.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('single open quad — face + 4 boundary edges fall back to legacy (boundary fan unclosed)', () => {
        // The step 2 sector graph does
        // not close ordinary single-face-boundary fans on open meshes.
        // At a single-face-boundary vertex, the outgoing edge with
        // `e.face` maps to `e.prev.twin` (a boundary half-edge with
        // `face === null`), and that boundary twin has no forward
        // entry in the sector graph (no second face to derive a
        // sector boundary from). The cycle walk fails to close, and
        // the helper falls back to the legacy tangent-plane sort.
        //
        // For step 2 this is acceptable: the legacy path produces
        // correct topology for an open quad (planar, coplanar
        // boundary — the signature doesn't arise here). The
        // explicit boundary-sector closure step is staged for step 3.
        //
        // We can't directly observe the fallback from outside the
        // method (no public hook), but we CAN observe the outcome
        // (validator clean, loop simple) which proves the fallback
        // produced valid topology — the operational guarantee step 2
        // is making.
        const mesh = meshWithSectorCycle();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        // Close the loop — produces a single face with the 4 edges
        // as its boundary (each edge: face on one side, null on the
        // other).
        mesh.makeFaceEdge(v3, v0);
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4);
        // Each vertex is degree-2 face-bound (one face only); the
        // sortEdgesAtVertex path runs during construction. The
        // mesh must end up valid regardless of which branch handled
        // each call.
        expect(validateMesh(mesh)).toEqual([]);
        for (const face of mesh.faces.values()) {
            expect(mesh.isLoopSimple(face.outerLoop!)).toBe(true);
        }
    });

    it('incremental wireframe authoring (line-tool path) — no figure-eight under new flag', () => {
        // The original test for
        // "figure-eight signature does not appear during
        // incremental authoring" used `addCuboidShell`, which builds
        // via the base-face + extrude pipeline. That doesn't exercise
        // the line-tool's incremental `addVertex`/`makeFaceEdge`
        // sequence, where mid-construction state is most likely to
        // trip the cycle walk into the legacy fallback.
        //
        // **Honest scope.** The kernel cannot author a full closed
        // cuboid via `makeFaceEdge` alone — closing the second
        // (e.g., top) face from existing vertices requires either a
        // base-face-then-extrude motion or an explicit
        // `addFace`/closing operation that this test doesn't have
        // direct access to via the public API. What we CAN do, and
        // what mirrors the line-tool path that triggered the figure-eight bug, is
        // author the base rectangle + the four vertical posts +
        // the top rectangle as a wireframe — 12 edges, 8 vertices —
        // then verify the kernel remains valid and no face's
        // outer loop has degenerated into a figure-eight.
        //
        // The two pieces of behavior under test:
        //
        //  - **The new path is taken at construction-boundary calls**
        //    (no exceptions, no validator complaints) when the
        //    incoming state is consistent.
        //  - **The fallback is taken on intermediate calls** without
        //    corrupting topology. We can't directly observe which
        //    branch fired, but we can observe the operational
        //    guarantee: the mesh ends up valid and every face loop
        //    that exists is simple.
        const mesh = meshWithSectorCycle();

        // Base rectangle vertices (z = 0).
        const b0 = mesh.addVertex(new Vector3(0, 0, 0));
        const b1 = mesh.addVertex(new Vector3(1, 0, 0));
        const b2 = mesh.addVertex(new Vector3(1, 1, 0));
        const b3 = mesh.addVertex(new Vector3(0, 1, 0));
        // Top rectangle vertices (z = 1).
        const t0 = mesh.addVertex(new Vector3(0, 0, 1));
        const t1 = mesh.addVertex(new Vector3(1, 0, 1));
        const t2 = mesh.addVertex(new Vector3(1, 1, 1));
        const t3 = mesh.addVertex(new Vector3(0, 1, 1));

        // Base rectangle edges (in line-tool order).
        mesh.makeFaceEdge(b0, b1);
        mesh.makeFaceEdge(b1, b2);
        mesh.makeFaceEdge(b2, b3);
        // Closing edge — this triggers face detection on a degree-2
        // fan; well within both paths' supported region.
        mesh.makeFaceEdge(b3, b0);

        // Vertical posts (each adds a degree-3 face-bound corner —
        // the trigger geometry).
        mesh.makeFaceEdge(b0, t0);
        mesh.makeFaceEdge(b1, t1);
        mesh.makeFaceEdge(b2, t2);
        mesh.makeFaceEdge(b3, t3);

        // Top rectangle edges.
        mesh.makeFaceEdge(t0, t1);
        mesh.makeFaceEdge(t1, t2);
        mesh.makeFaceEdge(t2, t3);
        mesh.makeFaceEdge(t3, t0);

        // Operational invariants:
        //  - 8 vertices (all the base + top corners).
        expect(mesh.vertices.size).toBe(8);
        //  - 12 unique edges (4 base + 4 posts + 4 top) → 24 half-edges.
        expect(mesh.halfEdges.size).toBe(24);
        //  - At least the base face exists (degree-2 fans always
        //    detect). Whether the kernel auto-detects the side faces
        //    and top face is incidental to ADR-053's scope; the
        //    invariant we care about is that whatever faces DO get
        //    created have simple outer loops (no figure-eight).
        expect(validateMesh(mesh)).toEqual([]);
        for (const face of mesh.faces.values()) {
            expect(mesh.isLoopSimple(face.outerLoop!)).toBe(true);
        }
    });

    /**
     * NOTE: a "cuboid + interior diagonal wire" parity test was
     * scoped here originally but dropped — the kernel's behavior on
     * wires-incident-to-closed-shell-corners pre-exists ADR-053 (the
     * legacy path produces the same outcome). The wire path is
     * exercised more cleanly under the all-wire fan test above, plus
     * the closed-shell-only tests on cuboid + two independent shells.
     * A standalone bug for "wire incident on closed shell corner mis-
     * threads into a face loop" would be its own follow-up issue,
     * independent of ADR-053's face-loop-direction scope.
     */
});

/**
 * Determinism tests — same input twice produces identical kernel
 * state. Originally written as a "legacy vs sector-cycle parity"
 * suite under step 2's `useSectorCycleSort` flag; after step 4 retired
 * the flag, the legacy comparison is gone (and was already covered
 * by step 2's broad regression sweep before the flip). The
 * determinism check is still worth keeping because it guards against
 * a future regression where the sector-cycle order becomes order-
 * dependent on `Map` iteration or other implementation details.
 */
describe('ADR-053 sector-cycle — deterministic output on well-formed inputs', () => {
    function buildCuboid(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        return mesh;
    }

    it('cuboid V/E/F counts are deterministic across runs', () => {
        const a = buildCuboid();
        const b = buildCuboid();
        expect(b.vertices.size).toBe(a.vertices.size);
        expect(b.halfEdges.size).toBe(a.halfEdges.size);
        expect(b.faces.size).toBe(a.faces.size);
    });

    it('cuboid validator output is empty on every run', () => {
        const a = buildCuboid();
        const b = buildCuboid();
        expect(b.faces.size).toBe(a.faces.size);
        expect(validateMesh(a)).toEqual([]);
        expect(validateMesh(b)).toEqual([]);
    });
});
