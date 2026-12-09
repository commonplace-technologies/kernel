/**
 * `addOrientedCuboidShell` trips
 * `closeBottomFromNullFaceLoop` when called on a non-empty mesh.
 *
 * Repro: authoring multiple cuboids in the host — each cuboid tool
 * commit → `addOrientedCuboidShell` — throws on the second call, with
 * voids + cuboids already in the scene.
 *
 * This test pins the bug. Currently fails; the fix lands alongside.
 *
 * A second report had the same trigger (Create box → Create box) and a
 * distinct symptom: face normals reversed on both boxes. The
 * symptom no longer reproduces at HEAD: a probe at the bug-build commit
 * showed the kernel paths used by the production tool already
 * produced outward-facing normals on both cuboids, so the half-edge
 * winding was correct at the time of the report. The visual symptom was
 * either fixed incidentally by a later change (most likely
 * the change that ruled quads at construction) or was a misperception of correct
 * geometry on overlapping/coplanar shells. Either way, the
 * orientation-on-second-call assertion below pins the invariant a
 * visual check was checking.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell, addOrientedCuboidShell } from './CuboidBuilder';

function faceNormal(face: Face): Vector3 {
    const start = face.outerLoop!;
    const a = start.vertex.position;
    const b = start.next!.vertex.position;
    const c = start.next!.next!.vertex.position;
    const e1 = new Vector3().subVectors(b, a);
    const e2 = new Vector3().subVectors(c, b);
    return new Vector3().crossVectors(e1, e2).normalize();
}

function faceCentroid(face: Face): Vector3 {
    const centroid = new Vector3();
    let n = 0;
    let h: HalfEdge = face.outerLoop!;
    do {
        centroid.add(h.vertex.position);
        n++;
        h = h.next!;
    } while (h !== face.outerLoop);
    return centroid.divideScalar(n);
}

function expectOutwardNormals(faces: Face[], interior: Vector3): void {
    for (const f of faces) {
        const n = faceNormal(f);
        const c = faceCentroid(f);
        const outward = new Vector3().subVectors(c, interior).normalize();
        expect(
            n.dot(outward),
            `face ${f.id} normal ${n.toArray()} not outward of ${interior.toArray()}`,
        ).toBeGreaterThan(0.5);
    }
}

describe('addCuboidShell — multi-call regression', () => {
    it('two disjoint cubes on the same mesh succeed back-to-back', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        // Second cube far enough away that nothing topologically interacts.
        expect(() => {
            addCuboidShell(m, {
                min: new Vector3(5, 0, 0),
                max: new Vector3(6, 1, 1),
            });
        }).not.toThrow();
        expect(m.faces.size).toBe(12);
        expect(m.vertices.size).toBe(16);
    });

    it('addOrientedCuboidShell second call on non-empty mesh succeeds', () => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(
            m,
            [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(0, 1, 0),
            ],
            1,
        );
        // Second box, fresh corners.
        expect(() => {
            addOrientedCuboidShell(
                m,
                [
                    new Vector3(5, 0, 0),
                    new Vector3(6, 0, 0),
                    new Vector3(6, 1, 0),
                    new Vector3(5, 1, 0),
                ],
                1,
            );
        }).not.toThrow();
        expect(m.faces.size).toBe(12);
    });

    it('two OVERLAPPING cubes: second call must not throw', () => {
        // The repro: the cuboid tool is called with
        // a base rectangle whose footprint overlaps an existing cube
        // (ex: the second cuboid snaps to a vertex on the first cube and
        // extends away). Pre-fix this trips
        // `closeBottomFromNullFaceLoop` because something in the
        // shared coordinate space confuses the wire-closure path.
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(() => {
            addCuboidShell(m, {
                min: new Vector3(0.5, 0, 0),
                max: new Vector3(1.5, 1, 1),
            });
        }).not.toThrow();
    });

    it('two cubes whose base loops touch at one corner: second call must not throw', () => {
        // Edge case: base loops share a vertex position (but use
        // distinct vertex objects). Spatial index doesn't dedup, so
        // the new cube has its own vertex at that position — but the
        // closing-edge wire might pick up half-edges incident at the
        // existing vertex.
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(() => {
            addCuboidShell(m, {
                min: new Vector3(1, 0, 0),
                max: new Vector3(2, 1, 1),
            });
        }).not.toThrow();
    });

    /**
     * The original repro — the cuboid tool calls
     * `addOrientedCuboidShell` with the four corners of the user's drag.
     * If those corners overlap an existing solid's bottom face on the
     * ground plane, the H2 hole-routing in `detectFace` previously
     * tried to punch a hole through the existing solid's surface and
     * left `closeBottomFromNullFaceLoop`'s start half-edge with a
     * pre-assigned face. The fix gates H2 on "enclosing face is a
     * free 2D sketch" — cube 1's bottom isn't (its outer-loop twins
     * are cube 1's side faces), so the punch is skipped and the
     * second cuboid's authoring proceeds normally.
     */
    it('the cuboid tool production path: two overlapping addOrientedCuboidShell calls succeed', () => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(
            m,
            [
                new Vector3(0, 0, 0),
                new Vector3(2, 0, 0),
                new Vector3(2, 2, 0),
                new Vector3(0, 2, 0),
            ],
            2,
        );
        // Second box overlaps the first by half on +X.
        expect(() => {
            addOrientedCuboidShell(
                m,
                [
                    new Vector3(1, 0, 0),
                    new Vector3(3, 0, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(1, 2, 0),
                ],
                2,
            );
        }).not.toThrow();
        // Both cubes authored cleanly — 12 outer faces total (6 per cube).
        // Topology is multi-shell, intersections are handled at compose
        // time by `splitDisjointShells` + `composeAssembly`.
        expect(m.faces.size).toBe(12);
    });
});

