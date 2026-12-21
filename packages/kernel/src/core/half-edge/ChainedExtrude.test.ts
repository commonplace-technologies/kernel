/**
 * Chained extrusion of an arc-
 * bounded face produces side faces whose ruled-surface rail
 * assignment violates validator rule 7 (curved edges in non-rail
 * slots). The reproducer was `Draw Arc → Draw Arc →
 * Offset → Offset`.
 *
 * Pre-fix: `extrudeFace`'s side-face emission hardcoded rails to
 * `{ baseEdge, topEdgeTwin }` regardless of curve type. For a
 * first extrusion on an arc-bounded source this happens to be
 * correct (both baseEdge and topEdgeTwin carry the source's curve),
 * but in chained extrusions where the source face's boundary
 * already mixes arcs and pillar lines, the iteration could land
 * `baseEdge` on a pillar (line), pushing the arcs into non-rail
 * positions (1, 3) where they get flagged as "curved non-rail
 * edge … rulings must be straight".
 *
 * Fix: route through `makeQuadRuledSurface`, which carries the
 * curve-type guard added in an earlier change. The function detects when
 * the boundary loop has a mixed curve profile and assigns rails
 * to the curve-bearing pair regardless of position.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';

/**
 * Build an arc-bounded 2D profile face (3-edge Line + Line + Arc
 * profile, same shape `ExtrudeArcProfile.test.ts` uses). Returns
 * the mesh and the source face for extrusion.
 */
function makeArcProfile(): { mesh: HalfEdgeMesh; face: Face } {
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

    // Find the closed face (the profile interior).
    let face: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 3) {
            face = f;
            break;
        }
    }
    if (!face) throw new Error('expected profile face');
    return { mesh, face };
}

describe('chained extrusion preserves curve-aware rails', () => {
    it('first extrusion of an arc-bounded face: side faces pass validateMesh rule 7', () => {
        // Sanity: the first extrusion's side faces shouldn't fire
        // rule 7. (Pre-this-fix this case was correct anyway — both
        // baseEdge and topEdgeTwin carry the source's curve.) Pin it
        // so a future regression on `makeQuadRuledSurface`'s
        // selection here surfaces immediately.
        const { mesh, face } = makeArcProfile();
        mesh.extrudeFace(face, 1.0);

        const errors = validateMesh(mesh);
        const ruled7 = errors.filter((e) => e.includes('curved non-rail edge'));
        expect(ruled7).toEqual([]);
    });

    it('chained extrusion (offset → offset on a side face) passes validateMesh rule 7', () => {
        const { mesh, face } = makeArcProfile();

        // First extrusion — the arc-bounded profile becomes a 3D solid.
        const firstOut: { topFace?: Face; sideFaces?: Face[] } = {};
        mesh.extrudeFace(face, 1.0, firstOut);
        // The kernel deletes the source `face` but writes the new
        // top face into `out.topFace`. Side faces aren't returned in
        // `out` by name — find them by scanning faces other than the
        // top and bottom caps.
        expect(firstOut.topFace).toBeTruthy();
        if (!firstOut.topFace) return;

        // Pick a side face that has an arc in its boundary (the side
        // face whose source edge was the profile's arc). That's the
        // candidate that, when extruded again, would produce the
        // failure mode this issue reports.
        let arcSideFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (f === firstOut.topFace) continue;
            const edges = mesh.getFaceHalfEdges(f);
            if (edges.length !== 4) continue;
            const hasArc = edges.some((e) => e.curve.type === 'arc');
            const hasLine = edges.some((e) => e.curve.type !== 'arc');
            if (hasArc && hasLine) {
                arcSideFace = f;
                break;
            }
        }
        expect(arcSideFace, 'expected an arc-bearing side face from the first extrusion').toBeTruthy();
        if (!arcSideFace) return;

        // Second extrusion — push the side face outward. With the
        // hardcoded `{baseEdge, topEdgeTwin}` rail assignment, the
        // second extrusion's side faces could land pillars in the
        // rail slots while arcs end up in the rulings slots.
        mesh.extrudeFace(arcSideFace, 0.5);

        // Accept ANY validator errors that aren't rule 7 — the
        // chained-extrusion topology has other quirks we're not
        // chasing here. The fix's contract is specifically: no
        // ruled-surface curved-non-rail-edge violations.
        const errors = validateMesh(mesh);
        const ruled7 = errors.filter((e) => e.includes('curved non-rail edge'));
        expect(ruled7).toEqual([]);
    });
});
