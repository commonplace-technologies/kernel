// Regression for docs/limitations/retired/a-straight-edge-of-zero-length-is-valid-and-has-no-bearing.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { HalfEdge, Vertex } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { outgoingEdgeDirection } from '../FanGeometry';
import { ZeroLengthEdge } from '../DegeneracyErrors';

/**
 * A vertex with wires to +x and +y, and one whose tip is then moved onto
 * the vertex itself (the edge `makeEdgeVertex` now refuses to make).
 */
function fanWithZeroEdge(at: Vector3): { mesh: HalfEdgeMesh; o: Vertex; zero: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const o = mesh.addVertex(at.clone());
    mesh.makeEdgeVertex(o, at.clone().add(new Vector3(1, 0, 0)));
    const { edge, vertex } = mesh.makeEdgeVertex(o, at.clone().add(new Vector3(0, 0, 1)));
    mesh.makeEdgeVertex(o, at.clone().add(new Vector3(0, 1, 0)));
    vertex.position.copy(at);
    return { mesh, o, zero: edge.twin!.vertex === o ? edge : edge.twin! };
}

describe('regression: a zero-length straight edge', () => {
    it('has no bearing: outgoingEdgeDirection answers the zero vector', () => {
        const { mesh, o, zero } = fanWithZeroEdge(new Vector3(5, 5, 5));
        expect(outgoingEdgeDirection(mesh, o, zero).lengthSq()).toBe(0);
    });

    it('is refused where it is made: makeEdgeVertex to its own vertex\'s position', () => {
        for (const at of [new Vector3(0, 0, 0), new Vector3(5, 5, 5), new Vector3(1e6, -2e6, 3e5)]) {
            const mesh = new HalfEdgeMesh();
            const o = mesh.addVertex(at.clone());
            expect(() => mesh.makeEdgeVertex(o, at.clone())).toThrow(ZeroLengthEdge);
            // Mesh untouched by the refusal.
            expect(mesh.vertices.size).toBe(1);
            expect(mesh.halfEdges.size).toBe(0);
            // One ulp away at 1e6 is below the coordinates' resolution too.
            const ulp = at.x === 0 ? 0 : Math.abs(at.x) * Number.EPSILON;
            expect(() => mesh.makeEdgeVertex(o, at.clone().add(new Vector3(ulp, 0, 0)))).toThrow(ZeroLengthEdge);
        }
    });

    it('a short edge that still has a direction is made, and is valid', () => {
        const mesh = new HalfEdgeMesh();
        const o = mesh.addVertex(new Vector3(1e6, 0, 0));
        mesh.makeEdgeVertex(o, new Vector3(1e6 + 1e-6, 0, 0));
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('is reported by validateMesh, rule 40, when made another way (closed 2026-11-28)', () => {
        const { mesh } = fanWithZeroEdge(new Vector3(5, 5, 5));
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('rule 40'))).toHaveLength(1);
    });
});
