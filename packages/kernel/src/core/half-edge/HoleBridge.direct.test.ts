/**
 * A line across an opening of a solid's flat face is drawn through the
 * plane's arrangement (`arrangement/OpeningsTakenIn.ts`). `makeFaceEdge`,
 * called directly between the same two corners, does not divide the
 * opening: it must refuse, typed, and leave the solid as it was. It must
 * never take the line for a chord of the face, which would put a second
 * face over the opening.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { FRAMES, L_FOOTPRINT, U_FOOTPRINT, buildPrism } from './ConcavePrismFixtures.testutil';
import { NonManifoldRejection } from './NonManifoldRejection';
import { validateMesh } from './MeshValidator';

const CASES = [
    { name: 'L notch', footprint: L_FOOTPRINT, from: [3, 1], to: [1, 3] },
    { name: 'U slot mouth', footprint: U_FOOTPRINT, from: [2, 3], to: [1, 3] },
    { name: 'U, corner to corner across the slot', footprint: U_FOOTPRINT, from: [2, 1], to: [1, 3] },
] as const;

describe('makeFaceEdge called directly across an opening of a flat face', () => {
    for (const frame of FRAMES) for (const c of CASES) for (const z of [0, 1]) {
        it(`${frame.name}, ${c.name}, z = ${z}: refused, the solid untouched`, () => {
            const mesh = buildPrism(c.footprint, frame);
            const at = ([x, y]: readonly [number, number]) => mesh.findVertexAt(
                new Vector3(x, y, z).multiplyScalar(frame.scale).applyMatrix4(frame.matrix), 1e-6 * frame.scale)!;
            const before = JSON.stringify(mesh.toJSON());
            expect(() => mesh.makeFaceEdge(at(c.from), at(c.to))).toThrow(NonManifoldRejection);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkCoplanarFold: true })).toEqual([]);
        });
    }
});
