/**
 * A needle along a solid's corner is folded into the face whose edge
 * spans it (validator rule 34: a zero-area face).
 *
 * Found by Thingi10K 108322 (2026-11-25): the composer's soup carried a
 * T-vertex on one face's side of a corner edge and not the other's, and a
 * triangle on the three collinear points closed the gap. Its corners lie
 * on the line the two faces share, in BOTH planes, and the coplanar merge
 * left it as a face of its own: a face with no area, which rule 34
 * (on by default since 2026-11-25) refused, and the push that made it
 * with it.
 *
 * The box [0, 1]³: the x = 0 face has a corner M = (0, 0, ½) on its edge
 * up the z axis, the y = 0 face does not, and the needle (0, 4, M) fills
 * between them. As the composer builds the soup (a self-crossing
 * solid: two faces on the plane y = 0, facing opposite ways), the needle
 * was cut from neither neighbor; the merge, keeping faces from different
 * sources apart, kept the needle apart too.
 */
import { describe, expect, it } from 'vitest';
import { checkZeroAreaFaces } from './DegeneracyRules';
import { meshGLToHalfEdge } from './MeshGLConverter';
import { computeSignedVolume, validateMesh } from './MeshValidator';

const corners = [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
    [0, 0, 0.5], // M, on the x = 0 face's side of the edge 0 → 4
];
const triangles = [
    [0, 2, 1], [0, 3, 2], // z = 0
    [4, 5, 6], [4, 6, 7], // z = 1
    [0, 1, 5], [0, 5, 4], // y = 0: its edge 4 → 0 runs straight past M
    [3, 0, 8], [3, 8, 4], [3, 4, 7], // x = 0: through M
    [1, 2, 6], [1, 6, 5], // x = 1
    [3, 7, 6], [3, 6, 2], // y = 1
    [0, 4, 8], // the needle on the z axis
];
/** The face each triangle was cut from (its outward normal; equal normals, one face). */
const cutFrom: Array<[number, number, number]> = [
    [0, 0, -1], [0, 0, -1], [0, 0, 1], [0, 0, 1], [0, -1, 0], [0, -1, 0],
    [-1, 0, 0], [-1, 0, 0], [-1, 0, 0], [1, 0, 0], [1, 0, 0], [0, 1, 0], [0, 1, 0],
    [0, 1, 0], // the needle: cut from a third face, in y = 0's plane facing the other way
];
const sourceOf = (n: readonly number[]) => 1 + cutFrom.findIndex((m) => m.every((c, i) => c === n[i]));

describe('a needle along a corner edge', () => {
    const frames = [['unit', 1, 0], ['off-origin, building scale', 30, 1375]] as const;
    for (const [frame, scale, offset] of frames) for (const apart of [false, true]) {
        // `apart`: as the composer builds it, each triangle tagged with the
        // solid's face it was cut from, and faces from different ones kept apart.
        it(`is folded into the face that spans it — ${frame}${apart ? ', source faces kept apart' : ''}`, () => {
            const positions = corners.flat().map((c) => c * scale + offset);
            const at = (v: number) => positions.slice(3 * v, 3 * v + 3);
            const soup = {
                numProp: 3,
                vertProperties: new Float64Array(positions),
                triVerts: new Uint32Array(triangles.flat()),
                ...(apart ? {
                    triPlane: new Float64Array(triangles.flatMap((t, i) => {
                        const n = cutFrom[i];
                        return [...n, n[0] * at(t[0])[0] + n[1] * at(t[0])[1] + n[2] * at(t[0])[2]];
                    })),
                    triPlaneTolerance: 1e-9 * scale,
                    triSource: new Uint32Array(cutFrom.map(sourceOf)),
                    triKept: new Uint8Array(triangles.length).fill(1),
                    sourceFacesApart: true,
                } : {}),
            };
            const mesh = meshGLToHalfEdge(soup, { mergeCoplanar: true });
            expect(checkZeroAreaFaces(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh) / scale ** 3).toBeCloseTo(1, 9);
        });
    }
});
