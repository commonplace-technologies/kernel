/**
 * The kernel fuzzer's `extrudeFace` op and a wall laid on the face beside
 * it (a soak find). `extrudeFace` walls every edge of the face
 * whatever lies beside it, so a push of a box's face into the box lays
 * each wall on the box's side, facing the other way (validator rule 20),
 * at any distance. Offset never commits that (its grow fuses a laid wall
 * into the solid, and an inward push carves), so the op puts the mesh back
 * and reads it as an answer. The shrinker had walked the find's distance
 * down to the 1e-12 floor, which made it read as a tolerance defect: it is
 * not one (an outward push of 1e-11 is clean).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { extrudeFaceOp } from './L2-constructors';

const strict = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh, undefined, { expectClosed: true, checkCoplanarFold: true, checkZeroArea: true });

function box(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(0.5, 0.5, 0.5) });
    return mesh;
}

describe('fuzz op extrudeFace: a wall laid on the face beside it', () => {
    for (const distance of [-1.0000001044244144e-12, -1e-6, -0.25]) {
        it(`puts the box back for a push into it (${distance})`, () => {
            const mesh = box();
            const before = JSON.stringify(mesh.toJSON());
            extrudeFaceOp.apply(mesh, { faceIdx: 0, distance });
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        });
    }

    for (const distance of [1e-11, 0.25]) {
        it(`keeps a push out of the box (${distance}), clean`, () => {
            const mesh = box();
            const faces = mesh.faces.size;
            extrudeFaceOp.apply(mesh, { faceIdx: 0, distance });
            expect(mesh.faces.size).toBe(faces + 4);
            expect(strict(mesh)).toEqual([]);
        });
    }
});