// ---------------------------------------------------------------------------
// Face normals reversed on both boxes
//
// It was reported, twice in one afternoon, that creating two boxes in
// sequence reversed face normals on BOTH boxes. The kernel-level repro is
// `addOrientedCuboidShell` invoked twice on the same mesh — the production
// path of the cuboid tool.
//
// These tests pin the orientation invariant at the level the user's
// observation lives: every face on every authored cuboid must have its
// geometric normal pointing outward from that cuboid's interior. The
// existing `addCuboidShell` path is covered by `CuboidBuilder.test.ts`
// (the `disjoint cuboids reversed independently` case); the gap was
// `addOrientedCuboidShell`, the path the production tool actually takes.
// ---------------------------------------------------------------------------

describe('addOrientedCuboidShell — second-call orientation', () => {
    it('two disjoint axis-aligned cuboids: every face on each has an outward normal', () => {
        const mesh = new HalfEdgeMesh();
        const cuboid1 = addOrientedCuboidShell(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(0, 1, 0),
            ],
            1,
        );
        const cuboid2 = addOrientedCuboidShell(
            mesh,
            [
                new Vector3(5, 0, 0),
                new Vector3(6, 0, 0),
                new Vector3(6, 1, 0),
                new Vector3(5, 1, 0),
            ],
            1,
        );

        expect(cuboid1).toHaveLength(6);
        expect(cuboid2).toHaveLength(6);
        expectOutwardNormals(cuboid1, new Vector3(0.5, 0.5, 0.5));
        expectOutwardNormals(cuboid2, new Vector3(5.5, 0.5, 0.5));
    });

    it('two cuboids with negative extrusion (downward) — both still outward', () => {
        // The user's drag may go in either direction; the wire reversal
        // inside `addPolygonPrismShell` should leave outward normals
        // regardless of sign.
        const mesh = new HalfEdgeMesh();
        const cuboid1 = addOrientedCuboidShell(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(0, 1, 0),
            ],
            -1,
        );
        const cuboid2 = addOrientedCuboidShell(
            mesh,
            [
                new Vector3(5, 0, 0),
                new Vector3(6, 0, 0),
                new Vector3(6, 1, 0),
                new Vector3(5, 1, 0),
            ],
            -1,
        );

        expectOutwardNormals(cuboid1, new Vector3(0.5, 0.5, -0.5));
        expectOutwardNormals(cuboid2, new Vector3(5.5, 0.5, -0.5));
    });

    it('two cuboids with mixed extrusion sign — both outward', () => {
        const mesh = new HalfEdgeMesh();
        const up = addOrientedCuboidShell(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(0, 1, 0),
            ],
            1,
        );
        const down = addOrientedCuboidShell(
            mesh,
            [
                new Vector3(5, 0, 0),
                new Vector3(6, 0, 0),
                new Vector3(6, 1, 0),
                new Vector3(5, 1, 0),
            ],
            -1,
        );

        expectOutwardNormals(up, new Vector3(0.5, 0.5, 0.5));
        expectOutwardNormals(down, new Vector3(5.5, 0.5, -0.5));
    });

    it('mesh-wide face count and validator are clean after two cuboids', () => {
        const mesh = new HalfEdgeMesh();
        addOrientedCuboidShell(
            mesh,
            [
                new Vector3(0, 0, 0),
                new Vector3(1, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(0, 1, 0),
            ],
            1,
        );
        addOrientedCuboidShell(
            mesh,
            [
                new Vector3(5, 0, 0),
                new Vector3(6, 0, 0),
                new Vector3(6, 1, 0),
                new Vector3(5, 1, 0),
            ],
            1,
        );

        expect(mesh.faces.size).toBe(12);
        expect(mesh.vertices.size).toBe(16);
        expect(mesh.halfEdges.size).toBe(48);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('three cuboids in a row — every face on every cuboid is outward', () => {
        // Stress: more than two, in case the symptom only appears past the
        // second call or with intermediate state shifts.
        const mesh = new HalfEdgeMesh();
        const cuboids = [0, 5, 10].map((x) =>
            addOrientedCuboidShell(
                mesh,
                [
                    new Vector3(x, 0, 0),
                    new Vector3(x + 1, 0, 0),
                    new Vector3(x + 1, 1, 0),
                    new Vector3(x, 1, 0),
                ],
                1,
            ),
        );

        expectOutwardNormals(cuboids[0], new Vector3(0.5, 0.5, 0.5));
        expectOutwardNormals(cuboids[1], new Vector3(5.5, 0.5, 0.5));
        expectOutwardNormals(cuboids[2], new Vector3(10.5, 0.5, 0.5));
        expect(mesh.faces.size).toBe(18);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
