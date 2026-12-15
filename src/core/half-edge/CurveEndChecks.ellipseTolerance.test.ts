/**
 * Validator rule 26 reads a tolerant end as rule 31 does (ADR-126 D4/D8):
 * an ellipse's end off its vertex passes within the tolerance the vertex
 * or the edge carries there. The imprint gives a vertex where two conics
 * end, solved a hair off one of them, the gap as its own tolerance
 * (`ConicSeamEnds`); an arc there passed and an ellipse failed, so the
 * exact Boolean refused a box cutting a cylinder wall at a slant (fuzz
 * hunt 21fbaa7d0a).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { normalizeArcBasis } from './EdgeCurve';
import { carryGeometryWithVertices } from './CarryTransform';
import { checkEllipseEdges } from './MeshValidator';

/** A wire quarter ellipse (15 by 5) from `a` to `b`, `b` then moved `off` along z. */
function offEnd(off: number): { he: HalfEdge; b: Vertex; mesh: HalfEdgeMesh } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(5, 0, 0));
    const b = mesh.addVertex(new Vector3(0, 5, 0));
    const he = mesh.makeArcEdge(a, b, normalizeArcBasis({
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 5,
        startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
    }));
    const m = new Matrix4().makeScale(3, 1, 1);
    a.position.applyMatrix4(m);
    b.position.applyMatrix4(m);
    carryGeometryWithVertices(mesh, new Set([a.id, b.id]), m);
    expect(he.curve.type).toBe('ellipse');
    expect(checkEllipseEdges(mesh)).toEqual([]);
    b.position.z += off;
    return { he, b, mesh };
}

describe('validator rule 26: an ellipse end at a tolerant vertex or edge', () => {
    it('an end off its vertex within the vertex\'s own tolerance passes', () => {
        const { mesh, b } = offEnd(3e-7 * 15);
        expect(checkEllipseEdges(mesh).join()).toMatch(/ends are not at its vertices/);
        b.tol = 6e-7 * 15;
        expect(checkEllipseEdges(mesh)).toEqual([]);
    });

    it('or within its edge\'s tolerance', () => {
        const { mesh, he } = offEnd(3e-7 * 15);
        he.tol = he.twin!.tol = 6e-7 * 15;
        expect(checkEllipseEdges(mesh)).toEqual([]);
    });

    it('past the tolerance is still reported', () => {
        const { mesh, b } = offEnd(3e-7 * 15);
        b.tol = 3e-8 * 15;
        expect(checkEllipseEdges(mesh).join()).toMatch(/ends are not at its vertices/);
    });
});
