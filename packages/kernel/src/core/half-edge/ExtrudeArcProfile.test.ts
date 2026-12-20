/**
 * Regression — extruding a closed 2D-sketch profile (with or without
 * arc edges) produces a closed 2-manifold prism when the caller pairs
 * `extrudeFace` with `closeBottomFromNullFaceLoop`.
 *
 * Pre-fix bug: the offset tool called
 * `extrudeFace` without backfilling the bottom cap. `extrudeFace`
 * deletes the source face by design (its callers are expected to
 * close the bottom themselves — `addCuboidShell` already does so via
 * `closeBottomFromNullFaceLoop`). The offset tool missed the second step
 * for 2D-sketch sources, leaving every extruded sketch open at the
 * bottom. The polyhedral composer then rejected the host as non-manifold
 * on any void composition.
 *
 * Affected ALL 2D-sketch Offsets (straight and arc alike). The user
 * happened to notice on a Line+Arc+Line profile.
 *
 * Pinned invariant: every half-edge has a non-null twin AND a
 * non-null face; face count = N (sides) + 2 (top + bottom).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

/**
 * Closed planar profile in the XY plane (z=0) with 3 edges:
 *
 *           V3 (2, 2, 0)
 *          /  ╲
 *         /    ╲ arc (radius 2, center (0,2,0), sweep −π/2)
 *  line  /      ╲
 *       /        V1 (0, 0, 0)
 *      V2 ──line─── V1 ?? no — actually:
 *
 *   V1 (0,0,0) ──line─→ V2 (2,0,0)
 *   V2 (2,0,0) ──line─→ V3 (2,2,0)
 *   V3 (2,2,0) ──arc──→ V1 (0,0,0)   [quarter arc around (0,2,0)]
 *
 * Winding is CCW viewed from +Z; the face normal points +Z.
 */
function makeArcProfileFace(): { mesh: HalfEdgeMesh; faceCount: number } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2, 2, 0));

    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc',
        center: new Vector3(0, 2, 0),
        normal: new Vector3(0, 0, 1),
        refAxis: new Vector3(1, 0, 0),
        radius: 2,
        startAngle: 0,
        sweepAngle: -Math.PI / 2,
    });
    mesh.makeArcEdge(v3, v1, arc);

    return { mesh, faceCount: mesh.faces.size };
}

describe('extrudeFace — closed Line+Arc+Line profile (topology bug)', () => {
    it('profile authoring closes into exactly one face', () => {
        const { mesh, faceCount } = makeArcProfileFace();
        // Sanity gate: detectFace must fire on the closing arc edge,
        // otherwise the rest of the test is moot.
        expect(faceCount).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('extrudeFace + closeBottomFromNullFaceLoop on arc profile yields a closed 2-manifold', () => {
        const { mesh } = makeArcProfileFace();
        const face = [...mesh.faces.values()][0];

        // Mirror addCuboidShell / the offset tool's 2D-sketch pattern:
        // capture an outer-edge twin before extrudeFace deletes the
        // source, then backfill the bottom cap from the null-face
        // boundary loop the kernel leaves behind.
        const baseOuterTwin = face.outerLoop!.twin!;
        mesh.extrudeFace(face, 1);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

        // Closed shell: zero boundary half-edges, every half-edge
        // paired with a twin.
        let boundaryHalfEdges = 0;
        for (const he of mesh.halfEdges.values()) {
            if (he.face === null) boundaryHalfEdges++;
            expect(he.twin).not.toBeNull();
        }
        expect(boundaryHalfEdges).toBe(0);

        // Face accounting: profile had 3 boundary edges → resulting
        // shell has 3 side faces + 1 top cap + 1 bottom cap = 5 faces.
        expect(mesh.faces.size).toBe(5);
    });
});
