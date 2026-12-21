/**
 * Non-convex face detection tests.
 *
 * These reproduce the "star bug": drawing a non-convex simple polygon
 * (pentagram, hexagram) with the Line tool produces a mosaic of
 * smaller faces instead of a single face for the whole boundary.
 *
 * The tool-level call sequence is:
 *   addVertex(p0)
 *   makeEdgeVertex(prev, p1) ... makeEdgeVertex(prev, p_{n-1})
 *   makeFaceEdge(p_{n-1}, p0)   // closes the loop
 *
 * When the final edge closes the loop, `detectFace` walks the
 * next-pointer cycle from the new half-edge and should produce
 * exactly ONE face containing all n vertices.
 *
 * Known bug: on concave polygons the angular sort in
 * `sortEdgesAtVertex` plus outer-boundary rejection heuristics in
 * `detectFace` misclassify the boundary loop at reflex vertices,
 * yielding multiple small faces (or no faces at all on some configs).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

/**
 * Build a star polygon's vertex positions.
 * `points` tips with alternating inner/outer radii, CCW in XY plane.
 * Even indices are outer tips, odd indices are inner valleys.
 */
function starPositions(points: number, outerR: number, innerR: number): Vector3[] {
    const n = points * 2;
    const positions: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const angle = (i / n) * Math.PI * 2 - Math.PI / 2; // start at top
        const r = (i % 2 === 0) ? outerR : innerR;
        positions.push(new Vector3(Math.cos(angle) * r, Math.sin(angle) * r, 0));
    }
    return positions;
}

/**
 * Minimal star build (pure kernel): one makeEdgeVertex per segment,
 * then a closing makeFaceEdge. This is the minimum call pattern.
 */
function buildStarKernelOnly(points: number, outerR: number, innerR: number) {
    const mesh = new HalfEdgeMesh();
    const positions = starPositions(points, outerR, innerR);

    const v0 = mesh.addVertex(positions[0]);
    const verts = [v0];
    let prev = v0;
    for (let i = 1; i < positions.length; i++) {
        const { vertex } = mesh.makeEdgeVertex(prev, positions[i]);
        verts.push(vertex);
        prev = vertex;
    }
    mesh.makeFaceEdge(prev, v0);
    return { mesh, verts };
}

/**
 * Star build via the line tool's exact call pattern:
 *   for each segment:
 *     splitEdgesBySegment(start.pos, end.pos)  // always, even if empty
 *     chain of makeFaceEdge through the returned intersection vertices
 *
 * This mirrors the line tool and exercises any side
 * effects of splitEdgesBySegment that the pure-kernel test skips.
 */
function buildStarLineToolPath(points: number, outerR: number, innerR: number) {
    const mesh = new HalfEdgeMesh();
    const positions = starPositions(points, outerR, innerR);

    // Create the first vertex in "free space".
    const v0 = mesh.addVertex(positions[0]);
    let prevVertex = v0;

    for (let i = 1; i < positions.length; i++) {
        const target = positions[i];

        // Find-or-create the end vertex.
        let endVertex = mesh.findVertexAt(target);
        if (!endVertex) {
            endVertex = mesh.addVertex(target);
        }

        if (prevVertex.id === endVertex.id) continue;

        // Split any crossing edges (the line tool calls this unconditionally).
        const intersectionVertices = mesh.splitEdgesBySegment(prevVertex.position, endVertex.position);

        // Chain makeFaceEdge through: prev → intersections → end.
        const pointsToConnect = [prevVertex, ...intersectionVertices, endVertex];
        let lastV = pointsToConnect[0];
        for (let j = 1; j < pointsToConnect.length; j++) {
            const nextV = pointsToConnect[j];
            if (lastV.id !== nextV.id) {
                mesh.makeFaceEdge(lastV, nextV);
                lastV = nextV;
            }
        }

        prevVertex = endVertex;
    }

    // Close back to v0 (the line tool would do this via an endpoint-type
    // snap on the starting vertex).
    if (prevVertex.id !== v0.id) {
        const intersectionVertices = mesh.splitEdgesBySegment(prevVertex.position, v0.position);
        const pointsToConnect = [prevVertex, ...intersectionVertices, v0];
        let lastV = pointsToConnect[0];
        for (let j = 1; j < pointsToConnect.length; j++) {
            const nextV = pointsToConnect[j];
            if (lastV.id !== nextV.id) {
                mesh.makeFaceEdge(lastV, nextV);
                lastV = nextV;
            }
        }
    }

    return { mesh };
}

describe('non-convex face detection (star bug)', () => {
    it('5-pointed pentagram forms a single face', () => {
        const { mesh } = buildStarKernelOnly(5, 1.0, 0.4);

        expect(mesh.vertices.size).toBe(10);

        // The interesting assertion: exactly one face should exist,
        // representing the whole pentagram boundary.
        expect(mesh.faces.size).toBe(1);

        // And the one face should have all 10 vertices on its boundary.
        const face = [...mesh.faces.values()][0];
        const faceVerts = mesh.getFaceVertices(face);
        expect(faceVerts.length).toBe(10);

        // Mesh should still be topologically valid.
        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('6-pointed hexagram (repro) forms a single face', () => {
        // Reproduces the exact geometry that showed a
        // mosaic of ~4 face badges instead of a single star face.
        const { mesh } = buildStarKernelOnly(6, 1.0, 0.45);

        expect(mesh.vertices.size).toBe(12);
        expect(mesh.faces.size).toBe(1);

        const face = [...mesh.faces.values()][0];
        const faceVerts = mesh.getFaceVertices(face);
        expect(faceVerts.length).toBe(12);

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('convex hexagon control case still forms a single face', () => {
        // Sanity check — the same builder with outerR === innerR
        // should produce a convex regular decagon/dodecagon. If the
        // star tests above fail but this passes, it confirms the bug
        // is concavity-specific rather than something more fundamental.
        const { mesh } = buildStarKernelOnly(5, 1.0, 1.0);

        expect(mesh.vertices.size).toBe(10);
        expect(mesh.faces.size).toBe(1);

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    // ------------------------------------------------------------------
    // The line tool path: exercises splitEdgesBySegment on every segment the
    // way the real tool does. These are the tests that actually match
    // what the user sees in the UI.
    // ------------------------------------------------------------------

    it('the line tool path: 5-pointed pentagram forms a single face', () => {
        const { mesh } = buildStarLineToolPath(5, 1.0, 0.4);
        expect(mesh.vertices.size).toBe(10);
        expect(mesh.faces.size).toBe(1);
        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('the line tool path: 6-pointed hexagram forms a single face', () => {
        const { mesh } = buildStarLineToolPath(6, 1.0, 0.45);
        expect(mesh.vertices.size).toBe(12);
        expect(mesh.faces.size).toBe(1);
        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('the line tool path: 6-pointed hexagram with realistic sizing', () => {
        // The reported drawing was roughly screen-sized. Try a larger
        // star to rule out any tolerance-based edge detection that might
        // trip only at specific scales.
        const { mesh } = buildStarLineToolPath(6, 5.0, 2.3);
        expect(mesh.vertices.size).toBe(12);
        expect(mesh.faces.size).toBe(1);
        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });
});
