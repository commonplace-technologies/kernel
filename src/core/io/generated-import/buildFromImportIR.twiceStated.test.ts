/**
 * A region the soup states twice, triangulated two ways (`twiceStatedFaces.ts`):
 * no triangle repeats another, so only the coplanar merge shows the two
 * faces on one boundary (validator rule 36b). One of the two is kept, an
 * open sheet, where before the whole definition was refused. Thingi10K
 * 338196 writes the wall between two touching parts so.
 */
import { describe, it, expect } from 'vitest';
import type { ImportIR, Vec3 } from './ImportIR';
import { buildDefinitions } from './buildFromImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

function ir(outers: Vec3[][]): ImportIR {
    return {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', notLoaded: [],
        definitions: [{ id: 'd', faces: outers.map((outer) => ({ outer })) }],
        instances: [{ definition: 'd', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
    };
}

const ring: Vec3[] = [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]];
/** The square `ring` as four triangles about its center, facing as `ring` runs. */
const fan: Vec3[][] = ring.map((p, k) => [[1, 0.5, 0.5], p, ring[(k + 1) % 4]]);

describe('buildDefinitions — a region stated twice', () => {
    it('keeps one side of a panel written both sides, triangulated two ways', () => {
        const [b] = buildDefinitions(ir([[...ring].reverse(), ...fan]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true, builtFaces: 1, refusedPieces: [] });
        expect(b.twiceStated).toBeGreaterThan(0);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false })).toEqual([]);
    });

    it('keeps one of a region written twice the same way, triangulated two ways', () => {
        const [b] = buildDefinitions(ir([ring, ...fan]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true, builtFaces: 1, refusedPieces: [] });
        expect(validateMesh(b.mesh!, '+1', { expectClosed: false })).toEqual([]);
    });
});
