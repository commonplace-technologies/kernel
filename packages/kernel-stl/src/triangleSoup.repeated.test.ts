/**
 * A soup that states a triangle twice (`repeatedTriangles`): copies facing
 * opposite ways cancel where they are joined to the rest of the soup, one
 * side of a free double-sided sheet is kept, and copies facing the same
 * way are read once. Thingi10K 1458680, 61201, 87863, 79136 and 338196
 * write fins and shared walls both sides; 92064 is written three times.
 */
import { describe, it, expect } from 'vitest';
import type { Vec3 } from '@commonplace-technologies/kernel/step-support';
import { repeatedTriangles, triangleSoupDefinition } from './triangleSoup';
import { buildDefinitions } from '@commonplace-technologies/kernel/step-support';
import { computeSignedVolume, validateMesh } from '../../kernel/src/core/half-edge/MeshValidator';

/** A soup of triangles, each by its three corners. */
function soup(tris: Vec3[][]): { indices: number[]; at: (i: number) => Vec3 } {
    const pts = tris.flat();
    return { indices: pts.map((_, i) => i), at: (i) => pts[i] };
}

/** The 12 triangles of the box [x0, x1] × [0, 1] × [0, 1], outward. */
function box(x0: number, x1: number): Vec3[][] {
    const c = (i: number): Vec3 => [i & 1 ? x1 : x0, i & 2 ? 1 : 0, i & 4 ? 1 : 0];
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    return quads.flatMap(([a, b, d, e]) => [[c(a), c(b), c(d)], [c(a), c(d), c(e)]]);
}

const flip = (t: Vec3[]): Vec3[] => [t[0], t[2], t[1]];

describe('repeatedTriangles', () => {
    it('cancels a fin written both sides on a closed solid', () => {
        const b = box(0, 1);
        // A fin on the edge x = 0, z = 0 (corners 0 and 2), standing out of the box.
        const fin: Vec3[] = [[0, 0, 0], [0, 1, 0], [-1, 0.5, -1]];
        const s = soup([...b, fin, flip(fin)]);
        expect([...repeatedTriangles(s.indices, s.at)].sort((x, y) => x - y)).toEqual([36, 39]);
    });

    it('keeps one side of a double-sided sheet standing free', () => {
        const t: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
        const s = soup([t, flip(t)]);
        expect([...repeatedTriangles(s.indices, s.at)]).toEqual([3]);
    });

    it('reads a triangle written three times the same way once', () => {
        const t: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
        const s = soup([t, [t[1], t[2], t[0]], t]);
        expect([...repeatedTriangles(s.indices, s.at)].sort((x, y) => x - y)).toEqual([3, 6]);
    });

    it('keeps the surplus side when the two ways do not cancel', () => {
        const t: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
        const s = soup([flip(t), t, t]);
        // The opposite copy cancels one of the two; the other is kept.
        expect([...repeatedTriangles(s.indices, s.at)].sort((x, y) => x - y)).toEqual([0, 6]);
    });

    it('leaves a soup with no repeats as it is', () => {
        const s = soup(box(0, 1));
        expect(repeatedTriangles(s.indices, s.at).size).toBe(0);
    });
});

describe('triangleSoupDefinition — two boxes written touching', () => {
    it('cancels the wall they share and builds one closed solid', () => {
        // Box B's face at x = 1 is box A's face at x = 1, the same two triangles facing the other way.
        const s = soup([...box(0, 1), ...box(1, 2)]);
        const def = triangleSoupDefinition('d', undefined, s.indices, s.at)!;
        expect(def.faces).toHaveLength(20);
        const [b] = buildDefinitions({
            irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', notLoaded: [],
            definitions: [def], instances: [{ definition: 'd', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
        }, { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: false });
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
        expect(computeSignedVolume(b.mesh!)).toBeCloseTo(2, 12);
    });
});
