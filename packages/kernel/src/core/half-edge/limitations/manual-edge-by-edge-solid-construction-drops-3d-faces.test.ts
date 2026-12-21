// Regression for docs/limitations/retired/manual-edge-by-edge-solid-construction-drops-3d-faces.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// =====================================================================
// Manual edge-by-edge solid construction drops 3D faces.
// Drawing a cuboid by manual edges (line tool → makeFaceEdgeWithCrossings →
// detectFace) created the first planar face (the bottom) but failed to
// create the side/top faces as their loops closed in 3D, yielding a
// wrong-genus mesh (χ ≠ 2). ADR-053 sector-cycle / face-detection family;
// residual after an earlier fix retired. Confirmed 2026-05-31.
//
// CLOSED 2026-05-31 by `HalfEdgeMesh.tryOpenBoundaryFanSort` — the
// ADR-053 boundary-sector closure step (deferred step 3). Root cause: at a
// face-boundary vertex, a wire drawn perpendicular to the face's plane
// (a vertical post) projects to the tangent-plane origin and ties with an
// in-plane face-bound edge under the legacy angular sort, threading the
// post into the face's `.next` loop and corrupting it. The fix orders the
// fan from `.face` labels + chord geometry (robust to `linkEdgePairAtVertex`'s
// pre-splice, which corrupts the `.next` loop at call time) and places the
// out-of-plane wire in the fan's boundary gap, never inside a face sector.
// =====================================================================
describe('regression: manual cuboid-by-edges drops 3D faces (detectFace)', () => {
    // Asserts the CORRECT closed-cuboid result. PASSES now that the
    // kernel closes the manual cuboid to χ = 2.
    it(
        'manual edge construction closes to a 6-face, χ=2 cuboid',
        () => {
            const mesh = new HalfEdgeMesh();
            const v = [
                mesh.addVertex(new Vector3(0, 0, 0)),
                mesh.addVertex(new Vector3(1, 0, 0)),
                mesh.addVertex(new Vector3(1, 1, 0)),
                mesh.addVertex(new Vector3(0, 1, 0)),
                mesh.addVertex(new Vector3(0, 0, 1)),
                mesh.addVertex(new Vector3(1, 0, 1)),
                mesh.addVertex(new Vector3(1, 1, 1)),
                mesh.addVertex(new Vector3(0, 1, 1)),
            ];
            // The line tool's exact op (ADR-006 H3). Order leaves the shared pillar
            // v2–v6 last, where both Right (1,2,6,5) and Back (2,3,7,6) must
            // close at once — the issue's "should have created two faces".
            const E = (a: number, b: number) => sketchDrawSegment(mesh, v[a], v[b]);
            E(0, 1); E(1, 2); E(2, 3); E(3, 0); // bottom
            E(0, 4); E(3, 7); E(7, 4); // left
            E(4, 5); E(5, 1); // front
            E(5, 6); E(6, 7); // top
            E(2, 6); // closes Right + Back

            const F = mesh.faces.size;
            const euler = mesh.vertices.size - mesh.halfEdges.size / 2 + F;
            expect(F).toBe(6);
            expect(euler).toBe(2);
            // Euler–Poincaré: closed genus-0 solid → χ = 2(C−G) = 2.
            // And the full topological validator must be clean (no
            // figure-eight loops, face-edge agreement holds).
            expect(validateMesh(mesh)).toEqual([]);
        },
    );
});