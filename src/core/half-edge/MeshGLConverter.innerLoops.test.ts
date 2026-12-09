/**
 * G1 — `halfEdgeToMeshGL` inner-loop earcut.
 *
 * The converter (`MeshGLConverter.ts`) historically assumed input meshes
 * carried no inner loops on any face — the scope caveat at line 17-18
 * dates back to Phase 1 of the polyhedral composer when voids couldn't
 * yet author internal holes. ADR-026 Phase 2 surfaced this as a real
 * blocker: a user authors a window on a cylinder wall (Phase 1 verified
 * inner-loop authoring works); the wall face now has an inner loop;
 * Boolean-subtracting a swept window prism via the WebAssembly composer
 * required the wall to be a manifold-clean triangle soup, and the fan-
 * only triangulation produced overlapping triangles between the wall and
 * the inscribed face.
 *
 * G1 closes the gap by triangulating outer-minus-inner-loop topology via
 * `earcut`'s polygon-with-holes support. The converter projects every
 * boundary point (outer loop + every inner loop) onto a dominant-axis
 * 2D plane, builds the hole-start-indices array earcut expects, and
 * emits the resulting triangle indices into the global position table.
 *
 * Same dominant-axis projection that the host's renderer uses for
 * its face triangulation — keeps the rendered triangulation and the
 * composer-substrate triangulation visually consistent.
 *
 * These tests verify:
 *  1. A cuboid's top face with an inscribed quad hole converts to a
 *     manifold-clean triangle soup (no triangle covers the hole).
 *  2. A faceted-cylinder wall with an inscribed window converts cleanly
 *     and manifold-3d reads its soup as the solid.
 *  3. Multiple holes on a single face (two inscribed quads) all map
 *     to distinct earcut hole-loops.
 *  4. The position table de-duplicates shared corner vertices between
 *     the holed face and the inscribed face (no T-junction artifacts).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addPolygonPrismShell, addCuboidShell } from './CuboidBuilder';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { validateMesh } from './MeshValidator';
import { expectReadsAsSolid, loadManifoldOracle } from './ManifoldOracle.testutil';

beforeAll(async () => {
    await loadManifoldOracle();
}, 30000);

/**
 * Build a closed cuboid via `addCuboidShell`. Returns the mesh and
 * the top face (the one whose centroid has max Z).
 */
function buildCuboid(): { mesh: HalfEdgeMesh; topFace: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 5) });
    let topFace: Face | null = null;
    let bestZ = -Infinity;
    for (const f of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(f);
        if (verts.length !== 4) continue;
        const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
        if (cz > bestZ) { bestZ = cz; topFace = f; }
    }
    if (!topFace) throw new Error('buildCuboid: no top face');
    return { mesh, topFace };
}

/**
 * Author a 4-vertex inscribed quad hole on a quad face. After the
 * call, the host face has one inner loop and a new face exists
 * (the inscribed quad's outer loop is the hole's inner loop walked
 * the other way).
 */
function authorInscribedQuadHole(
    mesh: HalfEdgeMesh,
    face: Face,
    margin: number,
): void {
    const verts = mesh.getFaceVertices(face);
    if (verts.length !== 4) {
        throw new Error(`expected 4-vertex face, got ${verts.length}`);
    }
    const c0 = verts[0].position.clone().lerp(verts[2].position, margin);
    const c1 = verts[1].position.clone().lerp(verts[3].position, margin);
    const c2 = verts[2].position.clone().lerp(verts[0].position, margin);
    const c3 = verts[3].position.clone().lerp(verts[1].position, margin);
    const v0 = mesh.addVertex(c0);
    const v1 = mesh.makeEdgeVertex(v0, c1).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c2).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c3).vertex;
    mesh.makeFaceEdge(v3, v0);
}

