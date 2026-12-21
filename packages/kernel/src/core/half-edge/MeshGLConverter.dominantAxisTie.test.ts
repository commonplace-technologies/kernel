/**
 * A planar ring whose normal ties two axes exactly (a wall in the plane
 * `x + y = 2`, both long sides sampled alike) is earcut in a projection
 * where it has area. With strict comparisons it went to `(x, y)`, where it
 * is a segment, and the face came out of the soup with no triangles (the
 * end wall of an offset Tangent Developable slab once both its sides took
 * 33 samples).
 */
import { describe, expect, it } from 'vitest';
import { earcutPlanarRing } from './MeshGLConverter';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('earcutPlanarRing on a normal that ties two axes', () => {
    it('a densified rectangle in x + y = 2 is triangulated', () => {
        const positions: number[] = [];
        const ring: number[] = [];
        const push = (x: number, y: number, z: number) => {
            ring.push(positions.length / 3);
            positions.push(x, y, z);
        };
        const n = 33;
        push(2, 0, 0);
        for (let i = 0; i < n; i++) push(8 / 3, -2 / 3, (0.75 * i) / (n - 1));
        for (let i = 0; i < n; i++) push(2, 0, 0.75 - (0.75 * i) / (n - 1));
        ring.pop(); // the closing corner repeats the first
        const mesh = new HalfEdgeMesh();
        const tris = earcutPlanarRing(ring, positions, undefined as never, mesh);
        expect(tris.length / 3).toBe(ring.length - 2);
    });
});
