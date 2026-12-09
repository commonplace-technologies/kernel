// Regression for docs/limitations/retired/a-closed-result-that-crosses-itself-is-named-not-resolved.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../MeshValidator';

describe('regression: a closed result that crosses itself is named, not resolved (ADR-108 Layer 4, 2026-10-15)', () => {
    /** A loft from a square to the same square walked the other way round: its walls run through each other. */
    async function mirroredLoft() {
        const { loadCommitImprint } = await import('../CommitImprintCore');
        const mod = await loadCommitImprint();
        const { loftFaceToProfile } = await import('../Loft');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const mesh = new HalfEdgeMesh();
        const src = handFace(mesh, [new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(1, 1, 0), new Vector3(-1, 1, 0)], () => ({ kind: 'planar' }));
        const loop = mesh.getFaceVertices(src).map((v) => v.position.clone());
        loftFaceToProfile(mesh, src, [loop[0], loop[3], loop[2], loop[1]].map((p) => p.clone().setZ(2)));
        return { mesh, impl: mod.COMMIT_IMPRINT_IMPL };
    }

    it('is resolved as the solid its surface encloses: two lobes meeting along the crossing, so it no longer crosses itself', async () => {
        const { mesh, impl } = await mirroredLoft();
        const r = impl.resolveSelfCrossings(mesh, [...mesh.faces.keys()]);
        expect(r.found).toHaveLength(2);
        expect(r.reported).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(10);
        expect(computeSignedVolume(mesh)).toBeCloseTo(4, 9);
        expect(impl.findSelfCrossings(mesh, [...mesh.faces.keys()])).toEqual([]);
    }, 600_000);
});
