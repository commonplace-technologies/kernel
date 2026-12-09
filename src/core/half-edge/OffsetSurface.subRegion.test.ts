/**
 * ADR-014 Phase 2b — sub-region detection in offsetSurface.
 *
 * A "sub-region" face is one whose outer loop is shared with
 * ANOTHER COPLANAR face. The classic case: the user draws a
 * smaller rectangle on top of a box; the line tool splits the
 * box's top face into the inscribed sub-rectangle and the
 * surrounding annulus. Both lie on the box's top plane and share
 * the sub-rectangle's boundary edges.
 *
 * Pre-Phase-2b, `offsetSurface` would translate the input face's
 * outer-loop vertices in place — corrupting the coplanar parent
 * face whose vertices were SHARED with the source. Phase 2b adds a
 * pre-flight check that detects coplanar twin faces and throws
 * `OffsetSurgeryFallback{ kind: 'sub-region' }`. The extrude tool's
 * existing catch routes the throw to the composer-substrate path
 * (`carvePocketIntoSolid`), which builds a swept prism and
 * composes `host − sweptMesh` — semantically correct on a
 * sub-region pocket regardless of boundary sharing.
 *
 * The native kernel-side sub-region surgery (proper face split +
 * side-wall build + ADR-006 punchHole on through-cut) is deferred
 * to a follow-up Phase 2b.2; the composer produces correct
 * topology for the v1 cases.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import {
    offsetSurface,
    isOffsetSurgeryFallback,
    type OffsetSurgeryFallback,
} from './OffsetSurface';

/**
 * Build a 2-square coplanar mesh: two unit squares sharing the
 * edge at x=1. Both lie on z=0 with outward normals +Z.
 *
 *    (0,1)─────(1,1)─────(2,1)
 *      │  Face A │  Face B │
 *    (0,0)─────(1,0)─────(2,0)
 *
 * Face A's outer loop has a half-edge from (1,0) → (1,1) whose
 * twin's face is Face B (coplanar). The same in reverse for B.
 * `offsetSurface` should detect this and throw `kind: 'sub-region'`.
 */
function makeCoplanarPair(): { mesh: HalfEdgeMesh; faceA: Face } {
    const mesh = new HalfEdgeMesh();
    const v00 = mesh.addVertex(new Vector3(0, 0, 0));
    const v10 = mesh.addVertex(new Vector3(1, 0, 0));
    const v20 = mesh.addVertex(new Vector3(2, 0, 0));
    const v01 = mesh.addVertex(new Vector3(0, 1, 0));
    const v11 = mesh.addVertex(new Vector3(1, 1, 0));
    const v21 = mesh.addVertex(new Vector3(2, 1, 0));

    // Build Face A's boundary (CCW from +Z): v00 → v10 → v11 → v01 → v00.
    mesh.makeFaceEdge(v00, v10);
    mesh.makeFaceEdge(v10, v11);
    mesh.makeFaceEdge(v11, v01);
    mesh.makeFaceEdge(v01, v00); // closes Face A

    // Build Face B's boundary (CCW from +Z): v10 → v20 → v21 → v11 → v10.
    // The v11 → v10 edge is the twin of Face A's v10 → v11 already created.
    mesh.makeFaceEdge(v10, v20);
    mesh.makeFaceEdge(v20, v21);
    mesh.makeFaceEdge(v21, v11); // closes Face B (the v11 → v10 leg is the twin of A's v10 → v11)

    // Pick Face A by finding the face containing v00.
    // Pick Face A: the one whose vertices include v00 (which is
    // unique to Face A — Face B has v10/v20/v21/v11).
    let faceA: Face | null = null;
    for (const face of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(face);
        if (verts.some((v) => v.id === v00.id)) {
            faceA = face;
            break;
        }
    }
    if (!faceA) throw new Error('test setup: could not find Face A');
    return { mesh, faceA };
}

describe('offsetSurface — sub-region detection (Phase 2b)', () => {
    it('throws OffsetSurgeryFallback{kind: "sub-region"} on coplanar twin face', () => {
        const { mesh, faceA } = makeCoplanarPair();
        // Both faces should now exist.
        expect(mesh.faces.size).toBeGreaterThanOrEqual(2);

        let caught: unknown = null;
        try {
            offsetSurface(mesh, faceA, -0.3);
        } catch (err) {
            caught = err;
        }
        expect(caught).not.toBeNull();
        expect(isOffsetSurgeryFallback(caught)).toBe(true);
        expect((caught as OffsetSurgeryFallback).kind).toBe('sub-region');
    });

    it('detection still fires for outward translation (sub-region is symmetric in sign)', () => {
        // Sub-region face translation in either direction would
        // corrupt the coplanar twin's shared vertices. Detection
        // gates BOTH signs.
        const { mesh, faceA } = makeCoplanarPair();
        let caught: unknown = null;
        try {
            offsetSurface(mesh, faceA, 0.5);
        } catch (err) {
            caught = err;
        }
        expect(isOffsetSurgeryFallback(caught)).toBe(true);
        expect((caught as OffsetSurgeryFallback).kind).toBe('sub-region');
    });

    it('does NOT fire on a 3D solid SHORTEN case (twin faces are perpendicular, not coplanar)', () => {
        // Sanity pin: the existing Phase 2a SHORTEN happy path must
        // still work. A cube's top face has outer-loop twins
        // pointing to its side faces (which are perpendicular to
        // the top). The sub-region check should NOT trigger; the
        // existing SHORTEN translation should succeed.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(2, 2, 2),
        });
        // Find the top face (centroid z = 2).
        let top: Face | null = null;
        for (const face of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(face);
            const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
            if (cz > 1.5) { top = face; break; }
        }
        if (!top) throw new Error('test setup: could not find top face');

        // SHORTEN by 0.3 — should succeed (Phase 2a happy path).
        expect(() => offsetSurface(mesh, top!, -0.3)).not.toThrow();
        // Top sat at z=2 before; now at z=1.7.
        const bbox = mesh.getBoundingBox()!;
        expect(bbox.max.z).toBeCloseTo(1.7, 5);
    });
});
