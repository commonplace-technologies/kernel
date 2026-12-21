/**
 * The imprint on commit and an open face lying on a curved face of its own
 * shell.
 *
 * A sheet bounded by a circle's arc shares that arc with the top of a
 * prism hanging below it. Pushed down a little, the sheet's wall along the
 * arc (a strip of cylinder) stands on the top of the prism's curved wall,
 * facing it. The imprint cuts the prism's wall where the strip ends, and
 * the strip and the piece it lies on then have the same boundary and the
 * same area: rule 36 reads two coincident faces in one shell. Step 3 of the
 * imprint removes a copy like it when both faces are flat; a curved pair is
 * a copy where rule 36 reads one.
 *
 * The fixture is the mesh just after the push and before the imprint, with
 * the push's subject.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';
import { coincidentFacesImplOrNull, loadCoincidentFaces } from './CoincidentFacesCore';
import fixture from './CommitImprint.curvedCopy.fixture.json';

describe('commit imprint: a curved copy in its own shell', () => {
    beforeAll(async () => {
        await loadCommitImprint();
        await loadCoincidentFaces();
    });

    it('leaves no coincident faces after a strip is pushed onto a curved wall', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture.mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        expect(validateMesh(mesh)).toEqual([]);
        commitImprintImplOrNull()!.imprintCommitted(mesh, fixture.subject);
        expect(coincidentFacesImplOrNull()!.coincidentFacePairs(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
    });
});
