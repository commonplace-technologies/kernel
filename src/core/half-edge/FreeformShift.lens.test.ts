/**
 * `freeformSweep` on a face of two edges, one of them tolerant: a lens cut
 * from an imported part (ABC 00068663), the trimmed patch bounded by two
 * Bézier edges that join the same two corners. Its far copy must pair each
 * edge with its own copy (two copies join the same corners, so the corners
 * alone cannot tell them apart), and an imported edge's tolerance must
 * travel with its copy (ADR-126), or the sweep's wall leaves the copy's
 * ends a gap the validator rejects. The lens's other face is left out to
 * keep the fixture small (its patch is 644 × 4); it is not swept.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { freeformSweep } from './FreeformShift';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { LENS } from './FreeformShift.lens.testutil';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

describe('freeformSweep on a lens of two tolerant edges', () => {
    it('pairs each edge with its own copy and keeps its tolerance', () => {
        const host = new HalfEdgeMesh();
        host.fromJSON(LENS as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const face = host.faces.get('pc9lugti_gf')!;
        const sweeps = [1, -1].map((s) => freeformSweep(host, face, new Vector3(0, 0, s * 4e-4)));
        const sweep = sweeps.find((m) => m !== null);
        expect(sweep).toBeTruthy();
        if (!sweep) return;
        expect(validateMesh(sweep, '+1', { expectClosed: true })).toEqual([]);
        const tolerant = [...sweep.halfEdges.values()].filter((h) => (h.tol ?? 0) > 0);
        // The source edge and its copy, both halves each.
        expect(tolerant.length).toBeGreaterThanOrEqual(4);
    });
});
