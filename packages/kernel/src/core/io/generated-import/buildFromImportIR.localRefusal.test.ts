/**
 * `buildDefinitions(ir, { allowOpen: true })` keeps what it can of an
 * open piece: two sheets that touch at a corner come apart there without
 * pinching an opening, and a face the validator refuses (a facet folded
 * back over its neighbors) is built from its triangles, unmerged, so the
 * rest of the piece is not refused with it. Found on NIST CTC 02's
 * faceted fallback (9,338 facets), which was refused whole.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDefinitions } from './buildFromImportIR';
import type { ImportFace, ImportIR, Vec3 } from './ImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

const ir = (faces: ImportFace[]): ImportIR => ({
    irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{ id: 'd', name: 'Part', faces }],
});
const tri = (...p: Vec3[]): ImportFace => ({ outer: p });

describe('buildDefinitions — open pieces are refused locally', () => {
    it('splits a corner a piece touches itself at without pinching its opening', () => {
        // A ring of cells round a missing middle, cut so its two ends touch
        // only at the corner (2, 1). At that corner, the end cell's two
        // triangles share the edge to (3, 2): once the corner is copied for
        // that end, the edge must stay shared.
        const cell = (x: number, y: number, z = 0): ImportFace[] => [
            tri([x + 1, y + 1, z], [x, y, z], [x + 1, y, z]),
            tri([x + 1, y + 1, z], [x, y + 1, z], [x, y, z]),
        ];
        const end = [
            tri([2, 1, 0], [3, 1, 0], [3, 2, 0]),
            tri([2, 1, 0], [3, 2, 0], [2, 2, 0]),
        ];
        const [b] = buildDefinitions(ir([
            ...cell(1, 0), ...cell(0, 0), ...cell(0, 1), ...cell(0, 2), ...cell(1, 2), ...cell(2, 2), ...end,
        ]), { allowOpen: true });
        expect(b.refusedPieces).toEqual([]);
        expect(b).toMatchObject({ status: 'built', open: true, splitCorners: 1 });
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('builds a flat sheet with a folded facet instead of refusing it, unfolded', () => {
        // A 3 × 3 grid of facets whose middle vertex (1, 1) is pulled past
        // (2, 1): the facets on one side of it fold back over the others.
        // The sheet's outline is still its square, so it is triangulated
        // again from that (`foldedTriangles.ts`): one face, no fold.
        const g = (x: number, y: number): Vec3 => (x === 1 && y === 1 ? [2.4, 1.2, 0] : [x, y, 0]);
        const faces: ImportFace[] = [];
        for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) {
            faces.push(tri(g(x, y), g(x + 1, y), g(x + 1, y + 1)), tri(g(x, y), g(x + 1, y + 1), g(x, y + 1)));
        }
        // A separate sheet in the same definition, built either way.
        faces.push(tri([0, 0, 5], [1, 0, 5], [0, 1, 5]));
        const [b] = buildDefinitions(ir(faces), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b.refusedPieces).toEqual([]);
        expect(validateMesh(b.mesh!, '+1', { checkCoplanarFold: true })).toEqual([]);
        expect(b).toMatchObject({ unfolded: 1, builtFaces: 2 });
    });

    it('keeps rebuilding while faces are left out, however many rounds only unmerge them', () => {
        // Six facets of ABC 0007 78764's faceted Part 1 (13,144 facets):
        // a region stated twice, then a face refused for an edge running
        // back along itself (rule 43), each found only once the one
        // before is left out. Counting every rebuild, not every leave-out,
        // ran out of rounds and refused the whole part. With its seams
        // closed (two corners within the linear tolerance joined), the face
        // that ran back along itself is a sliver (7.6e-12 of 3.8e-7) doubled
        // back on itself, and is left out with the seams (`closeSeams`).
        const faces = JSON.parse(readFileSync(new URL('./buildFromImportIR.leaveOuts.fixture.json', import.meta.url), 'utf-8')) as ImportFace[];
        const [b] = buildDefinitions(ir(faces), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b).toMatchObject({ twiceStated: 1, refusedPieces: [], closedSeams: 2 });
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });
});
