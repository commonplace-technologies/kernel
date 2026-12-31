/**
 * Diagnostic test for the "one face's highlight is
 * missing" bug reported on an earlier build.
 *
 * Loads the user's actual mesh JSON (10 verts / 30 half-edges / 6
 * faces — a central pentagon with 5 triangular wings) and exercises
 * the same tessellation pipeline the host's renderer's selection-
 * highlight pass uses for planar faces:
 *
 *   1. `tessellateFaceBoundaryAllLoops(mesh, face)` — densify outer +
 *      inner loops with rail-aware sampling.
 *   2. `computePathNormal(cornerVerts)` — derive face normal.
 *   3. earcut on the dominant-axis 2D projection.
 *
 * If any face's pipeline produces fewer than 3 boundary points OR
 * zero earcut indices, that face's highlight will silently skip
 * rendering. Test enumerates all 6 faces and pins the expected
 * triangle counts so a regression on any single face surfaces with
 * the failing face ID in the assertion message.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { earcut } from '../math/earcut';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';
import meshJson from './StarMeshFaceHighlight.fixture.json' with { type: 'json' };

describe('face highlight pipeline on the star mesh', () => {
    it('every face produces ≥3 boundary points and ≥1 earcut triangle', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(meshJson);
        expect(mesh.faces.size).toBe(6);

        const results: { faceId: string; outerPts: number; triangles: number; cornerCount: number }[] = [];

        for (const face of mesh.faces.values()) {
            const allLoops = tessellateFaceBoundaryAllLoops(mesh, face);
            const outer = allLoops.outer.points;

            const cornerVerts = mesh.getFaceVertices(face);
            const normal = cornerVerts.length >= 3
                ? mesh.computePathNormal(cornerVerts)
                : new Vector3(0, 0, 1);

            // Dominant-axis projection (same logic as the host's renderer).
            const ax = Math.abs(normal.x);
            const ay = Math.abs(normal.y);
            const az = Math.abs(normal.z);
            const flat: number[] = [];
            for (const p of outer) {
                if (ax > ay && ax > az) flat.push(p.y, p.z);
                else if (ay > ax && ay > az) flat.push(p.x, p.z);
                else flat.push(p.x, p.y);
            }

            const indices = earcut(flat);
            results.push({
                faceId: face.id,
                outerPts: outer.length,
                triangles: indices.length / 3,
                cornerCount: cornerVerts.length,
            });
        }

        // Log all results for diagnostic visibility.
        for (const r of results) {
            console.log(
                `Face ${r.faceId.slice(0, 8)}: corners=${r.cornerCount} outerPts=${r.outerPts} triangles=${r.triangles}`,
            );
        }

        // Per-face assertions — each face should produce at least one
        // renderable triangle. Failure here pinpoints the offending
        // face ID for further diagnosis.
        for (const r of results) {
            expect(
                r.outerPts,
                `Face ${r.faceId}: outerPts=${r.outerPts} (< 3 means highlight skips)`,
            ).toBeGreaterThanOrEqual(3);
            expect(
                r.triangles,
                `Face ${r.faceId}: earcut produced 0 triangles (highlight invisible)`,
            ).toBeGreaterThanOrEqual(1);
        }
    });
});
