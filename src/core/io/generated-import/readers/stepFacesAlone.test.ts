/**
 * A body the reader can read neither as a shell nor leniently, one face of
 * which cannot be read even alone (`facesAlone`): the faces it can read come
 * in as their facets and the one it cannot is counted lost, so the part is
 * placed short by one face, saying so, rather than refused whole. Most of a
 * body's faces lost still refuses it.
 */
import { describe, expect, it } from 'vitest';
import { readStep } from './stepReader';
import { StepTestFile } from './stepReader.testFile.testutil';

/**
 * A 10 mm cube whose `broken` faces lie on a surface the reader does not
 * read (a `SURFACE_OF_LINEAR_EXTRUSION` of a `HYPERBOLA`), each face outward.
 */
function cube(broken: number): Uint8Array {
    return StepTestFile.solid((b) => {
        const s = 10;
        const c = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
        const v = c.map((p) => b.vertex(p));
        const edges = new Map<string, number>();
        const edge = (i: number, j: number): [number, boolean] => {
            const k = i < j ? `${i}-${j}` : `${j}-${i}`;
            if (!edges.has(k)) edges.set(k, i < j ? b.line(v[i], v[j], c[i], c[j]) : b.line(v[j], v[i], c[j], c[i]));
            return [edges.get(k)!, i < j];
        };
        // Each face's corners counter-clockwise about its outward normal, with that normal and an in-plane axis.
        const faces: [number[], number[], number[]][] = [
            [[0, 3, 2, 1], [0, 0, -1], [1, 0, 0]],
            [[4, 5, 6, 7], [0, 0, 1], [1, 0, 0]],
            [[0, 1, 5, 4], [0, -1, 0], [1, 0, 0]],
            [[1, 2, 6, 5], [1, 0, 0], [0, 1, 0]],
            [[2, 3, 7, 6], [0, 1, 0], [1, 0, 0]],
            [[3, 0, 4, 7], [-1, 0, 0], [0, 1, 0]],
        ];
        return faces.map(([k, n, x], f) => {
            const loop = b.loop(k.map((i, j) => edge(i, k[(j + 1) % 4])));
            const surface = f < broken
                ? b.add(`SURFACE_OF_LINEAR_EXTRUSION('',#${b.add(`HYPERBOLA('',#${b.frame(c[k[0]], n, x)},1.,1.)`)},#${b.add(`VECTOR('',#${b.dir(n)},1.)`)})`)
                : b.add(`PLANE('',#${b.frame(c[k[0]], n, x)})`);
            return b.face([b.bound(loop, true)], surface, true);
        });
    });
}

describe('a face the STEP reader cannot read even alone', () => {
    it('is counted lost; the rest of the body comes in as its facets', () => {
        const r = readStep(cube(1));
        expect(r.stats.refused).toEqual({});
        expect(Object.values(r.stats.facetedBodies)).toEqual([1]);
        const def = r.ir.definitions[0];
        expect(def.faces.length).toBeGreaterThanOrEqual(5);
        expect(def.fallbackLostFaces).toBe(1);
    });

    it('most of the body lost still refuses it', () => {
        const r = readStep(cube(4));
        expect(Object.values(r.stats.refused).reduce((n, k) => n + k, 0)).toBe(1);
        expect(r.ir.definitions[0]?.faces.length ?? 0).toBe(0);
    });
});
