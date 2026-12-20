/**
 * `vertexAt` (the ladder's endpoint resolution) welds within the kernel's
 * weld tolerance, as the Line tool does: a copy landing near an edge,
 * not on it, is a free vertex and leaves the edge whole.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { vertexAt } from './OffsetCore';

describe('vertexAt', () => {
    it('a point 0.05 off an edge is a new vertex; a point on it splits it', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0)).vertex;
        const near = vertexAt(mesh, new Vector3(0.5, 0.05, 0));
        expect(near).not.toBe(a);
        expect(near).not.toBe(b);
        expect(mesh.halfEdges.size).toBe(2);
        const on = vertexAt(mesh, new Vector3(0.25, 0, 0));
        expect(on.position.x).toBeCloseTo(0.25);
        expect(mesh.halfEdges.size).toBe(4);
    });
});
