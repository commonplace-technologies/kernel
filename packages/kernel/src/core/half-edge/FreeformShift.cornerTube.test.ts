/**
 * `shiftFreeformFace` keeps the trim tube of the face's corners. The shift
 * leaves the source loop where it was, now between each wall and the face
 * beside it, and moves the trims (ADR-126) to the copy: the corners lost
 * the tube their edges' trims gave them (ADR-041(b)). An imported edge
 * beside the face (a patch-intersection curve, ABC 00062345) ends within
 * that tube of the corner, 2e-10 off against a 5e-11 band, so the pushed
 * part was refused `offset.invalid-result`. Where such a curve ends at a
 * corner, the tube is kept as the corner's own tolerance (ADR-126 D8), up
 * to the cap rule 35 sets; elsewhere it is not (a corner with a tolerance
 * of its own must lie within it of each flat face at it, rule 35, which
 * an imported corner need not: ABC 0007-00074482).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { shiftFreeformFace } from './FreeformShift';
import { vertexTubes } from './ParametricTrim';
import { vertexTolerance } from './ToleranceOps';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { LENS } from './FreeformShift.lens.testutil';
import { TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';
import type { PatchIntersectionCurve } from './EdgeCurve';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

/** A curve of the `patch-intersection` kind for a wire: only its kind is read here. */
const imported = { type: 'patch-intersection', surfaces: [], nodes: [], points: [] } as unknown as PatchIntersectionCurve;

function shifted(withCurveAt: boolean) {
    const host = new HalfEdgeMesh();
    host.fromJSON(LENS as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    const face = host.faces.get('pc9lugti_gf')!;
    const corners = host.getFaceVertices(face);
    const before = vertexTubes(host);
    const widths = corners.map((v) => before.get(v) ?? 0);
    // The cap on the part as it was, which the shift only widens.
    const cap = TOLERANCE_CAP_REL * new Box3().setFromPoints(corners.map((v) => v.position)).getSize(new Vector3()).length();
    if (withCurveAt) {
        const { edge } = host.makeEdgeVertex(corners[0], corners[0].position.clone().add(new Vector3(0, -1e-3, 0)));
        edge.curve = edge.twin!.curve = imported;
    }
    const ok = [1, -1].some((s) => {
        try { shiftFreeformFace(host, face, new Vector3(0, 0, s * 4e-4)); return true; } catch { return false; }
    });
    return { host, corners, widths, cap, ok };
}

describe('shiftFreeformFace and the corners it leaves', () => {
    it('keeps a corner as wide as its trim tube was where an imported curve ends', () => {
        const { host, corners, widths, cap, ok } = shifted(true);
        expect(ok).toBe(true);
        // The lens's far edge has a trim 1.0e-6 wide and no tolerance of its own.
        expect(Math.min(...widths)).toBeGreaterThan(1e-6);
        expect(vertexTubes(host).get(corners[0]) ?? 0).toBeLessThan(Math.min(widths[0], cap));
        expect(vertexTolerance(corners[0])).toBeGreaterThanOrEqual(Math.min(widths[0], cap));
        expect(corners[1].tol).toBeUndefined();
    });

    it('stores nothing at a corner no such curve ends at', () => {
        const { corners, ok } = shifted(false);
        expect(ok).toBe(true);
        for (const v of corners) expect(v.tol).toBeUndefined();
    });
});
