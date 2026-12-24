/**
 * A mesh built from triangles (`meshGLToHalfEdge`) gives every straight
 * edge the one straight curve a load reads it as (`LINE_CURVE`). Built with
 * a straight curve of its own on each edge, the mesh's first settle after
 * an edit (`settleAsLoaded`) wrote every edge to share it, and the edit's
 * check then read the whole model as written: the first push on a
 * 10,000-face model took about 2.4 s instead of about 0.5 s.
 */
import { describe, expect, it } from 'vitest';
import { meshGLToHalfEdge } from './MeshGLConverter';
import { LINE_CURVE } from './EdgeCurve';

describe('a mesh built from triangles', () => {
    it('gives every straight edge the shared straight curve', () => {
        // A unit cube, two triangles a side.
        const vertProperties = new Float64Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
        const triVerts = new Uint32Array([
            0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
            1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
        ]);
        const mesh = meshGLToHalfEdge({ numProp: 3, vertProperties, triVerts }, { mergeCoplanar: true });
        expect(mesh.faces.size).toBe(6);
        const straight = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'line');
        expect(straight.length).toBe(24);
        expect(straight.every((h) => h.curve === LINE_CURVE)).toBe(true);
    });
});
