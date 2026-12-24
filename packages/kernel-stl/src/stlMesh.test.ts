import { describe, expect, it } from 'vitest';
import { indexStl, readStlCorners } from './stlMesh';
import { FLOAT32_UNIT_ROUNDOFF } from '@commonplace-technologies/kernel/step-support';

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
    it('welds a small part far out at its own size, not at its distance from the origin', () => {
        // A 0.08-wide ring of corners 50,000 out: a weld of a few float32 steps there (0.024) would join them all.
        const ring = Array.from({ length: 32 }, (_, i) => [0.08 * Math.cos(i / 5), 50_000 + 0.08 * Math.sin(i / 5), 0]);
        const tris = ring.flatMap((p, i) => [...p, ...ring[(i + 1) % 32], 0, 50_000, 1].map(Math.fround));
        const m = indexStl(Float64Array.from(tris));
        expect(m.degenerate).toBe(0);
        expect(m.nV).toBe(33);
    });
});

describe('readStlCorners', () => {
    const ascii = (v: string) => new TextEncoder().encode(`solid s\nfacet normal 0 0 1\nouter loop\nvertex ${v}\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid s\n`);
    it('reads a binary-like precision from short ASCII numbers, and a double\'s from full ones', () => {
        expect(readStlCorners(ascii('0 0 0')).roundoff).toBe(FLOAT32_UNIT_ROUNDOFF);
        expect(readStlCorners(ascii('1.234567e+01 0 0')).roundoff).toBe(FLOAT32_UNIT_ROUNDOFF);
        expect(readStlCorners(ascii('0.30000000000000004 0 0')).roundoff).toBe(Number.EPSILON / 2);
        expect(readStlCorners(ascii('50000.07123456 0 0')).roundoff).toBeLessThan(1e-12);
    });
    it('reads the rounding of numbers printed to six digits, past float32, only when they fill that width', () => {
        const tri = (a: string, b: string, c: string) => new TextEncoder().encode(`solid s\nfacet normal 0 0 1\nouter loop\nvertex ${a}\nvertex ${b}\nvertex ${c}\nendloop\nendfacet\nendsolid s\n`);
        // Six digits, largest 204.314: half a unit in its third decimal, relative to it.
        const six = readStlCorners(tri('204.314 1.00000 0.500000', '12.3456 7.00000 0.500000', '3.14159 2.71828 0.500000'));
        expect(six.roundoff).toBe(FLOAT32_UNIT_ROUNDOFF);
        expect(six.printedRoundoff).toBeCloseTo(5e-4 / 204.314, 12);
        // Round numbers beside one six-digit number state nothing about their rounding.
        expect(readStlCorners(ascii('204.314 0 0')).printedRoundoff).toBeUndefined();
        // A narrower width, filled, is taken as written by hand.
        expect(readStlCorners(tri('12.34 12.34 12.34', '10.25 0.125 3.375', '1.250 2.500 3.750')).printedRoundoff).toBeUndefined();
    });
});
