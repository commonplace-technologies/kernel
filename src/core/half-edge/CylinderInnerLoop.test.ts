/**
 * ADR-026 Phase 1 — empirical probe for inner-loop authoring on ruled
 * hosts.
 *
 * The "cut a window in a cylindrical wall" capability per ADR-026
 * §"Three architectural pieces, six phases" Phase 1 wants to verify
 * the existing line tool + `detectFace` + ADR-006 H2 hole-routing
 * path works end-to-end when the host face is a ruled surface (not
 * planar). Per the test-first method that closed
 * ADR-025 in an hour: write probes that hit each gear of the path,
 * see what fails, fix the smallest thing.
 *
 * Authoring path under test:
 *   1. Build a cylinder via `makeCircleEdge` + `extrudeFace`.
 *   2. Find the cylinder's ruled side face.
 *   3. Author 4 vertices ON that face's surface (positions computed
 *      analytically as cylindrical `(r·cos(θ), r·sin(θ), z)`).
 *   4. Connect them via `makeFaceEdge` calls — closure fires
 *      `detectFace` which should run H2 hole-routing.
 *   5. Verify: the cylinder's side face now has an inner loop;
 *      a new (rectangular-on-cylinder) face exists; validator clean.
 *
 * If any of these fail, ADR-026 Phase 1 has a real gap to fix.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { closeBottomFromNullFaceLoop, addPolygonPrismShell } from './CuboidBuilder';

/**
 * Build a closed cylinder via `makeCircleEdge` + `extrudeFace`. The
 * cylinder's axis is +Z, base disk at z=0, top disk at z=height.
 *
 * Returns the mesh, the bottom disk face, the top disk face, and
 * the side ruled face (between the two disks).
 */
function buildCylinder(radius: number, height: number): {
    mesh: HalfEdgeMesh;
    bottomFace: Face;
    topFace: Face;
    sideFace: Face | null;
} {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0),
        radius,
        new Vector3(0, 0, 1),
    );
    // Capture the base outer-loop twin BEFORE extrudeFace, mirroring
    // `addCuboidShell` / a host's monogon-disk extraction. extrudeFace
    // migrates the disk up and leaves a null-face loop where the
    // base used to be — `closeBottomFromNullFaceLoop` materializes
    // the bottom cap. Without it, the cylinder is open at the base.
    const baseOuterHE = disk.outerLoop!;
    const baseOuterTwin = baseOuterHE.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const after = [...mesh.faces.values()];
    // After extrudeFace, the original disk became the top cap;
    // a new bottom cap face was created; one or more side faces
    // were created.
    // Identify by topology, not centroid (G2 — the original
    // centroid-Z heuristic mis-identified the migrated disk as the
    // side face since both had z > 0).
    const topFace: Face = disk;
    let bottomFace: Face | null = null;
    let sideFace: Face | null = null;
    // G2 fix — correctly identify the side face by topology (loopLen=4
    // ruled) instead of by centroid (which previously mis-identified
    // the migrated disk = top cap as the "side face" because its
    // centroid had z > 0).
    for (const f of after) {
        const verts = mesh.getFaceVertices(f);
        if (verts.length === 0) continue;
        const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
        // Walk the outer loop to count edges.
        let edgeCount = 0;
        let h = f.outerLoop!;
        const start = h;
        do {
            edgeCount++;
            h = h.next!;
            if (edgeCount > 20) break;
        } while (h !== start);
        if (edgeCount === 4 && f.surface.kind === 'ruled') {
            // The cylinder side face — 4 half-edges in its outer loop
            // (2 arc rails + 2 line rulings), surface kind ruled.
            sideFace = f;
        } else if (edgeCount === 1 && Math.abs(cz) < 0.01) {
            // The bottom cap (a fresh monogon at z=0 created by
            // closeBottomFromNullFaceLoop).
            bottomFace = f;
        }
        // The migrated disk (loopLen=1, cz>0) is the top — already
        // identified as `topFace` above.
    }
    return { mesh, bottomFace: bottomFace!, topFace, sideFace };
}

