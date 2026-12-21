/**
 * The Boolean's soup unfolded where it folds flat (`unfoldSourcePatches`
 * in `AssembleBrep.ts`). A box subtract can leave a sliver in a flat
 * region turned over among its neighbors: two triangles of one source
 * face across an edge, in one plane, wound against each other (ABC
 * 00067109, 00061720 with validator rule 20 on). The patch is
 * triangulated again from its outline, as an STL import's is
 * (`foldedTriangles.ts`), and no point moves; triangles of two source
 * faces are never joined.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { assembleBrep } from './AssembleBrep';
import type { BspPolygon } from './BspTree';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';

type P = [number, number, number];

/** A unit cube as triangles, wound outward, its bottom cut at `q` just past the diagonal: the sliver there is turned over. */
function cube(eps: number, bottomFaces: (k: number) => string): BspPolygon[] {
    const q: P = [0.5, 0.5 - eps, 0];
    const A: P = [0, 0, 0], B: P = [1, 0, 0], C: P = [1, 1, 0], D: P = [0, 1, 0];
    const top = (p: P): P => [p[0], p[1], 1];
    const bottom: P[][] = [[A, C, B], [A, D, q], [q, D, C], [A, q, C]];
    const quads: P[][] = [[top(A), top(B), top(C), top(D)], [A, B, top(B), top(A)], [B, C, top(C), top(B)], [C, D, top(D), top(C)], [D, A, top(A), top(D)]];
    const poly = (t: P[], faceId: string): BspPolygon => {
        const vertices = t.map((p) => new Vector3(...p));
        const normal = vertices[1].clone().sub(vertices[0]).cross(vertices[2].clone().sub(vertices[0])).normalize();
        return { vertices, normal, sourceFace: { meshId: 'A', faceId, sourceKind: 'planar' } };
    };
    return [
        ...bottom.map((t, k) => poly(t, bottomFaces(k))),
        ...quads.flatMap(([a, b, c, d], k) => [poly([a, b, c], `side${k}`), poly([a, c, d], `side${k}`)]),
    ];
}

const folds = (errors: string[]) => errors.filter((e) => e.includes('zero-dihedral fold'));

describe('assembleBrep — a Boolean soup folded flat onto itself', () => {
    it('triangulates the folded patch of one source face again: no fold, the cube\'s volume', () => {
        const mesh = assembleBrep(cube(1e-3, () => 'bottom'));
        expect(folds(validateMesh(mesh, '+1', { checkCoplanarFold: true }))).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(1, 12);
    });

    it('never joins triangles of two source faces', () => {
        // The sliver 0.05 wide, so its tip is past the planarity angle off
        // the diagonal and the cap mend (`mendFoldedEdges`), which keeps
        // each triangle's source face, does not take it either.
        const mesh = assembleBrep(cube(0.05, (k) => `bottom${k}`));
        expect(folds(validateMesh(mesh, '+1', { checkCoplanarFold: true }))).not.toEqual([]);
    });

    it('mends a sliver of another source face whose tip is within the planarity angle as a cap, each triangle keeping its face', () => {
        const mesh = assembleBrep(cube(1e-3, (k) => `bottom${k}`));
        expect(folds(validateMesh(mesh, '+1', { checkCoplanarFold: true }))).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(1, 12);
    });
});
