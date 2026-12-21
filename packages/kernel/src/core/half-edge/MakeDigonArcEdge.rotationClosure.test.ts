import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';
import { findDisjointFaceShells } from './DisjointShells';

/**
 * Kernel-level fix for the arc-arc rotation-closure family.
 *
 * Root cause (this change):
 *
 *   `makeDigonArcEdge` (and its line-edge sibling `makeDigonLineEdge`)
 *   directly rewired `next` / `prev` to form the digon's inside loop
 *   `a1 → b2 → a1` and the outside loop `b1 → a2 → b1`. The outside
 *   wiring was only valid when `v1` and `v2` had degree EXACTLY 2 on
 *   the existing wire — i.e., `b1`/`b2` was the only edge at each
 *   endpoint. At higher degree (which is what happens in the arc-arc
 *   lens reproducer: after `splitEdgesByCutter` partitions arc A at
 *   two crossings, the middle sub-arc's endpoints each have three
 *   incident edges before the second sub-arc's `makeDigonArcEdge`
 *   runs), the hard-wired outside loop overwrote `b2.next` (which
 *   carried the vertex rotation's link to `b1`'s CCW predecessor) and
 *   set `a2.next = b1`. The result was a degenerate 2-cycle `b1 ↔ a1`
 *   in the vertex rotation, with the rest of the fan orphaned —
 *   `getConnectedComponent`, `findHalfEdge`, `findCommonFace`,
 *   `getFaceHalfEdges`, `getFaceVertices` all hit the runaway and
 *   bailed via their bounded-walker patches (the four prior changes).
 *
 * The fix lets `a2` inherit b2's outer-cycle slot — the predecessor
 * and successor that used to point to b2 in the outer face's `.next`
 * chain now point to a2. b1 stays untouched. At degree 2, this
 * degenerates to the original behavior; at higher degree, the
 * rotation closes through all incident edges.
 *
 * Regression assertion (rule 11): `validateMesh(mesh, undefined,
 * { checkRotationClosure: true })` returns `[]` after the second
 * `makeArcEdgeWithCrossings` — the canonical DCEL outgoing-edge
 * circulation `h = h.twin.next` closes back on `v.halfEdge` for
 * every vertex.
 *
 * Operational assertion: `findDisjointFaceShells` runs to completion
 * without emitting any bounded-walker warnings on the arc-arc
 * trigger (`getConnectedComponent` / `getFaceHalfEdges` /
 * `getFaceVertices` no longer hit their `maxSteps` overrun on
 * normal authoring).
 */
describe('makeDigonArcEdge — rotation closure at degree > 2', () => {
    it('preserves rotation closure after arc-arc crossings + digon (rotation-closure family)', async () => {
        const mesh = new HalfEdgeMesh();
        const warnings: string[] = [];
        mesh.onWarning = (msg) => warnings.push(msg);

        // Arc A: semicircle bowing UP through (0, 1, 0).
        const arcA = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
        const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);

        // The first arc is well-formed (no crossings yet).
        expect(
            validateMesh(mesh, undefined, { checkRotationClosure: true }),
        ).toEqual([]);

        // Arc B: arc bowing DOWN through (0, 0.5, 0) — crosses arc A at
        // two points (~(-0.66, 0.75) and ~(0.66, 0.75)).
        const arcB = arcFromThreePoints(
            new Vector3(-1, 1.5, 0),
            new Vector3(0, 0.5, 0),
            new Vector3(1, 1.5, 0),
        );
        const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
        const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
        mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

        // **The core regression.** Pre-fix, rule 11 reported a
        // non-closing rotation at each of the two intersection
        // vertices (the middle sub-arc's endpoints). Post-fix the
        // rotation closes correctly.
        const rotationErrors = validateMesh(mesh, undefined, {
            checkRotationClosure: true,
        });
        expect(rotationErrors).toEqual([]);

        // The lens face is produced by the digon path — F is a digon
        // bounded by the middle sub-arc of arc A and the middle
        // sub-arc of arc B.
        expect(mesh.faces.size).toBe(1);

        // Operational assertion — the renderer's composition path
        // (which calls `findDisjointFaceShells` on every paint) no
        // longer trips the bounded walkers' warnings. Pre-fix this
        // emitted the RangeError before the bound landed, and
        // continued emitting `getConnectedComponent: ... exceeded`
        // warnings after the bound; post-fix the kernel rotation is
        // well-formed so no warning fires.
        const components = findDisjointFaceShells(mesh);
        expect(Array.isArray(components)).toBe(true);

        // No `(rotation|outer) ... exceeded` warnings from any of the
        // four bounded walkers on the normal arc-arc authoring path.
        const walkerWarnings = warnings.filter((w) =>
            /(rotation|outer).*exceeded/.test(w),
        );
        expect(walkerWarnings).toEqual([]);
    });

    it('preserves degree-2 digon behavior (chord + arc half-disk control)', () => {
        // Sanity: at degree exactly 2 (the original lens shape with
        // no third edge at v1/v2), the fix is a no-op — `oldB2Next`
        // and `oldB2Prev` both equal `b1`, so `a2.next = b1` and
        // `b1.prev = a2`, exactly matching the prior hard-wiring.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));

        // Step 1: chord (wire) between v1 and v2.
        mesh.makeFaceEdge(v1, v2);

        // Step 2: arc atop the chord, building a half-disk digon.
        const arc = arcFromThreePoints(
            new Vector3(0, 0, 0),
            new Vector3(0.5, 0.5, 0),
            new Vector3(1, 0, 0),
        );
        mesh.makeArcEdge(v1, v2, arc, false, /* allowDigon */ true);

        const errors = validateMesh(mesh, undefined, {
            checkRotationClosure: true,
        });
        expect(errors).toEqual([]);
        // One digon face produced.
        expect(mesh.faces.size).toBe(1);
    });
});
