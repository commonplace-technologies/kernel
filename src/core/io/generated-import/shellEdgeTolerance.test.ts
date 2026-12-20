/**
 * ADR-126 H0 for a flat face (`shellEdgeTolerance.ts`): an edge that has
 * a tolerance has its deviation from each flat face at it counted too,
 * however small, as rule 35 measures it against that face in the band of
 * the face's own extent. ABC 0007 77139: an edge tolerant from its trim
 * stood 1.2e-8 off a face 7e-3 across in a part 0.08 across, with a
 * tolerance of 2.2e-9; the built shell failed rule 35, and the part came
 * in as facets.
 */
import { describe, expect, it } from 'vitest';
import type { ImportShell, Vec3 } from './ImportIR';
import { shellEdgeTolerances } from './shellEdgeTolerance';

type ShellFace = ImportShell['faces'][number];

/**
 * A square face `size` across with one corner `lift` off its plane, in a
 * shell whose far vertex makes it 0.17 across. Edge 1 (to the lifted
 * corner) also bounds a trimmed face whose trim stands `trimTol` off it.
 */
function shell(size: number, lift: number, trimTol: number): ImportShell {
    const vertices: Vec3[] = [[0, 0, 0], [size, 0, 0], [size, size, lift], [0, size, 0], [0.1, 0.1, 0.1], [size, 0, -size]];
    const edges = [...[0, 1, 2, 3].map((i) => ({ from: i, to: (i + 1) % 4 })), { from: 2, to: 5 }, { from: 5, to: 1 }];
    const flat: ShellFace = { loops: [[0, 1, 2, 3]] };
    const trimmed = {
        surface: {} as ShellFace['surface'],
        loops: [[-2, 4, 5]],
        trims: [[{ tolerance: trimTol }, { tolerance: 0 }, { tolerance: 0 }]],
    } as unknown as ShellFace;
    return { vertices, edges, faces: [flat, trimmed] };
}

describe('shellEdgeTolerances — a tolerant edge on a small flat face', () => {
    it('counts its deviation from the flat face, though within the shell\'s band', () => {
        // The corner stands about 5e-9 off the face's fitted plane: within the shell's band (1e-6 of 0.17), past the trim's 1e-10.
        const tols = shellEdgeTolerances(shell(0.007, 2e-8, 1e-10));
        expect(tols[1]).toBeGreaterThan(1e-9);
    });

    it('gives an edge with no tolerance none for a deviation within the shell\'s band', () => {
        const tols = shellEdgeTolerances(shell(0.007, 2e-8, 1e-10));
        expect(tols[0]).toBeUndefined();
        expect(tols[3]).toBeUndefined();
    });
});
