/**
 * ADR-126 H0 for a flat face (`shellEdgeTolerance.ts`): an edge's
 * deviation from its face's plane is counted past the face's own
 * planarity band, the band rule 35 reads the face by, not the shell's.
 * ABC 0007 77139: a vertex 5.4e-8 off a face 7e-3 across, in a part 0.1
 * across; within the shell's band it was not counted, and the built
 * shell failed rule 35, so the part came in as facets.
 */
import { describe, expect, it } from 'vitest';
import type { ImportShell, Vec3 } from './ImportIR';
import { shellEdgeTolerances } from './shellEdgeTolerance';

/** A square face `size` across with one corner `lift` off its plane, in a shell whose far vertex makes it 0.17 across. */
function shell(size: number, lift: number): ImportShell {
    const vertices: Vec3[] = [[0, 0, 0], [size, 0, 0], [size, size, lift], [0, size, 0], [0.1, 0.1, 0.1]];
    const edges = [0, 1, 2, 3].map((i) => ({ from: i, to: (i + 1) % 4 }));
    return { vertices, edges, faces: [{ loops: [[0, 1, 2, 3]] }] };
}

describe('shellEdgeTolerances — a small flat face in a large shell', () => {
    it('counts a deviation past the face\'s own band, though within the shell\'s', () => {
        const tols = shellEdgeTolerances(shell(0.007, 2e-7));
        // The corner stands about 5e-8 off the face's fitted plane: past the face's band (1e-6 of 0.0099), within the shell's (1e-6 of 0.17).
        const counted = tols.filter((t): t is number => t !== undefined);
        expect(counted.length).toBeGreaterThan(0);
        for (const t of counted) expect(t).toBeGreaterThan(1e-8);
    });

    it('counts none within the face\'s own band', () => {
        expect(shellEdgeTolerances(shell(0.007, 1e-9)).every((t) => t === undefined)).toBe(true);
    });
});