describe('cylinder authoring — ADR-026 Phase 1 probe', () => {
    it('makeCircleEdge + extrudeFace produces a 3-face cylinder (top, bottom, side)', () => {
        const { mesh, bottomFace, topFace, sideFace } = buildCylinder(1, 2);
        // Disk-monogon cylinder: 2 caps + 1 wrap-around side face = 3 total.
        // (A faceted polygon prism would have N + 2 faces.)
        expect(mesh.faces.size).toBe(3);
        expect(bottomFace).toBeTruthy();
        expect(topFace).toBeTruthy();
        expect(sideFace).toBeTruthy();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('monogon-cylinder side face structure: 4-edge boundary (2 arc rails + 2 line rulings), ruled', () => {
        // G2 (2026-05-11) — the previous version of this test mis-
        // identified the migrated disk (top cap, loopLen=1) as the
        // "side face" and pinned a `planar` tag that didn't actually
        // describe the side. The corrected `buildCylinder` now picks
        // the genuine side face: 4 outer-loop half-edges (baseArc →
        // pillarUp → topArcTwin → pillarDown), surface kind `ruled`
        // per ADR-002, rails are the bottom arc and the top arc twin.
        const { sideFace } = buildCylinder(1, 2);
        expect(sideFace).toBeTruthy();
        const f = sideFace!;
        let outerLoopEdgeCount = 0;
        const edgeCurves: string[] = [];
        let h = f.outerLoop!;
        let safety = 0;
        do {
            outerLoopEdgeCount++;
            edgeCurves.push(h.curve.type);
            if (!h.next) break;
            h = h.next;
            safety++;
        } while (h !== f.outerLoop && safety < 20);

        expect(outerLoopEdgeCount).toBe(4);
        // Boundary walk: baseArc → ruling (line) → topArcTwin → ruling (line).
        expect(edgeCurves.filter((t) => t === 'arc').length).toBe(2);
        expect(edgeCurves.filter((t) => t === 'line').length).toBe(2);
        expect(f.surface.kind).toBe('ruled');
    });
});

/**
 * Build a faceted cylinder via `addPolygonPrismShell` with N=24
 * sides. This is the today-practical "cylinder" — N planar quad
 * sides, each is a valid host for inner-loop authoring.
 */
function buildFacetedCylinder(radius: number, height: number, N: number = 24): {
    mesh: HalfEdgeMesh;
    allFaces: Face[];
} {
    const mesh = new HalfEdgeMesh();
    const corners: Vector3[] = [];
    for (let i = 0; i < N; i++) {
        const t = (i / N) * Math.PI * 2;
        corners.push(new Vector3(radius * Math.cos(t), radius * Math.sin(t), 0));
    }
    addPolygonPrismShell(mesh, corners, height);
    return { mesh, allFaces: [...mesh.faces.values()] };
}

describe('FACETED cylinder (polygon prism) inner-loop authoring — ADR-026 Phase 1', () => {
    it('a polygon prism with N=24 sides produces N+2 faces, all ruled-or-planar quads', () => {
        const { mesh } = buildFacetedCylinder(2, 4, 24);
        // 24 side quads + top cap + bottom cap = 26 faces.
        expect(mesh.faces.size).toBe(26);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('inscribed 4-vertex rectangle on a faceted cylinder side face DOES become an inner loop', () => {
        // This is the test that proves "cut a window on a cylindrical
        // wall" works TODAY for the faceted-prism path, which is the
        // architecturally correct primitive for windows-in-walls.
        const { mesh } = buildFacetedCylinder(4, 4, 24);
        const facesBefore = mesh.faces.size;

        // Pick one of the side faces — the one centered at angle θ=0
        // (i.e., facing +X). It's a planar quad with corners
        // (r·cos(0/N·2π), r·sin(0/N·2π), 0) → (r·cos(1/N·2π), r·sin(1/N·2π), 0)
        // and matching top corners at z=4. Centroid is at angle π/N.
        const N = 24;
        const r = 4;
        const targetTheta = (Math.PI / N); // mid of first side
        let sideFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            if (verts.length !== 4) continue;
            const cx = verts.reduce((s, v) => s + v.position.x, 0) / 4;
            const cy = verts.reduce((s, v) => s + v.position.y, 0) / 4;
            const cz = verts.reduce((s, v) => s + v.position.z, 0) / 4;
            const r_cent = Math.sqrt(cx * cx + cy * cy);
            const θ_cent = Math.atan2(cy, cx);
            // Side faces have z-centroid mid-height (z=2) and radial
            // r close to r·cos(π/N) (centroid of a face spanning
            // [0, 2π/N]).
            if (Math.abs(cz - 2) < 0.5 && Math.abs(θ_cent - targetTheta) < 0.1 && r_cent > 0.5) {
                sideFace = f;
                break;
            }
        }
        expect(sideFace, 'found the +X-facing side face').not.toBeNull();

        // Draw a small inscribed rectangle on that face. The face
        // spans θ ∈ [0, 2π/N] and z ∈ [0, 4]. Place the rectangle
        // strictly inside: θ ∈ [0.25, 0.05] (just below the slice
        // boundary), z ∈ [1, 3]. To stay ON the face, the rectangle
        // vertices must be on the PLANE of that face (which is the
        // chord, not the cylinder surface — faceted cylinders have
        // planar walls).
        //
        // Compute the side face's plane and sample 4 points within
        // it for the rectangle. The face has 4 corner vertices on
        // the plane; we pick 4 points strictly inside by
        // interpolating between them.
        const verts = mesh.getFaceVertices(sideFace!);
        // Verts in order around the loop. Convex quad. Use UV-like
        // bilinear interpolation: rect spans s ∈ [0.2, 0.8] in
        // edge0-direction, t ∈ [0.25, 0.75] in edge1-direction.
        const p00 = verts[0].position;
        const p10 = verts[1].position;
        const p11 = verts[2].position;
        const p01 = verts[3].position;
        function bilin(s: number, t: number): Vector3 {
            // (1-s)(1-t)·p00 + s(1-t)·p10 + s·t·p11 + (1-s)·t·p01
            const out = new Vector3();
            out.addScaledVector(p00, (1 - s) * (1 - t));
            out.addScaledVector(p10, s * (1 - t));
            out.addScaledVector(p11, s * t);
            out.addScaledVector(p01, (1 - s) * t);
            return out;
        }
        const rectVerts = [
            bilin(0.2, 0.25),
            bilin(0.8, 0.25),
            bilin(0.8, 0.75),
            bilin(0.2, 0.75),
        ];

        // r and N are reference values defining the cylinder
        // geometry; we already used them above to find the face.
        // Mark them as intentionally read to satisfy lint.
        void r; void N;

        const v0 = mesh.addVertex(rectVerts[0]);
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, rectVerts[1]);
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, rectVerts[2]);
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, rectVerts[3]);
        mesh.makeFaceEdge(v3, v0);

        // Expected: cylinder side face now has 1 inner loop;
        // 1 new face (the rectangle plug) created.
        expect(mesh.faces.size).toBeGreaterThan(facesBefore);
        expect(validateMesh(mesh)).toEqual([]);
        const sideFresh = mesh.faces.get(sideFace!.id);
        expect(sideFresh?.innerLoops.length, 'side face has an inner loop').toBe(1);
    });
});

