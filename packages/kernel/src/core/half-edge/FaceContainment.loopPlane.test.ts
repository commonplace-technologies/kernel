/**
 * `ontoLoopPlane`: a point on a flat face's surface is placed on the plane
 * containment reads the face's corners on (ABC 0007 00077510: an imported
 * face whose corners tilt off its surface, a cut's middle 3.6e-7 off them
 * read as outside).
 */
import { expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { containment, ontoLoopPlane } from './FaceContainment';

it('places a point off the corners\' tilted plane on it, and the face then holds it', () => {
    const mesh = new HalfEdgeMesh();
    // A unit square whose corners rise 1e-5 across it: flat, tilted off z = 0.
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 1e-5 * x)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').length === 4)!;
    const p = new Vector3(0.9, 0.5, 0);
    expect(containment(mesh, p, face)).toBe('outside');
    const q = ontoLoopPlane(mesh, face, p);
    expect(q.z).toBeCloseTo(9e-6, 12);
    expect(containment(mesh, q, face)).toBe('inside');
});
