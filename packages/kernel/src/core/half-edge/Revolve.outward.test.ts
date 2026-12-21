/**
 * A revolve makes an outward solid (its faces facing out, a positive
 * volume) whichever way its profile is wound and whichever way its axis
 * points. It used to turn the solid inside out for half of them: a
 * profile wound one way round a `+z` axis gave a torus of volume −31.4,
 * which every Boolean then refused.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { revolveProfileFaceted } from './Revolve';
import { revolve } from './RevolveCompose';
import { computeSignedVolume, validateMesh } from './MeshValidator';

/** A unit square in the XZ plane, 5 from the z axis, wound one way or the other. */
function square(mesh: HalfEdgeMesh, reversed: boolean, corners = [[4.5, -0.5], [5.5, -0.5], [5.5, 0.5], [4.5, 0.5]]): Face {
    const pts = corners.map(([x, z]) => new Vector3(x, 0, z));
    if (reversed) pts.reverse();
    const v0 = mesh.addVertex(pts[0]);
    let p = v0;
    for (let i = 1; i < pts.length; i++) p = mesh.makeEdgeVertex(p, pts[i]).vertex;
    return mesh.makeFaceEdge(p, v0).face!;
}

const CASES = [false, true].flatMap((reversed) => [1, -1].flatMap((dir) =>
    [2 * Math.PI, Math.PI / 2].map((sweep) => ({ reversed, dir, sweep }))));

describe('a revolve is outward whichever way its profile is wound', () => {
    for (const { reversed, dir, sweep } of CASES) {
        const name = `${reversed ? 'reversed' : 'as drawn'}, axis ${dir > 0 ? '+z' : '−z'}, ${sweep > 4 ? 'full turn' : 'quarter turn'}`;
        it(`revolveProfileFaceted: ${name}`, () => {
            const mesh = new HalfEdgeMesh();
            const face = square(mesh, reversed);
            revolveProfileFaceted(mesh, face, { origin: new Vector3(), direction: new Vector3(0, 0, dir) }, 8, sweep);
            expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        });
        it(`the revolve verb: ${name}`, () => {
            const mesh = new HalfEdgeMesh();
            const face = square(mesh, reversed);
            revolve(mesh, { kind: 'face', face }, { origin: new Vector3(), direction: new Vector3(0, 0, dir) }, { radians: sweep, segments: 8 });
            const expected = sweep > 4 ? 2 * Math.PI * 5 : (Math.PI / 2) * 5;
            expect(computeSignedVolume(mesh)).toBeCloseTo(expected, 2);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        });
    }

    it('an L-shaped profile (not convex) is outward both ways round', () => {
        const L = [[4, -1], [6, -1], [6, 0], [5, 0], [5, 1], [4, 1]];
        for (const reversed of [false, true]) {
            const mesh = new HalfEdgeMesh();
            const face = square(mesh, reversed, L);
            revolveProfileFaceted(mesh, face, { origin: new Vector3(), direction: new Vector3(0, 0, 1) }, 12, 2 * Math.PI);
            expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        }
    });
});
