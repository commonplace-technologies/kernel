/**
 * Plan 102 S2 — an import that keeps its source file's faces merges only
 * within one source face: an edge dividing two coplanar faces stays, and
 * each face's own triangles still become one face.
 */
import { describe, it, expect } from 'vitest';
import type { ImportIR, Vec3 } from './ImportIR';
import { buildDefinitions } from './buildFromImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

// Two squares side by side in one plane, and an L beside them (earcut
// cuts it into several triangles).
const p = (x: number, y: number): Vec3 => [x, y, 0];
const sheet: ImportIR = {
    irVersion: 1, units: { unit: 'in', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{
        id: 'sheet',
        faces: [
            { outer: [p(0, 0), p(10, 0), p(10, 10), p(0, 10)] },
            { outer: [p(10, 0), p(20, 0), p(20, 10), p(10, 10)] },
            { outer: [p(30, 0), p(40, 0), p(40, 4), p(34, 4), p(34, 10), p(30, 10)] },
        ],
    }],
};

describe('keeping the source file\'s faces (plan 102 S2)', () => {
    it('keeps the edge between two coplanar faces, and builds each face as one', () => {
        const [built] = buildDefinitions(sheet, { allowOpen: true, keepSourceFaces: true });
        expect(built.status).toBe('built');
        expect(built.builtFaces).toBe(3);
        expect(validateMesh(built.mesh!, '+1', { expectClosed: false })).toEqual([]);
    });

    it('joins them without it, as before', () => {
        const [built] = buildDefinitions(sheet, { allowOpen: true });
        expect(built.builtFaces).toBe(2);
    });
});
