/**
 * ADR-026 Phase 3 step 3 — disk→cylinder→inner-loop integration test.
 *
 * Consolidates the four-step motivating workflow from ADR-026 §1 into a
 * single end-to-end probe at the kernel API level. The per-stage tests
 * already live in `CylinderInnerLoop.test.ts`; this test is the
 * regression cover that the full sequence works WITHOUT per-stage
 * tinkering — every API call is the one a Tool would make, in the same
 * order, on the same mesh.
 *
 * The motivating workflow (per ADR-026 §"The motivating workflow"):
 *
 *   1. Drop a disk via the circle tool → `mesh.makeCircleEdge`.
 *   2. Offset the disk into a cylinder via the extrude tool →
 *      `mesh.extrudeFace` + `closeBottomFromNullFaceLoop`.
 *   3. Select the cylinder's side face (a single ruled patch).
 *   4. Draw a rectangular outline on that side face via the line tool →
 *      `mesh.addVertex` + `mesh.makeEdgeVertex` × 3 + `mesh.makeFaceEdge`.
 *
 * What this test proves:
 *
 *   - The disk authoring → cylinder topology → inner-loop authoring
 *     sequence terminates cleanly. No silent no-ops, no validateMesh
 *     errors, no detached vertices.
 *   - The cylinder side face acquires exactly one inner loop after the
 *     4-vertex rectangle is closed.
 *   - The final mesh has exactly 4 faces: top cap (monogon planar
 *     disk), bottom cap (monogon planar disk), ruled cylinder side
 *     with one inner loop, and the inscribed rectangle face.
 *
 * Depends on the substrate fixes shipped in step 1 and step 2:
 * `raycastFace` admitting monogon hosts, tool-layer
 * `verts.length < 3` gates removed. This test exercises only the
 * kernel API — no tool-layer code — so its pre-step 1 failure mode
 * would have been in `pointInRuledFaceTriState` (closed by an earlier change) rather than in `raycastFace`. The integration test is included
 * as the closing regression cover.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';

describe('ADR-026 Phase 3 integration — disk→cylinder→inner-loop', () => {
    it('full workflow authors a windowed cylinder end-to-end', () => {
        const mesh = new HalfEdgeMesh();

        // ----------------------------------------------------------------
        // Step 1 — Author a disk via `makeCircleEdge`. The Circle tool's
        // kernel call. Produces 1 monogon planar face (the disk), 1
        // vertex, 1 arc half-edge pair.
        // ----------------------------------------------------------------
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        expect(mesh.faces.size).toBe(1);
        expect(disk.surface.kind).toBe('planar');

        // ----------------------------------------------------------------
        // Step 2 — Offset the disk into a cylinder. The extrude tool's
        // kernel call. `extrudeFace` migrates the disk up (it becomes
        // the top cap) and leaves a null-face loop where the base used
        // to be; `closeBottomFromNullFaceLoop` claims that loop to
        // materialize the bottom cap. Together they produce the
        // cylinder's full topology: top cap + bottom cap + ruled side.
        //
        // Capture the base outer-loop twin BEFORE extrudeFace; the
        // `extrudeFace` call deletes the source face and the twin is
        // the only stable handle into the null-face loop after that.
        // ----------------------------------------------------------------
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 4);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

        // 3 faces: top cap (monogon planar), bottom cap (monogon planar),
        // ruled side (4-edge: 2 arc rails + 2 line rulings).
        expect(mesh.faces.size).toBe(3);
        expect(validateMesh(mesh)).toEqual([]);

        // ----------------------------------------------------------------
        // Step 3 — Locate the side face by topology. A select tool's
        // `raycastFace` would find it geometrically; here we identify
        // it by its unique topological signature (4 half-edges in the
        // outer loop, surface kind `ruled`) — the top/bottom caps are
        // monogons (1 half-edge in their outer loop).
        // ----------------------------------------------------------------
        let sideFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            const halfEdges = mesh.getFaceHalfEdges(f, 'outer');
            if (halfEdges.length === 4 && f.surface.kind === 'ruled') {
                sideFace = f;
                break;
            }
        }
        expect(sideFace).not.toBeNull();

        // ----------------------------------------------------------------
        // Step 4 — Author 4 vertices on the side face, forming a
        // rectangular outline. The line tool's kernel calls. Each vertex
        // sits on the cylinder surface at cylindrical coordinates
        // (r·cos(θ), r·sin(θ), z) — sampling θ ∈ [π/4, 3π/4] (a 90° arc)
        // and z ∈ [1, 3] (the middle 2 units of a 4-tall cylinder).
        //
        // The closing `makeFaceEdge(v3, v0)` fires `detectFace`, which
        // runs ADR-006 H2 hole-routing. An earlier change made
        // `pointInRuledFaceTriState` admit the monogon-cylinder side
        // face as an enclosing host. Result: the new loop becomes an
        // inner loop on the side face; a new face is authored from
        // the inner-loop twins.
        // ----------------------------------------------------------------
        const r = 5;
        const corners = [
            new Vector3(r * Math.cos(Math.PI / 4),     r * Math.sin(Math.PI / 4),     1),
            new Vector3(r * Math.cos(3 * Math.PI / 4), r * Math.sin(3 * Math.PI / 4), 1),
            new Vector3(r * Math.cos(3 * Math.PI / 4), r * Math.sin(3 * Math.PI / 4), 3),
            new Vector3(r * Math.cos(Math.PI / 4),     r * Math.sin(Math.PI / 4),     3),
        ];
        // Each corner sits exactly on the cylinder surface (r² check).
        for (const p of corners) {
            expect(Math.sqrt(p.x * p.x + p.y * p.y)).toBeCloseTo(r, 6);
        }

        const v0 = mesh.addVertex(corners[0]);
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, corners[1]);
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, corners[2]);
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, corners[3]);
        mesh.makeFaceEdge(v3, v0);

        // ----------------------------------------------------------------
        // Final assertions — end state matches ADR-026 §1 step 4 exactly.
        // ----------------------------------------------------------------
        const sideFresh = mesh.faces.get(sideFace!.id);
        expect(sideFresh).toBeTruthy();
        expect(sideFresh?.innerLoops.length).toBe(1);
        // 4 faces: top cap + bottom cap + side (now with inner loop) +
        // inscribed rectangle face.
        expect(mesh.faces.size).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
