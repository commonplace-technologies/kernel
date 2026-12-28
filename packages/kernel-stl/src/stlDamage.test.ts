/**
 * A mesh file that contradicts itself (`stlDamage.ts`): its folds and
 * cracks found, each with its place and size, and repaired only when no
 * corner moves farther than a thousandth of the part's size.
 */
import { describe, expect, it } from 'vitest';

import { findMeshDamage, repairable, repairMeshDamage } from './stlDamage';
import { indexStl } from './stlMesh';
import { readStl } from './stlApi';

type P = readonly [number, number, number];
type Tri = readonly [P, P, P];

const cornersOf = (tris: readonly Tri[]) => Float64Array.from(tris.flatMap((t) => t.flatMap((p) => [...p])));

/** A 10 mm cube, its triangles wound outward; `top` gives the triangles of its top face (z = 10). */
function cube(top: readonly Tri[], front?: readonly Tri[]): Tri[] {
    const s = 10;
    const v = (x: number, y: number, z: number): P => [x * s, y * s, z * s];
    const quad = (a: P, b: P, c: P, d: P): Tri[] => [[a, b, c], [a, c, d]];
    return [
        ...quad(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)),
        ...top,
        ...(front ?? quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1))),
        ...quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)),
        ...quad(v(1, 1, 0), v(0, 1, 0), v(0, 1, 1), v(1, 1, 1)),
        ...quad(v(0, 1, 0), v(0, 0, 0), v(0, 0, 1), v(0, 1, 1)),
    ];
}

const A: P = [0, 0, 10], B: P = [10, 0, 10], C: P = [10, 10, 10], D: P = [0, 10, 10];

/** The top split along A–C, and a sliver A–C–F folded back under A–B–C: F lies 0.002 mm off the diagonal, on B's side. */
const F: P = [5.001, 4.999, 10];
const folded = cube([[A, B, C], [A, C, F], [A, F, D], [F, C, D]]);

/** The front face's top corners 0.003 mm below the top's: the seam along the top front edge misses itself. */
const cracked = cube([[A, B, C], [A, C, D]], [
    [[0, 0, 0], [10, 0, 0], [10, 0, 9.997]], [[0, 0, 0], [10, 0, 9.997], [0, 0, 9.997]],
]);

describe('findMeshDamage', () => {
    it('reads a sound cube as sound', () => {
        const d = findMeshDamage(indexStl(cornersOf(cube([[A, B, C], [A, C, D]]))));
        expect(d.defects).toEqual([]);
        expect(d.closed).toBe(true);
    });

    it('finds a fold, where it is, and how far a corner would move', () => {
        const d = findMeshDamage(indexStl(cornersOf(folded)));
        expect(d.closed).toBe(true);
        expect(d.defects.map((x) => x.kind)).toEqual(['fold']);
        const [x, y] = d.defects[0].at;
        expect(Math.hypot(x - 5, y - 5)).toBeLessThan(4);
        expect(d.farthestMove).toBeCloseTo(0.002 / Math.SQRT2 * 2, 6);
        expect(repairable(d)).toBe(true);
    });

    it('finds a crack and its width', () => {
        const d = findMeshDamage(indexStl(cornersOf(cracked)));
        expect(d.closed).toBe(false);
        expect(d.defects.length).toBeGreaterThan(0);
        expect(d.defects.every((x) => x.kind === 'crack')).toBe(true);
        expect(Math.max(...d.defects.map((x) => x.size))).toBeCloseTo(0.003, 6);
    });

    it('offers no repair that would move a corner past a thousandth of the part', () => {
        // The same sliver, 0.05 mm off the diagonal: more than 0.1% of the cube's 17.3 mm diagonal.
        const G: P = [5.05, 4.95, 10];
        const d = findMeshDamage(indexStl(cornersOf(cube([[A, B, C], [A, C, G], [A, G, D], [G, C, D]]))));
        expect(d.defects.map((x) => x.kind)).toEqual(['fold']);
        expect(repairable(d)).toBe(false);
    });
});

describe('repairMeshDamage', () => {
    it('unfolds the sliver, and the cube is sound again', () => {
        const mesh = indexStl(cornersOf(folded));
        const fix = repairMeshDamage(mesh, findMeshDamage(mesh));
        const after = indexStl(fix.corners);
        expect(findMeshDamage(after).defects).toEqual([]);
        expect(after.closed).toEqual([true]);
        expect(after.nonManifoldEdges).toBe(0);
        expect(fix.moved).toBeGreaterThan(0);
        expect(fix.moved).toBeLessThan(0.003);
    });

    it('closes the crack', () => {
        const mesh = indexStl(cornersOf(cracked));
        const fix = repairMeshDamage(mesh, findMeshDamage(mesh));
        const after = indexStl(fix.corners);
        expect(after.closed).toEqual([true]);
        expect(fix.moved).toBeCloseTo(0.003, 6);
    });
});

describe('readStl', () => {
    const ascii = (tris: readonly Tri[]) => new TextEncoder().encode(['solid part',
        ...tris.flatMap((t) => [' facet normal 0 0 0', '  outer loop', ...t.map((p) => `   vertex ${p.join(' ')}`), '  endloop', ' endfacet']),
        'endsolid part'].join('\n'));

    it('refuses a cracked file as damaged, saying where, and reads it repaired when asked', async () => {
        const refused = await readStl(ascii(cracked));
        expect(refused.ok).toBe(false);
        if (refused.ok) return;
        expect(refused.error.code).toBe('damaged');
        // Lengths in the file's unit, as the defects give them, with the unit named.
        expect(refused.error.message).toBe('The file contradicts itself. It has 1 crack, 0.003 mm wide. A repair would move corners at most 0.003 mm.');
        expect(refused.defects?.[0].size).toBeCloseTo(0.003, 9);
        expect(refused.defects?.every((x) => x.kind === 'crack' && x.at[2] > 9.9)).toBe(true);

        const mended = await readStl(ascii(cracked), { repair: true });
        expect(mended.ok).toBe(true);
        if (!mended.ok) return;
        expect(mended.bodies.every((b) => !b.open)).toBe(true);
        expect(mended.ledger.some((e) => e.subject === 'corners' && /^Repaired where the file contradicts itself/.test(e.detail))).toBe(true);
    });

    it('says the crack width in the unit the file is read in, as the defects do', async () => {
        const refused = await readStl(ascii(cracked), { units: 'in' });
        expect(refused.ok).toBe(false);
        if (refused.ok) return;
        expect(refused.error.message).toBe('The file contradicts itself. It has 1 crack, 0.003 in wide. A repair would move corners at most 0.003 in.');
        expect(refused.defects?.[0].size).toBeCloseTo(0.003, 9);
    });

    it('decides on a crack before fitting: refused without a fit, and repaired with one fit only', async () => {
        const fits = async (repair: boolean) => {
            let n = 0;
            const read = await readStl(ascii(cracked), { repair, onProgress: (p) => { if (p.stage === 'fit' && p.done === p.total) n++; } });
            return { ok: read.ok, n };
        };
        expect(await fits(false)).toEqual({ ok: false, n: 0 });
        expect(await fits(true)).toEqual({ ok: true, n: 1 });
    });
});
