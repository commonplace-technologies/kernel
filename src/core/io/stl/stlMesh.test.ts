import { describe, expect, it } from 'vitest';
import { indexStl } from './stlMesh';

/** A tetrahedron's four outward triangles, nine numbers each. */
function tetra(nudge = 0): Float64Array {
    const p = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
    const tris = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]];
    // The last triangle writes the origin a hair off, as a file that prints one corner two ways does.
    return Float64Array.from(tris.flatMap((t, i) => t.flatMap((k) => (i === 3 && k === 0 ? p[k].map((x) => x + nudge) : p[k]))));
}

describe('indexStl', () => {
    it('joins corners the file cannot tell apart, so the solid closes', () => {
        const m = indexStl(tetra(1e-15));
        expect(m.nV).toBe(4);
        expect(m.closed).toEqual([true]);
    });
    it('keeps corners apart that differ by more than the file rounds', () => {
        const m = indexStl(tetra(1e-3));
        expect(m.nV).toBe(5);
        expect(m.closed).toEqual([false]);
    });
});
