/**
 * ADR-025 Phase 1 — empirical baseline for non-convex face detection.
 *
 * The limitations list has long carried "Star geometry (non-convex) face detection
 * has known issues" as a Known Limitation. This test suite probes the
 * specific non-convex shapes a user might author with the Line tool to
 * find which ones actually fail today.
 *
 * The cases (drawn CCW from above, in the XY plane at z=0):
 *
 *   A. Convex hexagon — control case; should always work.
 *   B. L-shape (6 vertices, 1 concave corner).
 *   C. U-shape (8 vertices, 2 concave corners).
 *   D. 5-pointed star (10 vertices, 5 concave corners; non-convex but
 *      simple, no self-intersection).
 *   E. Plus-sign (12 vertices, 4 concave corners).
 *
 * Each is built with `addVertex` + `makeEdgeVertex` chain + `makeFaceEdge`
 * to close — exactly what the Line tool does. After close, we assert:
 *   1. Exactly one face was created.
 *   2. The face's outer-loop walks all the wire vertices in order.
 *   3. The face's `validateMesh` reports no errors.
 *
 * If a case fails, the failure shape pins what ADR-025 Phase 1 needs
 * to fix. If they all pass, the "known issue" is somewhere else (e.g.,
 * non-convex INTERACTING with hole routing or a cluttered mesh).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';

/**
 * Build a polygon by chaining `makeEdgeVertex` from a seed vertex, then
 * closing with `makeFaceEdge`. Mirrors the Line tool's authoring path.
 * Returns the mesh + the seed vertex.
 */
function buildPolygon(positions: Vector3[]): { mesh: HalfEdgeMesh; vertices: Vertex[] } {
    expect(positions.length).toBeGreaterThanOrEqual(3);
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(positions[0].clone());
    const verts: Vertex[] = [v0];
    let prev = v0;
    for (let i = 1; i < positions.length; i++) {
        const { vertex } = mesh.makeEdgeVertex(prev, positions[i].clone());
        verts.push(vertex);
        prev = vertex;
    }
    // Close the loop — this is the gesture that fires `detectFace`.
    mesh.makeFaceEdge(prev, v0);
    return { mesh, vertices: verts };
}

function expectSinglePolygonFace(
    mesh: HalfEdgeMesh,
    vertices: Vertex[],
    label: string,
): void {
    expect(mesh.faces.size, `${label}: expected exactly one face`).toBe(1);
    const face = [...mesh.faces.values()][0];
    expect(face.outerLoop, `${label}: face has null outerLoop`).not.toBeNull();
    // Walk the outer loop and confirm it traverses every vertex exactly
    // once in the expected CCW order. The starting half-edge can be any
    // edge on the loop; we rotate `vertices` until it matches.
    const loopVerts: Vertex[] = [];
    let h = face.outerLoop!;
    let safety = 0;
    do {
        loopVerts.push(h.vertex);
        if (!h.next) break;
        h = h.next;
        safety++;
    } while (h !== face.outerLoop && safety < 1000);
    expect(loopVerts.length, `${label}: outer loop has wrong length`).toBe(vertices.length);
    // The loop's vertex sequence is `vertices` rotated by some k.
    // Find any rotation that matches.
    const sequence = vertices.slice();
    let matched = false;
    for (let k = 0; k < sequence.length; k++) {
        const rotated = sequence.slice(k).concat(sequence.slice(0, k));
        if (rotated.every((v, i) => v === loopVerts[i])) {
            matched = true;
            break;
        }
    }
    expect(matched, `${label}: outer loop's vertex sequence doesn't match the wire's CCW order`).toBe(true);

    // No validator complaints.
    expect(validateMesh(mesh), `${label}: validateMesh reported errors`).toEqual([]);
}

