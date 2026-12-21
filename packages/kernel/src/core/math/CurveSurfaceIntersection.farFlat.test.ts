/**
 * A flat rail-pair wall far from the origin is read as its plane.
 *
 * `flatPlane` measured each sample's distance from the fitted plane as
 * `n · p − d`, both terms of the size of the coordinates. At a northing
 * of 3e7 that difference rounds to some 1e-8, wider than the band it is
 * held to (a millionth of a 1 mm wall), so the side walls of a 1 mm box
 * there were read as curved surfaces: solved by subdivision instead of in
 * closed form, with `(u, v)` trims. Measured about a point of the plane,
 * the distance rounds at the wall's own size.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { faceModel } from './CurveSurfaceIntersection';

describe('flat walls far from the origin', () => {
    for (const X of [0, 1e5, 3e7, 1e9]) {
        it(`every face of a 1 mm box at ${X} is read as a plane`, () => {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(X, X, 0), max: new Vector3(X + 1e-3, X + 1e-3, 1e-3) });
            const spaces = [...mesh.faces.values()].map((f) => {
                const m = faceModel(f, { faces: mesh.faces });
                return typeof m === 'string' ? m : m.space;
            });
            expect(spaces).toEqual(spaces.map(() => 'plane'));
        });
    }
});
