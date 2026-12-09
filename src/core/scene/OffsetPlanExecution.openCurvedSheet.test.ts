/**
 * Offset (push) of a curved face of an open sheet, pushed in: there is no
 * solid behind the face to carve, and a grown segment behind a curved face
 * is not built (`carveOnOpenSheetGrows` grows flat faces only). The carve
 * ran the exact Boolean on the sheet, which refused for an unbalanced seam
 * and reached the user as "would turn the curved faces into facets" (ABC
 * 0007 00073035, a two-face freeform sheet). It now says why, before any
 * Boolean.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { onOpenSheet } from '../half-edge/ShellParts';
import { buildTwoFaceBump } from '../half-edge/TrimmedNurbsFace.testutil';
import { carvePocketIntoSolid } from './OffsetPlanExecution';
import type { OffsetNotice } from './OffsetStepEnv';

describe('Offset (push) of a curved face of an open sheet, pushed in', () => {
    it('is refused as a curved push of an open surface, the sheet untouched', () => {
        const mesh = new HalfEdgeMesh();
        buildTwoFaceBump(mesh);
        const face = [...mesh.faces.values()][0];
        expect(onOpenSheet(mesh, face)).toBe(true);
        const before = JSON.stringify(mesh.toJSON());
        const said: OffsetNotice[] = [];
        const env = { notify: (n: OffsetNotice) => { said.push(n); }, formatDistance: String };
        expect(carvePocketIntoSolid(mesh, face, -0.1, new Vector3(), env)).toBe(false);
        expect(said.map((n) => n.code)).toEqual(['offset.curved-push-unsupported']);
        expect(said[0].message).toMatch(/open surface/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
