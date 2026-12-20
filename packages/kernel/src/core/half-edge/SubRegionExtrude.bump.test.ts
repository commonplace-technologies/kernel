/**
 * G3 — `extrudeFaceSubRegionBump`.
 *
 * Companion to `carveSubRegionThroughHost` (ADR-026 Phase 2 MVP, the
 * composer-substrate through-cut). This function handles the
 * complementary sub-thickness case: a kernel-native offset of an
 * inscribed sub-region's face, without invoking the Boolean
 * composer.
 *
 * The user gesture maps cleanly:
 *   - Phase 1 authors an inner loop on the host face (window outline).
 *   - The inscribed face is what the user offsets.
 *   - Distance < wall thickness  → SUB-THICKNESS BUMP (this function).
 *   - Distance ≥ wall thickness  → THROUGH-CUT (carveSubRegionThroughHost).
 *
 * Tests cover:
 *  1. Bump outward on a faceted-prism cylinder wall (window
 *     "protrudes" from the wall).
 *  2. Bump inward (smaller than wall thickness — produces a recessed
 *     window panel).
 *  3. Bump on a cuboid wall (planar host — degenerate-ruled case).
 *  4. Rejection: degenerate distance.
 *  5. Rejection: innerLoopHE on outer loop, not inner.
 *  6. Rejection: innerLoopHE doesn't belong to hostFace.
 *  7. Rejection: hostFace has no inner loops.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { extrudeFaceSubRegionBump } from './SubRegionExtrude';

/**
 * Build a closed cuboid + return its top face (the face whose
 * centroid has the highest Z).
 */
function buildCuboid(): { mesh: HalfEdgeMesh; topFace: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 5) });
    let bestZ = -Infinity;
    let topFace: Face | null = null;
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
 * Author a 4-vertex inscribed quad hole on a quad face. Returns one
 * inner-loop half-edge belonging to that hole, suitable for passing
 * to `extrudeFaceSubRegionBump`.
 */
function authorInscribedQuadHole(
    mesh: HalfEdgeMesh,
    face: Face,
    margin: number,
): HalfEdge {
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
    const closing = mesh.makeFaceEdge(v3, v0);
    // Return an inner-loop half-edge — the one whose .face === host face.
    if (closing.face === face) return closing;
    return closing.twin!;
}

/**
 * Build a faceted-prism cylinder (24-gon prism) and return
 * the wall whose centroid is most +X-aligned.
 */
function buildFacetedCylinder(): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const radius = 10;
    const height = 5;
    const N = 24;
    const corners: Vector3[] = [];
    for (let i = 0; i < N; i++) {
        const theta = (2 * Math.PI * i) / N;
        corners.push(new Vector3(radius * Math.cos(theta), radius * Math.sin(theta), 0));
    }
    addPolygonPrismShell(mesh, corners, height);
    let bestScore = -Infinity;
    let wall: Face | null = null;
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
    if (!wall) throw new Error('buildFacetedCylinder: no wall');
    return { mesh, wall };
}

describe('extrudeFaceSubRegionBump (G3 — ADR-026 Phase 2 follow-up)', () => {
    it('bumps an inscribed quad outward on a cuboid top face', () => {
        const { mesh, topFace } = buildCuboid();
        const innerLoopHE = authorInscribedQuadHole(mesh, topFace, 0.25);
        const facesBefore = mesh.faces.size;
        expect(topFace.innerLoops.length).toBe(1);

        const result = extrudeFaceSubRegionBump(mesh, topFace, innerLoopHE, 2);
        expect(result.translatedFace).toBeDefined();

        // After the bump:
        //   - Side strips connect the original inscribed-quad position
        //     to the translated position (4 ruled strips).
        //   - The translated quad face is the new top of the bump.
        //   - The cuboid's top face still has the inner loop (the
        //     "rim" of the bump).
        expect(mesh.faces.size).toBeGreaterThan(facesBefore);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('bumps an inscribed quad inward (sub-thickness) on a cuboid top face', () => {
        const { mesh, topFace } = buildCuboid();
        const innerLoopHE = authorInscribedQuadHole(mesh, topFace, 0.25);

        // Inward bump: distance is negative. Cuboid is 5 thick; bump
        // 2 inward leaves a recessed quad inside.
        const result = extrudeFaceSubRegionBump(mesh, topFace, innerLoopHE, -2);
        expect(result.translatedFace).toBeDefined();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('bumps an inscribed quad outward on a faceted-cylinder wall', () => {
        const { mesh, wall } = buildFacetedCylinder();
        const innerLoopHE = authorInscribedQuadHole(mesh, wall, 0.25);

        // Wall outward = radially +X (the chosen wall is +X-aligned).
        // 1.0-unit bump = small protrusion.
        const result = extrudeFaceSubRegionBump(mesh, wall, innerLoopHE, 1);
        expect(result.translatedFace).toBeDefined();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rejects a degenerate distance', () => {
        const { mesh, topFace } = buildCuboid();
        const innerLoopHE = authorInscribedQuadHole(mesh, topFace, 0.25);
        expect(
            () => extrudeFaceSubRegionBump(mesh, topFace, innerLoopHE, 1e-12),
        ).toThrowError(/degenerate distance|distance/i);
    });

    it('rejects a host face with no inner loops', () => {
        const { mesh, topFace } = buildCuboid();
        // topFace has NO inner loop authored.
        const outerHE = topFace.outerLoop!;
        expect(
            () => extrudeFaceSubRegionBump(mesh, topFace, outerHE, 1),
        ).toThrowError(/no inner loops|inner loop|sub-region/i);
    });

    it('rejects an outer-loop half-edge passed as the inner-loop ID', () => {
        const { mesh, topFace } = buildCuboid();
        authorInscribedQuadHole(mesh, topFace, 0.25);
        // Now topFace has an inner loop. Pass the OUTER loop's half-
        // edge — should reject (it's not on the inner loop).
        const outerHE = topFace.outerLoop!;
        expect(
            () => extrudeFaceSubRegionBump(mesh, topFace, outerHE, 1),
        ).toThrowError(/outer loop|inner loop/i);
    });

    it('rejects an inner-loop half-edge that does not belong to the host face', () => {
        const { mesh, topFace } = buildCuboid();
        const innerLoopHE = authorInscribedQuadHole(mesh, topFace, 0.25);

        // Pick another face (one of the side walls).
        let otherFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (f === topFace) continue;
            if (mesh.getFaceVertices(f).length === 4) {
                otherFace = f; break;
            }
        }
        if (!otherFace) throw new Error('test fixture: no other face');

        expect(
            () => extrudeFaceSubRegionBump(mesh, otherFace, innerLoopHE, 1),
        ).toThrowError(/does not belong|not on host|mismatch/i);
    });
});
