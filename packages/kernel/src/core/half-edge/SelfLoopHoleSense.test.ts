/**
 * A hole touching a flat face's outline, written into the outline's loop
 * (as Onshape writes one, ABC 00060671): the whole circle runs between the
 * outline's edges, through the one vertex it shares with them. Read as a
 * hole, not as a disc added to the face.
 *
 * A 4 × 4 × 1 plate with a hole of radius ½ through it, its center ½ in
 * from the side y = 0, so the hole touches that side along one line (its
 * wall's seam).
 */
import { describe, expect, it } from 'vitest';
import { buildDefinitions } from '../io/generated-import/buildFromImportIR';
import type { ImportIR, ImportShellArc, Vec3 } from '../io/generated-import/ImportIR';
import { computeSignedVolume, validateMesh } from './MeshValidator';

const ring = (z: number): ImportShellArc => ({ center: [2, 0.5, z], normal: [0, 0, 1], refAxis: [0, -1, 0], radius: 0.5, startAngle: 0, sweepAngle: 2 * Math.PI });

function plate(): ImportIR {
    const V: Vec3[] = [
        [0, 0, 0], [2, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0],
        [0, 0, 1], [2, 0, 1], [4, 0, 1], [4, 4, 1], [0, 4, 1],
    ];
    const E = [
        [0, 1], [1, 2], [2, 3], [3, 4], [4, 0], // bottom
        [5, 6], [6, 7], [7, 8], [8, 9], [9, 5], // top
        [0, 5], [2, 7], [3, 8], [4, 9], // sides
    ].map(([from, to]) => ({ from, to }));
    const edges = [...E, { from: 1, to: 1, arc: ring(0) }, { from: 6, to: 6, arc: ring(1) }, { from: 1, to: 6 }];
    // Uses: e forward, −(e + 1) backward; each face counter-clockwise about its outward normal.
    const faces = [
        { loops: [[5, -16, 6, 7, 8, 9]] }, // top: the hole between its edges at (2, 0, 1)
        { loops: [[-5, -4, -3, -2, 14, -1]] }, // bottom: likewise at (2, 0, 0)
        { loops: [[0, 1, 11, -7, -6, -11]] }, // y = 0
        { loops: [[2, 12, -8, -12]] },
        { loops: [[3, 13, -9, -13]] },
        { loops: [[4, 10, -10, -14]] },
        { ruled: true, loops: [[-15, 16, 15, -17]] }, // the hole's wall, its seam along the side y = 0
    ];
    return {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'd', name: 'Plate', faces: [], shells: [{ vertices: V, edges, faces, fallback: [] }] }],
    };
}

describe('a hole written into its flat face\'s outline loop', () => {
    it('is a hole: the plate\'s volume is the box less the hole', () => {
        const [b] = buildDefinitions(plate(), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', shells: 1 });
        expect(b.facetedShells).toBeUndefined();
        const mesh = b.mesh!;
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(16 - Math.PI / 4, 6);
    });
});
