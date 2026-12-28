/**
 * Offset (push) of a curved face of an open sheet, pushed in: there is no
 * solid behind the face to carve. A freeform face is moved in with a wall
 * along each edge, as it is moved out, and as a flat face of an open sheet
 * is (`carveOnOpenSheetGrows`; ABC 0007-00073035, a two-face freeform
 * sheet). The carve itself, which any other curved face still reaches, ran
 * the exact Boolean on the sheet, which refused for an unbalanced seam and
 * reached the user as "would turn the curved faces into facets"; it says
 * why, before any Boolean.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { onOpenSheet } from '../half-edge/ShellParts';
import { buildTwoFaceBump } from '../half-edge/TrimmedNurbsFace.testutil';
import { meshVerbContext } from '../commands/MeshHistory';
import { validateMesh } from '../half-edge/MeshValidator';
import { offsetFaceNormal } from '../half-edge/OffsetFaceBoundary';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { carvePocketIntoSolid } from './OffsetCarvePocket';
import type { OffsetNotice } from './OffsetStepEnv';

beforeAll(async () => { await loadKernel(); }, 60_000);

describe('Offset (push) of a curved face of an open sheet, pushed in', () => {
    it('a freeform face moves in, a wall along each of its edges, the face beside it left alone', async () => {
        const mesh = new HalfEdgeMesh();
        buildTwoFaceBump(mesh);
        const [face, beside] = [...mesh.faces.values()];
        const edges = mesh.getFaceHalfEdges(face, 'outer').length, other = beside.id;
        const by = offsetFaceNormal(mesh, face).normalize().multiplyScalar(-0.1);
        const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position.clone().add(by));
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: -0.1 });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(2 + edges);
        expect(mesh.faces.has(other)).toBe(true);
        for (const c of corners) expect([...mesh.vertices.values()].some((v) => v.position.distanceTo(c) < 1e-9)).toBe(true);
    });

    it('the carve is refused as a curved push of an open surface, the sheet untouched', () => {
        const mesh = new HalfEdgeMesh();
        buildTwoFaceBump(mesh);
        const face = [...mesh.faces.values()][0];
        expect(onOpenSheet(mesh, face)).toBe(true);
        const before = JSON.stringify(mesh.toJSON());
        const said: OffsetNotice[] = [];
        const env = { notify: (n: OffsetNotice) => { said.push(n); }, formatDistance: String };
        expect(carvePocketIntoSolid(mesh, face, -0.1, new Vector3(), env)).toBe(false);
        expect(said.map((n) => n.code)).toEqual(['curved-pull-unsupported']);
        expect(said[0].message).toMatch(/open surface/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
