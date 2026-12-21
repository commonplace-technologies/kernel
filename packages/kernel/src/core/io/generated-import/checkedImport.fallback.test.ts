/**
 * A refused shell's fallback, checked at the model's scale: a shell small
 * beside the model it is in (a thread's flank beside its part, ABC
 * 00062345) is faceted at its own size, so its facets may have sides the
 * oracle, judging by the whole model, takes for a repeated point. Those
 * sides are drawn to a point, and a facet that still repeats one is left
 * out, rather than failing the model.
 */
import { describe, expect, it } from 'vitest';
import { buildCheckedThreeDm, checkThreeDm } from './checkedImport';
import type { ImportIR, ImportShell, Vec3 } from './ImportIR';

const square = (s: number): Vec3[] => [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0]];

/** A model: a large square face, and a small shell the oracle refuses (an edge that closes on itself) whose fallback is `fallback`. */
function model(fallback: Vec3[][]): ImportIR {
    const shell: ImportShell = { vertices: [[0, 0, 5]], edges: [{ from: 0, to: 0 }], faces: [], fallback: fallback.map((outer) => ({ outer })) };
    return {
        irVersion: 1, units: { unit: 'mm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'part', faces: [{ outer: square(1000) }] }, { id: 'flank', faces: [], shells: [shell] }],
    };
}

describe('a refused shell\'s fallback, checked at the model\'s scale', () => {
    // The oracle's grid here is 1e-6 of the model's diagonal (about 1.4e-3); these sides are 1e-5.
    const short = 1e-5;
    const fallback: Vec3[][] = [
        // A quad with one side far shorter than the grid: a triangle once it is drawn in.
        [[0, 0, 5], [1, 0, 5], [1, 1, 5], [1 - short, 1, 5]],
        // A sliver triangle: two of its corners one point; left out.
        [[2, 0, 5], [2 + short, 0, 5], [2, 1, 5]],
    ];

    it('passes the oracle, the short side drawn in and the sliver left out', () => {
        const checked = checkThreeDm(model(fallback), 0);
        expect(checked.oracle.checks.filter((c) => c.status === 'fail')).toEqual([]);
        expect(checked.kept).toBeDefined();
        const flank = checked.kept!.definitions.find((d) => d.id === 'flank')!;
        expect(flank.faces.map((f) => f.outer.length)).toEqual([3]);
    });

    it('counts the shell it faceted, so the build reports it as one it faceted itself (ABC 00078195)', () => {
        const checked = checkThreeDm(model(fallback), 0);
        expect(checked.faceted).toBe(1);
        expect(checked.kept!.definitions.find((d) => d.id === 'flank')!.oracleFacetedShells).toBe(1);
        const built = buildCheckedThreeDm(checked);
        expect(built.built!.find((b) => b.id === 'flank')!.oracleFacetedShells).toBe(1);
        // The corpus metric and signature: a host test.
    });
});
