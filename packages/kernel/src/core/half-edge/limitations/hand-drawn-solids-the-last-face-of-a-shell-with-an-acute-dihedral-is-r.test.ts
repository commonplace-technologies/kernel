// Regression for docs/limitations/retired/hand-drawn-solids-the-last-face-of-a-shell-with-an-acute-dihedral-is-r.md
import { describe, it, expect } from 'vitest';
import { Matrix4 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { drawSolidCensus, ROTATED_OFF_ORIGIN } from './shared.testutil';

// The last face of a closed shell has a face on the far side of every one
// of its edges, so `detectFace`'s outer-boundary rule (written for a FLAT
// mesh's outline: "all twins face-bound and one neighbor anti-parallel")
// tested it, and rejected it whenever a neighbor's normal was more than
// ~96° from its own, i.e. at any dihedral angle under ~84°: a
// tetrahedron's fourth face never closed. Closed by counting an
// anti-parallel neighbor of a flat candidate only when it lies in the
// candidate's plane (the flat-outline signature, `OutlinePlane`).
describe('regression: the last face of a shell with an acute dihedral is rejected as an outer boundary — CLOSED 2026-10-15', () => {
    const TET: [number, number, number][] = [[0, 0, 0], [3, 0, 0], [1, 2.5, 0], [1.2, 0.9, 2.7]];
    const BASE_FIRST: [number, number][] = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];

    it('closes all four faces, in every frame', () => {
        for (const frame of [new Matrix4(), ROTATED_OFF_ORIGIN]) {
            const { mesh, census } = drawSolidCensus(TET, BASE_FIRST, frame);
            expect(census).toEqual(['012', '013', '023', '123']);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        }
    });

    it('control: a flat sheet still gets no face on its back', () => {
        const SQUARE: [number, number, number][] = [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]];
        const { mesh, census } = drawSolidCensus(SQUARE, [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]], ROTATED_OFF_ORIGIN);
        expect(census).toEqual(['012', '023']);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
