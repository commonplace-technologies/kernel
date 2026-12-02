/**
 * Validator rule 30 reports a stored radial ring that reaches a half-edge
 * with no face; it never throws (the tool soak, 2026-11-25).
 *
 * Rule 30 has run by default on a mesh that stores a radial ring since an
 * earlier change. Its face-side walk read every member of an edge's stored ring as
 * face-bearing, and a ring that reached a face-less half (a corruption
 * rule 29 names) threw `TypeError: Cannot read properties of null` out of
 * `validateMesh`: the tool soak's minimizer, validating a gesture's
 * result, aborted, and every change's soak gate with it.
 */
import { describe, expect, it } from 'vitest';
import { validateMesh } from './MeshValidator';
import { boxWithFin, RADIAL_FRAMES } from './RadialFixtures.testutil';

describe('rule 30 on a radial ring that reaches a face-less half-edge', () => {
    it('reports it, and does not throw', () => {
        const { mesh, sheets } = boxWithFin(RADIAL_FRAMES['axis-aligned']);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        // The fin's half on the shared edge loses its face (the sheet is torn out by hand).
        const sheet = sheets[0];
        for (const h of mesh.getFaceHalfEdges(sheet)) h.face = null;
        mesh.faces.delete(sheet.id);
        let errors: string[] = [];
        expect(() => { errors = validateMesh(mesh, '+1'); }).not.toThrow();
        expect(errors.length).toBeGreaterThan(0);
    });
});
