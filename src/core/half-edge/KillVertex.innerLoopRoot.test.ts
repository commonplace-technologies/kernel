/**
 * `killVertex` must repoint face loop ROOTS (both
 * `outerLoop` and every `innerLoops[i]`) when the half-edge a root
 * references is one of the two it deletes.
 *
 * The bug: `killVertex`'s cleanup repointed `face.outerLoop` only.
 * When `MergeController.mergeCollinearEdges` collapsed a waypoint
 * vertex on an annulus face's INNER ring — the BSP Boolean's
 * through-tunnel mouth annulus, where T-junction reconciliation
 * deposits mid-edge waypoints — a face whose `innerLoops[0]` rooted at
 * the deleted half-edge kept a dangling root. The dead half-edge's
 * stale `.next` still pointed into the live ring, so loop walks
 * entered the ring and never returned to the start ("innerLoops[0]
 * revisits half-edge … before closing") and the signed-volume fan
 * walked garbage. The corruption preserves every Euler count (V/E
 * shrink together, F/H unchanged), which is how it slipped past
 * `MeshBoolean`'s counts-only topology guard.
 *
 * The fix repoints each dead half-edge's roots to the survivor that
 * extended over its span — `h_out` → `h_in`, old `h_in.twin` →
 * `h_out.twin` — which by construction lies on the SAME loop, so a
 * root can never jump rings (the old whole-mesh scan repointed
 * `outerLoop` to ANY half-edge of the face, which on a holed face
 * could be an inner-ring half-edge).
 *
 * Construction mirrors `KEMR.test.ts`: a hand-wired planar annulus
 * (ADR-006 outer CCW + inner CW, boundary twins with `face: null`),
 * with one collinear waypoint on each ring. `mergeCollinearEdges` —
 * the production caller that surfaced the bug — drives `killVertex`.
 *
 * @see the host tests — the
 *      through-tunnel member is the end-to-end repro this pins at the
 *      kernel layer.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Face, Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { MergeController } from '../controller/MergeController';
import { writeVertexRingFromThreading } from './VertexRing';

/** Walk `next` from `start`; return the loop if it closes in ≤ `cap` steps, else null. */
function closedLoop(start: HalfEdge, cap: number): HalfEdge[] | null {
    const loop: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    for (let i = 0; i < cap; i++) {
        if (!h) return null;
        loop.push(h);
        h = h.next;
        if (h === start) return loop;
    }
    return null;
}

/**
 * Hand-wire a planar annulus face on z = 0:
 *
 *   outer ring (CCW from +z): o1(0,0) → N(2,0) → o2(4,0) → o3(4,4) → o4(0,4)
 *   inner ring (CW from +z):  i1(1,1) → i2(1,3) → i3(3,3) → i4(3,1) → M(2,1)
 *
 * `N` and `M` are collinear degree-2 waypoints (mid-side), the shape
 * `mergeCollinearEdges` collapses. Every ring half-edge gets a
 * boundary twin (`face: null`) wired into its own boundary loop, the
 * same open-sheet pattern `KEMR.test.ts` uses.
 *
 * Loop roots are deliberately set to the two half-edges `killVertex`
 * deletes when killing `M` / `N` (the face-side half-edge OUTGOING
 * from the waypoint): any ring half-edge is a legal root, and these
 * are the ones that expose the dangling-root bug deterministically.
 */
