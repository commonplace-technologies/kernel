/**
 * A face the validator still refuses once it is built from its triangles,
 * unmerged, is left out: the rest of the piece is built without it, and
 * the face is reported as a refused piece. The validator is made to
 * refuse every face with a corner at (9, 9, 0), a stand-in for a fault
 * no small sheet reproduces; and to find the first two faces with a corner
 * at (9, 9, 9) against each other (`Faces a and b: …`), as its
 * zero-dihedral fold check names a pair (ABC 67615's Cap Left).
 */
import { describe, it, expect, vi } from 'vitest';
import type { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';

vi.mock('../../half-edge/MeshValidator', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../half-edge/MeshValidator')>();
    return {
        ...actual,
        validateMesh: (mesh: HalfEdgeMesh, ...rest: Parameters<typeof actual.validateMesh> extends [unknown, ...infer R] ? R : never) => {
            const errors = actual.validateMesh(mesh, ...rest);
            for (const f of mesh.faces.values()) {
                if (mesh.getFaceVertices(f).some((v) => v.position.x === 9 && v.position.y === 9 && v.position.z === 0)) errors.push(`Face ${f.id}: refused for the test`);
            }
            const pair = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).some((v) => v.position.x === 9 && v.position.y === 9 && v.position.z === 9));
            if (pair.length >= 2) errors.push(`Faces ${pair[0].id} and ${pair[1].id}: refused together for the test`);
            return errors;
        },
    };
});

const { buildDefinitions } = await import('./buildFromImportIR');
const { validateMesh } = await import('../../half-edge/MeshValidator');

describe('buildDefinitions — a face refused alone', () => {
    it('leaves the refused face out and builds the rest of its piece', () => {
        const [b] = buildDefinitions({
            irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
            definitions: [{ id: 'd', name: 'Part', faces: [
                { outer: [[0, 0, 0], [8, 0, 0], [8, 8, 0], [0, 8, 0]] },
                { outer: [[8, 0, 0], [9, 9, 0], [8, 8, 0]] },
            ] }],
        }, { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true, builtFaces: 1 });
        expect(b.refusedPieces).toEqual([{ reason: 'validator', detail: expect.stringContaining('refused for the test'), faces: 1 }]);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('leaves out both faces a check finds against each other, and the solid comes in open', () => {
        const [b] = buildDefinitions({
            irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
            definitions: [{ id: 'd', name: 'Part', faces: [
                { outer: [[0, 0, 0], [0, 8, 0], [8, 0, 0]] },
                { outer: [[0, 0, 0], [8, 0, 0], [9, 9, 9]] },
                { outer: [[8, 0, 0], [0, 8, 0], [9, 9, 9]] },
                { outer: [[0, 8, 0], [0, 0, 0], [9, 9, 9]] },
            ] }],
        }, { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true, builtFaces: 2 });
        expect(b.refusedPieces).toEqual([{ reason: 'validator', detail: expect.stringContaining('refused together for the test'), faces: 2 }]);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });
});
