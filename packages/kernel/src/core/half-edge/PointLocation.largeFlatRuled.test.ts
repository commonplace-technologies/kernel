/**
 * ADR-083 Family-5 relay — a flat ruled quad at site scale.
 *
 * `pointInFaceTrimmed` on a flat four-sided face (which carries a `ruled`
 * descriptor under ADR-003, and takes the planar branch because its corners
 * are coplanar) returned `false` for interior points once the side passed
 * ~750 units. The planar branch, and `isFaceOuterLoopPlanar`, asked "did
 * `computePathNormal` give up?" by comparing its NORMALIZED output
 * (`|n|² = 1`) against the `[L⁴]` floor `1e-12 · L⁴` (`L` the corners' AABB
 * diagonal), which passes 1 once `L` passes 1000 — a square of side ~707.
 * Past it every face read as degenerate: the planar branch said 'outside',
 * and `isFaceOuterLoopPlanar` said "planar" to a twisted ruled quad.
 *
 * The user-visible symptom: a square drawn inside a 1000-unit square was
 * not routed as a hole (ADR-006 H2 asks `pointInFaceTrimmed`); the
 * Rectangle tool's case is a host test.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { isFaceOuterLoopPlanar, pointInFaceTrimmedTriState } from './PointLocation';

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** A quad drawn edge by edge (a `ruled` descriptor, per ADR-003). */
function quad(corners: Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(corners[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, corners[1]);
    const { vertex: v3_ } = mesh.makeEdgeVertex(v2, corners[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3_, corners[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    return { mesh, face };
}

// 2 mm, unit, the last side that worked, the first that failed, the
// reported 1000-unit square, and 100 m expressed in millimeters.
const SIDES = [2e-3, 1, 700, 750, 1000, 1e5];

describe('pointInFaceTrimmed on a flat ruled quad holds at every scale', () => {
    it.each(SIDES)('side %s: an interior point is inside, an exterior one outside', (s) => {
        const { mesh, face } = quad([v3(0, 0, 0), v3(s, 0, 0), v3(s, s, 0), v3(0, s, 0)]);
        expect(face.surface.kind).toBe('ruled');
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(true);
        expect(pointInFaceTrimmedTriState(mesh, v3(0.3 * s, 0.4 * s, 0), face)).toBe('inside');
        expect(mesh.pointInFaceTrimmed(v3(0.3 * s, 0.4 * s, 0), face)).toBe(true);
        expect(mesh.pointInFaceTrimmed(v3(1.3 * s, 0.4 * s, 0), face)).toBe(false);
        expect(mesh.pointInFaceTrimmed(v3(0.3 * s, 0.4 * s, 0.1 * s), face)).toBe(false);
    });

    it.each(SIDES)('side %s: a twisted ruled quad is not called planar', (s) => {
        const { mesh, face } = quad([v3(0, 0, 0), v3(s, 0, 0), v3(s, s, 0.5 * s), v3(0, s, 0)]);
        expect(face.surface.kind).toBe('ruled');
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(false);
        // On the patch S(u, v) = (s·u, s·v, s/2·u·v): inside; off it: outside.
        expect(mesh.pointInFaceTrimmed(v3(0.3 * s, 0.4 * s, 0.5 * s * 0.12), face)).toBe(true);
        expect(mesh.pointInFaceTrimmed(v3(0.3 * s, 0.4 * s, 0.3 * s), face)).toBe(false);
    });
});