describe('halfEdgeToMeshGL — inner-loop earcut (G1)', () => {
    it('triangulates a cuboid top face with one inscribed quad hole', () => {
        const { mesh, topFace } = buildCuboid();
        authorInscribedQuadHole(mesh, topFace, 0.25);
        expect(validateMesh(mesh)).toEqual([]);
        expect(topFace.innerLoops.length).toBe(1);

        const soup = halfEdgeToMeshGL(mesh, 101);
        // Sanity: a manifold-clean triangle soup of a 6-face cuboid
        // (one face holed, plus one inscribed face) has roughly:
        //   - 5 plain faces (top is holed, the 5 other cuboid faces
        //     are 2 triangles each) = 10 triangles
        //   - 1 inscribed quad (the hole's inner loop walked the other
        //     way; 2 triangles)
        //   - 1 annular outer-minus-inner top (4 to 8 triangles
        //     depending on the earcut output)
        // The exact count depends on earcut's strip layout; the lower
        // bound is informative (annular ring must produce >= 4 tris).
        const triCount = soup.triVerts.length / 3;
        expect(triCount).toBeGreaterThanOrEqual(16);

        // manifold-3d reads the holed host as the solid. Pre-G1 the
        // composer threw "manifold rejected the positive mesh as
        // non-manifold" on it.
        expectReadsAsSolid(mesh);
    });

    it('reads a faceted-cylinder wall + inscribed window back through manifold-3d', () => {
        const mesh = new HalfEdgeMesh();
        const N = 12; // dodecagon — fewer faces than 24 to keep test fast
        const radius = 10;
        const height = 5;
        const corners: Vector3[] = [];
        for (let i = 0; i < N; i++) {
            const theta = (2 * Math.PI * i) / N;
            corners.push(new Vector3(radius * Math.cos(theta), radius * Math.sin(theta), 0));
        }
        addPolygonPrismShell(mesh, corners, height);
        // Pick the quad wall whose centroid is most +X-aligned.
        let wall: Face | null = null;
        let bestScore = -Infinity;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            if (verts.length !== 4) continue;
            const c = verts.reduce(
                (s, v) => s.add(v.position),
                new Vector3(0, 0, 0),
            ).divideScalar(verts.length);
            const score = c.x - Math.abs(c.y);
            if (score > bestScore) { bestScore = score; wall = f; }
        }
        if (!wall) throw new Error('faceted cylinder: no side wall');

        authorInscribedQuadHole(mesh, wall, 0.25);
        expect(validateMesh(mesh)).toEqual([]);
        expect(wall.innerLoops.length).toBe(1);

        // manifold-3d reads the host as the solid (the post-G1 ADR-026
        // Phase 2 workflow: author inner loop → carve window).
        expectReadsAsSolid(mesh);
    });

    it('handles two inscribed inner loops on the same face', () => {
        const { mesh, topFace } = buildCuboid();
        // First inscribed quad — bottom-left quadrant of the top.
        const v_a = topFace.outerLoop!.vertex.position; // grab a reference corner
        // Author two inscribed quads at different positions on the top.
        // Manually pick coordinates that stay within the cuboid's
        // 0..10 × 0..10 top face.
        const author = (cx: number, cy: number, half: number) => {
            const z = v_a.z;
            const p0 = new Vector3(cx - half, cy - half, z);
            const p1 = new Vector3(cx + half, cy - half, z);
            const p2 = new Vector3(cx + half, cy + half, z);
            const p3 = new Vector3(cx - half, cy + half, z);
            const w0 = mesh.addVertex(p0);
            const w1 = mesh.makeEdgeVertex(w0, p1).vertex;
            const w2 = mesh.makeEdgeVertex(w1, p2).vertex;
            const w3 = mesh.makeEdgeVertex(w2, p3).vertex;
            mesh.makeFaceEdge(w3, w0);
        };
        author(3, 3, 1);
        author(7, 7, 1);
        expect(topFace.innerLoops.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);

        const soup = halfEdgeToMeshGL(mesh, 101);
        // Two-hole annular topology still triangulates to a soup
        // manifold-3d reads as the solid.
        expectReadsAsSolid(mesh);
        expect(soup.triVerts.length / 3).toBeGreaterThan(12);
    });

    it('preserves position-table dedup between holed face and inscribed face (no T-junctions)', () => {
        const { mesh, topFace } = buildCuboid();
        authorInscribedQuadHole(mesh, topFace, 0.25);
        const soup = halfEdgeToMeshGL(mesh, 101);

        // The inscribed face's 4 corners are SHARED with the holed
        // face's inner loop. The converter's position-key dedup at
        // 1e-6 quantization should collapse them onto the same indices.
        // Count unique positions; with N=4 inscribed corners + 8 cuboid
        // corners we should have exactly 12 unique positions.
        const positionCount = soup.vertProperties.length / 3;
        expect(positionCount).toBe(12);
    });
});
