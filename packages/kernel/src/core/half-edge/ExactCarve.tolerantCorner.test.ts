/**
 * The prism of a face with a curve that ends off its corner, the corner
 * known only to a tolerance (as a Boolean leaves one it moved onto another
 * solid's): the prism's copies of that corner have the tolerance too.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { flatFacePrism } from './ExactCarve';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

const OFF = 7e-7;

/** A block 2 x 1 x 1 with a half round on one side, one end of the round's circle `OFF` from the corner of the top it ends at. */
function block(): { mesh: HalfEdgeMesh; top: ReturnType<typeof topOf> } {
    const mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 1, 0), new Vector3(0, 1, 0)], [
        { type: 'line' }, { type: 'line' },
        { type: 'arc', center: [1, 1, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: Math.PI, refAxis: [1, 0, 0] },
        { type: 'line' },
    ], 1);
    const top = topOf(mesh), corner = mesh.getFaceVertices(top).find((v) => v.position.x > 1 && v.position.y > 0.5)!;
    corner.position.y -= OFF;
    corner.tol = 2 * OFF;
    return { mesh, top };
}
const topOf = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;

describe('flatFacePrism, a corner known to a tolerance', () => {
    it.each([['into the solid', -0.5], ['out of it', 0.5]])('is a valid solid %s, the two copies of the corner as tolerant', (_, distance) => {
        const { mesh, top } = block(), prism = flatFacePrism(mesh, top, distance)!;
        expect(validateMesh(prism, '+1', { expectClosed: true })).toEqual([]);
        expect([...prism.vertices.values()].filter((v) => v.tol).map((v) => v.tol)).toEqual([2 * OFF, 2 * OFF]);
    });
});
