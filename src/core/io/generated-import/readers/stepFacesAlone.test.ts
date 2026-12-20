/**
 * A body the reader cannot read as a shell because a few faces fail: the
 * rest of the body is read exactly without them (`readBrepLeavingOut`), the
 * faces laid as their facets beside it, rather than all laid as facets (ABC
 * 66202, 69140: one bad face sent bodies of thousands of faces to facets).
 * A face that cannot be laid even as facets would leave a hole in the exact
 * rest, so then the body comes in as before: read neither as a shell nor
 * leniently, its faces come in as their facets and that one is counted
 * lost (`facesAlone`), the part placed short by one face, saying so. Most
 * of a body's faces lost still refuses it.
 */
import { describe, expect, it } from 'vitest';
import { readStep } from './stepReader';
import { StepTestFile } from './stepReader.testFile.testutil';

/**
 * A 10 mm cube whose `broken` faces lie on a surface the reader does not
 * read (a `SURFACE_OF_LINEAR_EXTRUSION` of a `HYPERBOLA`), each face
 * outward; the line of its top front edge set `off` mm below its corners.
 */
function cube(broken: number, off = 0): Uint8Array {
    return StepTestFile.solid((b) => {
        const s = 10;
        const c = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
        const v = c.map((p) => b.vertex(p));
        const edges = new Map<string, number>();
        const edge = (i: number, j: number): [number, boolean] => {
            const k = i < j ? `${i}-${j}` : `${j}-${i}`;
            const [p, q] = i < j ? [i, j] : [j, i];
            const shift = (x: number[]) => (k === '4-5' ? [x[0], x[1], x[2] - off] : x);
            if (!edges.has(k)) edges.set(k, b.line(v[p], v[q], shift(c[p]), shift(c[q])));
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
    it('is counted lost; the rest of the body comes in as its facets, closing round no hole', () => {
        const r = readStep(cube(1));
        expect(r.stats.refused).toEqual({});
        expect(Object.values(r.stats.facetedBodies)).toEqual([1]);
        const def = r.ir.definitions[0];
        expect(def.faces.length).toBeGreaterThanOrEqual(5);
        expect(def.shells ?? []).toEqual([]);
        expect(def.fallbackLostFaces).toBe(1);
    });

    it('lays as facets only the faces that fail, beside the exact rest', () => {
        // 0.016 mm off: past the strict band of the 17.3 mm cube, within its lenient cap, so the two faces on that edge read leniently alone.
        const r = readStep(cube(0, 0.016));
        expect(r.stats.refused).toEqual({});
        expect(r.stats.facetedBodies).toEqual({});
        const def = r.ir.definitions[0];
        expect(def.shells?.map((h) => h.faces.length)).toEqual([4]);
        expect(def.faces.length).toBeGreaterThanOrEqual(2);
        expect(def.fallbackLostFaces ?? 0).toBe(0);
        expect(r.ir.ledger?.some((e) => e.subject === 'faceted faces')).toBe(true);
    });

    it('each face alone is held to the body\'s tolerance, not its own smaller one', () => {
        // 0.016 mm off: within the lenient cap of the 17.3 mm cube, past that of a 14.1 mm face.
        const r = readStep(cube(1, 0.016));
        expect(r.stats.refused).toEqual({});
        expect(r.ir.definitions[0].fallbackLostFaces).toBe(1);
    });

    it('most of the body lost still refuses it', () => {
        const r = readStep(cube(4));
        expect(Object.values(r.stats.refused).reduce((n, k) => n + k, 0)).toBe(1);
        expect(r.ir.definitions[0]?.faces.length ?? 0).toBe(0);
    });
});