function makeAnnulusWithWaypoints(): {
    mesh: HalfEdgeMesh;
    face: Face;
    M: Vertex;
    N: Vertex;
    outerCorners: Vector3[];
    innerCorners: Vector3[];
} {
    const mesh = new HalfEdgeMesh();

    const o1 = mesh.addVertex(new Vector3(0, 0, 0));
    const N = mesh.addVertex(new Vector3(2, 0, 0));
    const o2 = mesh.addVertex(new Vector3(4, 0, 0));
    const o3 = mesh.addVertex(new Vector3(4, 4, 0));
    const o4 = mesh.addVertex(new Vector3(0, 4, 0));

    const i1 = mesh.addVertex(new Vector3(1, 1, 0));
    const i2 = mesh.addVertex(new Vector3(1, 3, 0));
    const i3 = mesh.addVertex(new Vector3(3, 3, 0));
    const i4 = mesh.addVertex(new Vector3(3, 1, 0));
    const M = mesh.addVertex(new Vector3(2, 1, 0));

    const face: Face = {
        id: 'annulus-face',
        outerLoop: null,
        innerLoops: [],
        surface: { kind: 'planar' },
    };
    mesh.faces.set(face.id, face);

    const makeHE = (id: string, dest: Vertex, onFace: boolean): HalfEdge => {
        const he: HalfEdge = {
            id,
            vertex: dest,
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: onFace ? face : null,
            curve: { type: 'line' as const },
        };
        mesh.halfEdges.set(id, he);
        return he;
    };

    /** Wire `ring` of [id, dest] into a face loop + its boundary-twin loop. */
    const wireRing = (verts: Vertex[], prefix: string): HalfEdge[] => {
        const n = verts.length;
        const faceHEs: HalfEdge[] = [];
        const twinHEs: HalfEdge[] = [];
        for (let i = 0; i < n; i++) {
            const from = verts[i];
            const to = verts[(i + 1) % n];
            const he = makeHE(`${prefix}-${from.id}-${to.id}`, to, true);
            const tw = makeHE(`${prefix}-tw-${to.id}-${from.id}`, from, false);
            he.twin = tw;
            tw.twin = he;
            faceHEs.push(he);
            twinHEs.push(tw);
        }
        for (let i = 0; i < n; i++) {
            // Face loop follows ring order; boundary loop runs opposite.
            faceHEs[i].next = faceHEs[(i + 1) % n];
            faceHEs[(i + 1) % n].prev = faceHEs[i];
            twinHEs[(i + 1) % n].next = twinHEs[i];
            twinHEs[i].prev = twinHEs[(i + 1) % n];
        }
        for (let i = 0; i < n; i++) {
            // Outgoing half-edge: the face half leaving verts[i].
            verts[i].halfEdge = faceHEs[i];
        }
        return faceHEs;
    };

    const outerHEs = wireRing([o1, N, o2, o3, o4], 'outer');
    const innerHEs = wireRing([i1, i2, i3, i4, M], 'inner');

    // Root each loop at the face-side half-edge OUTGOING from its
    // waypoint — the half-edge `killVertex` deletes (`h_out`).
    face.outerLoop = outerHEs[1]; // N → o2
    face.innerLoops = [innerHEs[4]]; // M → i1

    // ADR-109 phase 1: a hand-wired mesh writes its stored ring, as every kernel op does.
    writeVertexRingFromThreading(mesh.halfEdges.values());

    return {
        mesh,
        face,
        M,
        N,
        outerCorners: [o1, o2, o3, o4].map((v) => v.position),
        innerCorners: [i1, i2, i3, i4].map((v) => v.position),
    };
}

/** Positions visited by a loop, as comparable strings, order-insensitive. */
function loopPositionSet(loop: HalfEdge[]): Set<string> {
    return new Set(loop.map((h) => `${h.vertex.position.x},${h.vertex.position.y},${h.vertex.position.z}`));
}

describe('killVertex repoints face loop roots', () => {
    it('hand-wired annulus baseline is validator-clean', () => {
        const { mesh } = makeAnnulusWithWaypoints();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('collapsing ring waypoints keeps outer AND inner loop roots live, same-ring, and closed', () => {
        const { mesh, face, M, N, outerCorners, innerCorners } = makeAnnulusWithWaypoints();

        new MergeController(mesh).mergeCollinearEdges();

        // Both waypoints collapsed; each ring lost one vertex and one
        // edge (two half-edges).
        expect(mesh.vertices.has(M.id)).toBe(false);
        expect(mesh.vertices.has(N.id)).toBe(false);
        expect(mesh.vertices.size).toBe(8);
        expect(mesh.halfEdges.size).toBe(16);

        // The roots must reference SURVIVING half-edges…
        expect(face.outerLoop).not.toBeNull();
        expect(mesh.halfEdges.has(face.outerLoop!.id)).toBe(true);
        expect(face.innerLoops).toHaveLength(1);
        expect(mesh.halfEdges.has(face.innerLoops[0].id)).toBe(true);

        // …whose walks CLOSE on their own ring (pre-fix, the dangling
        // inner root's stale `.next` entered the live ring and never
        // returned — the corpus' "revisits half-edge before closing").
        const outer = closedLoop(face.outerLoop!, 16);
        expect(outer, 'outer loop must close').not.toBeNull();
        expect(outer!).toHaveLength(4);
        expect(loopPositionSet(outer!)).toEqual(
            new Set(outerCorners.map((p) => `${p.x},${p.y},${p.z}`)),
        );

        const inner = closedLoop(face.innerLoops[0], 16);
        expect(inner, 'inner loop must close').not.toBeNull();
        expect(inner!).toHaveLength(4);
        expect(loopPositionSet(inner!)).toEqual(
            new Set(innerCorners.map((p) => `${p.x},${p.y},${p.z}`)),
        );

        // Every loop half-edge still belongs to the face.
        for (const h of [...outer!, ...inner!]) {
            expect(h.face).toBe(face);
        }

        // And the mesh as a whole stays validator-clean.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('roots elsewhere on the ring are left untouched', () => {
        const { mesh, face } = makeAnnulusWithWaypoints();

        // Re-root both loops at corner half-edges that survive the kill.
        const outerRoot = face.outerLoop!.next!.next!; // o3 → o4 side
        const innerRoot = face.innerLoops[0].next!.next!; // i2 → i3 side
        face.outerLoop = outerRoot;
        face.innerLoops = [innerRoot];

        new MergeController(mesh).mergeCollinearEdges();

        expect(face.outerLoop).toBe(outerRoot);
        expect(face.innerLoops[0]).toBe(innerRoot);
        expect(closedLoop(outerRoot, 16)).toHaveLength(4);
        expect(closedLoop(innerRoot, 16)).toHaveLength(4);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