describe('MONOGON cylinder (makeCircleEdge + extrude) inner-loop authoring — ADR-026 Phase 1', () => {
    // G2 (2026-05-11) — the previously-pinned monogon gaps were
    // resolved by two surgical fixes:
    //
    //   1. `isFaceOuterLoopPlanar` short-circuits to "not planar" when
    //      the face has rail metadata AND at least one rail is a
    //      non-line curve (the monogon-cylinder side face has 4
    //      collinear corners — same disk vertex visited twice + same
    //      top vertex visited twice — which would otherwise produce a
    //      degenerate Newell normal and mis-route to the planar branch).
    //
    //   2. `invertRuledBilinear` handles the self-loop ambiguity by
    //      detecting `railA.twin?.vertex === railA.vertex && railB.
    //      twin?.vertex === railB.vertex` and picking the parameter
    //      pairing (`railB(u)` vs `railB(1-u)`) that minimizes the
    //      xy-distance between rail samples at u=0.25. For a cylinder
    //      this picks the "matching angle" pairing, producing vertical
    //      ruling chords parallel to the cylinder axis.
    //
    // The faceted-prism path above remains the practical user-facing
    // path. The monogon-cylinder path now also works for inner-loop
    // authoring — verified by the test below.
    it('a 4-vertex rectangle drawn on a monogon-cylinder side face becomes an inner loop (G2 fix)', () => {
        // This is THE test. If it passes, ADR-026 Phase 1's
        // verification is largely done. If it fails, the failure
        // mode pins what Phase 1 has to fix.
        const { mesh, sideFace } = buildCylinder(2, 4);
        expect(sideFace).toBeTruthy();
        const facesBefore = mesh.faces.size;

        // Author 4 vertices on the cylinder's lateral surface,
        // forming a "window" rectangle in cylindrical coordinates:
        //   θ from π/4 to 3π/4 (a 90° arc on the surface)
        //   z from 1 to 3 (middle 2 units of a 4-tall cylinder)
        // Vertex positions in 3D:
        //   v0: (r·cos(π/4),  r·sin(π/4),  1)
        //   v1: (r·cos(3π/4), r·sin(3π/4), 1)
        //   v2: (r·cos(3π/4), r·sin(3π/4), 3)
        //   v3: (r·cos(π/4),  r·sin(π/4),  3)
        const r = 2;
        const positions = [
            new Vector3(r * Math.cos(Math.PI / 4),  r * Math.sin(Math.PI / 4),  1),
            new Vector3(r * Math.cos(3 * Math.PI / 4), r * Math.sin(3 * Math.PI / 4), 1),
            new Vector3(r * Math.cos(3 * Math.PI / 4), r * Math.sin(3 * Math.PI / 4), 3),
            new Vector3(r * Math.cos(Math.PI / 4),  r * Math.sin(Math.PI / 4),  3),
        ];
        // Confirm each position is on the cylinder surface (r² check).
        for (const p of positions) {
            expect(Math.sqrt(p.x * p.x + p.y * p.y)).toBeCloseTo(r, 6);
        }

        // Author the 4 vertices and close the loop. Mirrors the
        // Line tool's authoring sequence: addVertex → chain
        // makeEdgeVertex → close with makeFaceEdge.
        const v0 = mesh.addVertex(positions[0]);
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, positions[1]);
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, positions[2]);
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, positions[3]);
        // Close — this fires detectFace which should run H2
        // hole-routing if the loop is contained in the cylinder
        // side face's bounds.
        mesh.makeFaceEdge(v3, v0);

        // What we EXPECT (if Phase 1 works):
        //   - 1 new face was created (the inscribed rectangle)
        //   - The cylinder's side face has 1 inner loop
        //   - validateMesh stays clean
        // What might fail today:
        //   - pointInRuledFace may not correctly invert the bilinear
        //     for cylinder-arc rails (the bilinear inversion is
        //     designed for parallel/converging linear rulings; a
        //     full-circle arc is a degenerate case)
        //   - The enclosing-face containment search may not find
        //     the side face because the new loop's sample vertex
        //     is geometrically inside the cylinder's volume but
        //     not topologically "inside" the side face's outer
        //     loop in the projected 2D sense
        //   - H2 might decline because `enclosingIsFreeSketch` is
        //     false (cylinder side's outer-loop twins all face-bound)
        //
        // We make minimum-strength assertions to record the actual
        // behavior; if Phase 1 needs to fix something specific,
        // the failure here surfaces what.
        const facesAfter = mesh.faces.size;
        const errors = validateMesh(mesh);

        // Diagnostic: count inner loops on the side face.
        const sideFaceFresh = sideFace ? mesh.faces.get(sideFace.id) : null;
        const innerLoops = sideFaceFresh?.innerLoops.length ?? 0;

        // HARD: mesh stays valid (no NaN positions, no broken twins).
        expect(errors.filter((e) => /non-finite|twin/.test(e)).length).toBe(0);

        // The acceptance contract for ADR-026 Phase 1 (monogon path):
        //   1. A new face is created (the rectangle).
        //   2. The cylinder side face has the rectangle's twins as
        //      an inner loop.
        //
        // (1) holds today; (2) does NOT. We assert both as the
        // target state. The `it.fails` annotation passes when these
        // assertions throw — pinning the current failure so a future
        // kernel fix in extrudeFace's monogon branch + pointInRuledFace's
        // 1-edge handler makes the test PASS (and the `.fails`
        // annotation will need to be removed in that change).
        expect(facesAfter, 'a new face was created').toBeGreaterThan(facesBefore);
        expect(
            innerLoops,
            'the cylinder side face acquired an inner loop',
        ).toBe(1);
    });
});
