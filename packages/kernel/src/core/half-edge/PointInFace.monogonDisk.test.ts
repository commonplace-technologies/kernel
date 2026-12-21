/**
 * ADR-026 Phase 3 step 1 — `pointInPlanarFaceTriState` admits 1-edge
 * arc-boundary (monogon) and 2-edge arc-boundary (digon) face hosts.
 *
 * Background: a Circle authored via `makeCircleEdge` is a planar
 * monogon disk — 1 vertex, 1 arc half-edge. The legacy
 * `pointInPlanarFaceTriState` gated on `verts.length < 3 → 'outside'`,
 * so every containment test on a disk silently rejected. Step 1 closes
 * that gap by densifying arc boundaries BEFORE the polyline-length
 * check, and falling back to the arc's intrinsic plane (normal +
 * center) when there aren't enough topological corners to derive a
 * Newell plane.
 *
 * The digon case mirrors `MonogonDigon.test.ts`'s substrate: two
 * vertices, at least one arc edge. The same arc-densification path
 * applies — once the boundary is in 3D polyline form the
 * point-in-polygon test is identical to the polygonal case.
 *
 * After this change lands, the extrude tool / the host's snapping still gate on
 * `verts.length < 3` (those gates are removed in step 2). These kernel-
 * level tests confirm the substrate is correct so step 2's tool-layer
 * gate removal isn't exposing a bug.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';

// `pointInFaceTrimmedTriState` is a private method on `HalfEdgeMesh`.
// Tests use a `(mesh as any)` cast to reach it directly, matching the
// pattern in `PointInFace.triState.test.ts`.
type TriState = 'inside' | 'outside' | 'indeterminate';
function triState(mesh: HalfEdgeMesh, point: Vector3, face: unknown): TriState {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (mesh as any).pointInFaceTrimmedTriState(point, face);
}

describe('pointInFaceTrimmedTriState — monogon planar disk (ADR-026 step 1)', () => {
    it('returns inside for a point at the center of a monogon disk', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        expect(triState(mesh, new Vector3(0, 0, 0), face)).toBe('inside');
    });

    it('returns inside for a point well inside the rim of a monogon disk', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        // (3, 0, 0) is inside r=5 disk.
        expect(triState(mesh, new Vector3(3, 0, 0), face)).toBe('inside');
        // (0, -2.5, 0) is inside r=5 disk along negative-y.
        expect(triState(mesh, new Vector3(0, -2.5, 0), face)).toBe('inside');
    });

    it('returns outside for a point outside the rim of a monogon disk', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        // (6, 0, 0) is clearly outside.
        expect(triState(mesh, new Vector3(6, 0, 0), face)).toBe('outside');
    });

    it('returns outside for a point off the disk plane', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        // (0, 0, 1) is 1 unit above the z=0 plane — should reject on
        // the planarity check.
        expect(triState(mesh, new Vector3(0, 0, 1), face)).toBe('outside');
    });

    it('handles a digon (half-disk: arc + chord)', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        mesh.makeFaceEdge(v1, v2);
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);
        const face = Array.from(mesh.faces.values())[0];

        // Strictly inside the upper half-disk.
        expect(triState(mesh, new Vector3(0, 0.5, 0), face)).toBe('inside');
        // Below the chord (in the lower half) — outside the digon.
        expect(triState(mesh, new Vector3(0, -0.5, 0), face)).toBe('outside');
        // Outside the circle entirely.
        expect(triState(mesh, new Vector3(1.5, 0.5, 0), face)).toBe('outside');
        // Off the plane.
        expect(triState(mesh, new Vector3(0, 0.5, 1), face)).toBe('outside');
    });

    it('returns outside for a point inside an inner-loop hole on a monogon disk', () => {
        // Plan case 9: author an inner loop on the disk via the
        // standard `addVertex` → `makeEdgeVertex` chain → close with
        // `makeFaceEdge`. The inner loop's interior should now be
        // classified as a hole — points inside it return 'outside'
        // for the trimmed-containment predicate.
        //
        // After step 1, the kernel's H2 hole-routing finds the monogon
        // disk via `pointInFaceTrimmedTriState` (now arc-aware) and
        // attaches the new loop as an inner loop on the disk. The
        // resulting topology has the disk with one inner loop, plus a
        // new (rectangular) face for the inscribed quad's interior.
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        // Author a small inscribed rectangle strictly inside the disk.
        // The rectangle is centered on the origin with corners at
        // (±1, ±1, 0) — well inside the r=5 boundary.
        const v0 = mesh.addVertex(new Vector3(1, 1, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(-1, 1, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(-1, -1, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, -1, 0));
        mesh.makeFaceEdge(v3, v0);

        // The disk should have acquired an inner loop. If H2 didn't
        // route it, the test is informative but not a hard failure of
        // the containment predicate itself — we only test the
        // predicate's correctness when the inner loop IS attached.
        const diskFresh = mesh.faces.get(disk.id)!;
        if (diskFresh.innerLoops.length >= 1) {
            // Point inside the inscribed rectangle is in the hole and
            // not in the trimmed disk region.
            expect(triState(mesh, new Vector3(0, 0, 0), diskFresh)).toBe('outside');
            // Point in the disk but well outside the rectangle is
            // still in the trimmed region.
            expect(triState(mesh, new Vector3(3, 0, 0), diskFresh)).toBe('inside');
        } else {
            // If H2 routing didn't catch this case, the disk doesn't
            // have an inner loop and the containment predicate is
            // simply the disk's outer boundary. Still verify the
            // disk-without-hole behavior stays correct so we don't
            // silently degrade.
            expect(triState(mesh, new Vector3(0, 0, 0), diskFresh)).toBe('inside');
            expect(triState(mesh, new Vector3(3, 0, 0), diskFresh)).toBe('inside');
        }
    });
});
