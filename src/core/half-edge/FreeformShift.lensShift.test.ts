/**
 * A rigid shift of a face of two edges (a lens cut from an imported part,
 * ABC 00068663: a trimmed patch bounded by two Bézier edges that join the
 * same two corners). The copy's two edges join the same corners and are
 * still straight when they are matched to their sources, so nearness alone
 * tied, and each could take the other's curve: the moved face's loop then
 * ran its region the other way round in (u, v), and the push was undone as
 * an invalid result (ABC 00068663 and ABC 0007 00070148, a push-out each).
 * Each copy must run the way its source runs.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { shiftFreeformFace } from './FreeformShift';
import { validateMesh } from './MeshValidator';
import { offsetFaceNormal } from './OffsetPlan';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { LENS } from './FreeformShift.lens.testutil';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

describe('a rigid shift of a lens of two edges', () => {
    it.each([[1, 0], [-1, 0], [1, 1], [-1, 1]])('keeps the moved face counter-clockwise in (u, v), shifted %i × 6.7e-3 along its normal, its loop read from edge %i', (s, start) => {
        const host = new HalfEdgeMesh();
        host.fromJSON(LENS as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        expect(validateMesh(host)).toEqual([]);
        const source = host.faces.get('pc9lugti_gf')!;
        // Either edge first: which copy a tie picks depended on the order.
        if (start === 1) source.outerLoop = source.outerLoop!.next;
        // The corpus push's distance: 5% of the part's diagonal, along the face's normal.
        const { face } = shiftFreeformFace(host, source, offsetFaceNormal(host, source).normalize().multiplyScalar(s * 6.676e-3));
        expect(validateMesh(host).filter((e) => e.includes(face.id))).toEqual([]);
    });
});
