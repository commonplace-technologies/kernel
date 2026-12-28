/**
 * Solids in one STL file that touch along an edge: four triangles on the
 * edge, paired round it by the wedge of inside each pair bounds
 * (`wedgePairs`), so each solid is read closed and apart from the other.
 */
import { describe, expect, it } from 'vitest';

import { meshOf } from '@commonplace-technologies/kernel/step-support';
import { readStl } from './stlApi';
import { indexStl } from './stlMesh';

type P = readonly [number, number, number];

/** A cube of side `s` at `o`, its triangles wound outward. */
function cube(o: P, s: number): P[][] {
    const v = (x: number, y: number, z: number): P => [o[0] + x * s, o[1] + y * s, o[2] + z * s];
    const quad = (a: P, b: P, c: P, d: P): P[][] => [[a, b, c], [a, c, d]];
    return [
        ...quad(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)), ...quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)),
        ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)), ...quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)),
        ...quad(v(1, 1, 0), v(0, 1, 0), v(0, 1, 1), v(1, 1, 1)), ...quad(v(0, 1, 0), v(0, 0, 0), v(0, 0, 1), v(0, 1, 1)),
    ];
}

/** Two 10 mm cubes on one edge, the second at (10, 10, 0): the edge x = y = 10 has four triangles. */
const touching = [...cube([0, 0, 0], 10), ...cube([10, 10, 0], 10)];

const ascii = (tris: readonly P[][]) => new TextEncoder().encode(['solid part',
    ...tris.flatMap((t) => [' facet normal 0 0 0', '  outer loop', ...t.map((p) => `   vertex ${p.join(' ')}`), '  endloop', ' endfacet']),
    'endsolid part'].join('\n'));

describe('solids touching along an edge', () => {
    it('index as two closed pieces', () => {
        const mesh = indexStl(Float64Array.from(touching.flatMap((t) => t.flatMap((p) => [...p]))));
        expect(mesh.components).toBe(2);
        expect(mesh.closed).toEqual([true, true]);
    });

    it('read fitted as two closed solids, apart', async () => {
        const r = await readStl(ascii(touching));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.bodies.map((b) => b.open)).toEqual([false, false]);
        expect(r.bodies.map((b) => meshOf(b.model).vertices.size)).toEqual([8, 8]);
    });

    it('read as stated, the two stay apart in the one body', async () => {
        const r = await readStl(ascii(touching), { fit: false });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.bodies.map((b) => b.open)).toEqual([false]);
        // Two cubes' corners and faces: none shared along the edge they touch on.
        const m = meshOf(r.bodies[0].model);
        expect([m.vertices.size, m.faces.size]).toEqual([16, 12]);
    });
});