describe('detectFace — non-convex simple polygons', () => {
    it('A. convex hexagon (control case)', () => {
        const positions: Vector3[] = [];
        for (let i = 0; i < 6; i++) {
            const t = (i / 6) * Math.PI * 2;
            positions.push(new Vector3(Math.cos(t), Math.sin(t), 0));
        }
        const { mesh, vertices } = buildPolygon(positions);
        expectSinglePolygonFace(mesh, vertices, 'convex hexagon');
    });

    it('B. L-shape (6 vertices, 1 concave corner)', () => {
        // Drawn CCW from below-left:
        //   (0,0) → (2,0) → (2,1) → (1,1) → (1,2) → (0,2) → close
        const positions = [
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 1, 0),
            new Vector3(1, 1, 0),
            new Vector3(1, 2, 0),
            new Vector3(0, 2, 0),
        ];
        const { mesh, vertices } = buildPolygon(positions);
        expectSinglePolygonFace(mesh, vertices, 'L-shape');
    });

    it('C. U-shape (8 vertices, 2 concave corners)', () => {
        // Drawn CCW:
        //   outer rectangle 3 wide × 2 tall, with a 1×1 inset on the top-middle.
        const positions = [
            new Vector3(0, 0, 0),
            new Vector3(3, 0, 0),
            new Vector3(3, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(2, 1, 0),
            new Vector3(1, 1, 0),
            new Vector3(1, 2, 0),
            new Vector3(0, 2, 0),
        ];
        const { mesh, vertices } = buildPolygon(positions);
        expectSinglePolygonFace(mesh, vertices, 'U-shape');
    });

    it('D. 5-pointed star (10 vertices, 5 concave corners)', () => {
        // Alternating outer (radius 1) and inner (radius 0.4) points,
        // CCW from the top point.
        const N = 5;
        const rOut = 1.0;
        const rIn = 0.4;
        const positions: Vector3[] = [];
        for (let i = 0; i < 2 * N; i++) {
            const r = i % 2 === 0 ? rOut : rIn;
            const t = (i / (2 * N)) * Math.PI * 2 + Math.PI / 2; // start at top
            positions.push(new Vector3(r * Math.cos(t), r * Math.sin(t), 0));
        }
        const { mesh, vertices } = buildPolygon(positions);
        expectSinglePolygonFace(mesh, vertices, '5-pointed star');
    });

    it('E. plus-sign (12 vertices, 4 concave corners)', () => {
        // CCW: a 3×3 cross shape — 1×1 squares on each side + 1×1 center.
        // Vertex coords on a 3×3 grid: starting at (1,0), CCW:
        const positions = [
            new Vector3(1, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 1, 0),
            new Vector3(3, 1, 0),
            new Vector3(3, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(2, 3, 0),
            new Vector3(1, 3, 0),
            new Vector3(1, 2, 0),
            new Vector3(0, 2, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 1, 0),
        ];
        const { mesh, vertices } = buildPolygon(positions);
        expectSinglePolygonFace(mesh, vertices, 'plus-sign');
    });
});

describe('detectFace — non-convex INTERACTIONS (the actual gap?)', () => {
    it('F. L-shape with an interior hole drawn AFTER the L closes', () => {
        // Step 1: L-shape outer loop closes → one face.
        // Step 2: draw a small rectangle wholly inside the L → ADR-006 H2
        //         hole-routing should split the L into an annulus + plug.
        const lPositions = [
            new Vector3(0, 0, 0),
            new Vector3(4, 0, 0),
            new Vector3(4, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(2, 4, 0),
            new Vector3(0, 4, 0),
        ];
        const { mesh } = buildPolygon(lPositions);
        // After the L is built, draw a 1×1 hole inside the lower arm.
        const h0 = mesh.addVertex(new Vector3(1, 0.5, 0));
        const { vertex: h1 } = mesh.makeEdgeVertex(h0, new Vector3(1.5, 0.5, 0));
        const { vertex: h2 } = mesh.makeEdgeVertex(h1, new Vector3(1.5, 1.5, 0));
        const { vertex: h3 } = mesh.makeEdgeVertex(h2, new Vector3(1, 1.5, 0));
        mesh.makeFaceEdge(h3, h0);

        // Expect: two faces (annulus + plug). Validator clean.
        expect(mesh.faces.size, 'L+hole: expected 2 faces (annulus + plug)').toBe(2);
        expect(validateMesh(mesh), 'L+hole: validator clean').toEqual([]);
        // The L (annulus) should have one inner loop; the plug has none.
        const faces = [...mesh.faces.values()];
        const withHole = faces.filter((f) => f.innerLoops.length > 0);
        expect(withHole.length, 'L+hole: exactly one face has an inner loop').toBe(1);
    });

    it('G. star drawn on top of an existing convex face (split)', () => {
        // Step 1: convex hexagon face.
        // Step 2: a smaller star drawn entirely inside it → H2 path.
        const hexPositions: Vector3[] = [];
        for (let i = 0; i < 6; i++) {
            const t = (i / 6) * Math.PI * 2;
            hexPositions.push(new Vector3(2 * Math.cos(t), 2 * Math.sin(t), 0));
        }
        const { mesh } = buildPolygon(hexPositions);
        // Star inside (radius 0.7 outer, 0.3 inner).
        const N = 5;
        const starPositions: Vector3[] = [];
        for (let i = 0; i < 2 * N; i++) {
            const r = i % 2 === 0 ? 0.7 : 0.3;
            const t = (i / (2 * N)) * Math.PI * 2 + Math.PI / 2;
            starPositions.push(new Vector3(r * Math.cos(t), r * Math.sin(t), 0));
        }
        const sv0 = mesh.addVertex(starPositions[0].clone());
        let prev = sv0;
        for (let i = 1; i < starPositions.length; i++) {
            const { vertex } = mesh.makeEdgeVertex(prev, starPositions[i].clone());
            prev = vertex;
        }
        mesh.makeFaceEdge(prev, sv0);

        expect(mesh.faces.size, 'hex+star: expected 2 faces (annulus + star plug)').toBe(2);
        expect(validateMesh(mesh), 'hex+star: validator clean').toEqual([]);
    });

    it('Z-bowtie. Self-intersecting boundary produces zero faces today (current contract)', () => {
        // A bowtie's boundary CROSSES itself — not a simple polygon,
        // so there's no well-defined inside/outside. Per ADR-025
        // §"Deferred", proper handling needs Sutherland-Hodgman /
        // Weiler-Atherton self-intersection detection. Today's
        // contract: detectFace's degenerate-area + outer-boundary
        // checks reject the resulting cycle, leaving zero faces.
        //
        //   (0,0) ───── (1,1)
        //         ╲   ╱
        //          ╲ ╱
        //           ╳   ← crossing — segments (0,0)-(1,1) and (1,0)-(0,1)
        //          ╱ ╲
        //         ╱   ╲
        //   (1,0) ───── (0,1)
        //
        // Wire vertex sequence A→B→C→D where A=(0,0), B=(1,1),
        // C=(1,0), D=(0,1) crosses A-B with C-D.
        //
        // Pinning the zero-faces outcome is intentional — when a
        // future ADR introduces self-intersection auto-split, this
        // test will need to update to assert the new behavior
        // (likely two triangles), forcing the maintainer to confirm
        // the change is what they intended.
        const positions = [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0),
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
        ];
        const { mesh } = buildPolygon(positions);
        expect(mesh.faces.size, 'bowtie: detectFace rejects the self-intersecting cycle').toBe(0);
        expect(validateMesh(mesh), 'bowtie: mesh remains valid (just no faces)').toEqual([]);
    });

    it('I. L-shape drawn on the top face of a 3D cuboid (most realistic Line-tool case)', () => {
        // The most common authoring scenario: user has a box, hovers
        // its top face, draws an L-shape inside it. This invokes H2
        // hole-routing on the cuboid's top face — a non-convex inner
        // loop on a free 2D sketch face is the case ADR-006 H2 was
        // designed for.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(4, 4, 1),
        });
        const facesBefore = mesh.faces.size; // 6
        expect(facesBefore).toBe(6);

        // Find the top face (max-Z centroid).
        let topFace: Face | null = null;
        let bestZ = -Infinity;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
            if (cz > bestZ) { bestZ = cz; topFace = f; }
        }
        expect(topFace, 'top face found').not.toBeNull();

        // Draw an L-shape inside the top face. Coordinates at z=1.
        const lPos = [
            new Vector3(0.5, 0.5, 1),
            new Vector3(2.5, 0.5, 1),
            new Vector3(2.5, 1.5, 1),
            new Vector3(1.5, 1.5, 1),
            new Vector3(1.5, 2.5, 1),
            new Vector3(0.5, 2.5, 1),
        ];
        const lv0 = mesh.addVertex(lPos[0].clone());
        let prev = lv0;
        for (let i = 1; i < lPos.length; i++) {
            const { vertex } = mesh.makeEdgeVertex(prev, lPos[i].clone());
            prev = vertex;
        }
        // Close — this triggers detectFace + H2 hole-routing.
        mesh.makeFaceEdge(prev, lv0);

        // Cuboid had 6 faces; H2 should have added one more (the L plug
        // inside the top face's outer loop, with the top now an annulus
        // having the L as an inner loop). Validator must stay green.
        expect(mesh.faces.size, 'expected 7 faces (6 cuboid + 1 L plug)').toBe(7);
        expect(validateMesh(mesh), 'validator clean after non-convex inscribed loop').toEqual([]);

        // The top face now has one inner loop (the L's twins).
        const refreshedTop = topFace ? mesh.faces.get(topFace.id) : null;
        if (refreshedTop) {
            expect(
                refreshedTop.innerLoops.length,
                'top face has the L as an inner loop',
            ).toBe(1);
        }
    });

    it('H. L-shape sharing an edge with a coplanar neighbor face', () => {
        // Author a square first; then build an L-shape whose left edge
        // shares the square's right edge by reusing the square's two
        // existing right-edge vertices. This pins the contract that
        // adjacent coplanar non-convex faces share edges via shared
        // vertices (the Line-tool snap-to-existing-vertex behavior).
        //
        // The test mirrors what the Line tool does: when the user clicks
        // on an existing vertex, the next edge attaches via
        // `makeFaceEdge(prev, existingTarget)` (no new vertex created);
        // when the user clicks on empty space, `makeEdgeVertex` adds a
        // fresh vertex.
        const squarePos = [
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 2, 0),
            new Vector3(0, 2, 0),
        ];
        const { mesh, vertices: squareVerts } = buildPolygon(squarePos);
        const square_BR = squareVerts[1]; // (2, 0, 0)
        const square_TR = squareVerts[2]; // (2, 2, 0)

        // L-shape's left edge is the square's right edge. Start at the
        // square's existing BR vertex, draw new vertices for the L's
        // other corners, then close by attaching back to the square's
        // existing TR vertex.
        const newPositions = [
            new Vector3(4, 0, 0),
            new Vector3(4, 1, 0),
            new Vector3(3, 1, 0),
            new Vector3(3, 2, 0),
        ];
        let prev = square_BR;
        for (const pos of newPositions) {
            const { vertex } = mesh.makeEdgeVertex(prev, pos.clone());
            prev = vertex;
        }
        // Close: connect the last new vertex back to the square's TR
        // (existing vertex), then back to BR via makeFaceEdge.
        mesh.makeFaceEdge(prev, square_TR);
        // The shared edge BR↔TR already exists from the square. The
        // L's loop closes implicitly because the BR→...→TR walk plus
        // the existing TR→BR edge of the square form a closed cycle
        // for the L's outer boundary. detectFace fired on the
        // `makeFaceEdge` above; verify the topology landed.

        expect(mesh.faces.size, 'shared-edge L+square: expected 2 faces').toBe(2);
        expect(validateMesh(mesh), 'shared-edge L+square: validator clean').toEqual([]);
    });
});
