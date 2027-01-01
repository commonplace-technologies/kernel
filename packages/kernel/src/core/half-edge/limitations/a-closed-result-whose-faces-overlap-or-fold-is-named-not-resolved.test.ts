// Regression for docs/limitations/retired/a-closed-result-whose-faces-overlap-or-fold-is-named-not-resolved.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../MeshValidator';

describe('regression: a closed result whose faces overlap or fold is named, not resolved (ADR-108 Layer 4, 2026-11-29)', () => {
    /** A square swept up 10, across 1 and back down 10: the way back overlaps the way up. */
    async function uTurnSweep() {
        const { loadCommitImprint } = await import('../CommitImprintCore');
        const mod = await loadCommitImprint();
        const { sweepProfileAlongPath } = await import('../Sweep');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const mesh = new HalfEdgeMesh();
        const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
        const prof = handFace(mesh, [v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)], () => ({ kind: 'planar' }));
        const a = mesh.addVertex(v3(0, 0, 0));
        const b = mesh.makeEdgeVertex(a, v3(0, 0, 10));
        const c = mesh.makeEdgeVertex(b.vertex, v3(1, 0, 10));
        const d = mesh.makeEdgeVertex(c.vertex, v3(1, 0, 0));
        sweepProfileAlongPath(mesh, prof, [b.edge, c.edge, d.edge], { tightPath: 'one-shell' });
        return { mesh, impl: mod.COMMIT_IMPRINT_IMPL };
    }

    it('is resolved as the solid its surface encloses (the box [−1, 2] × [−1, 1] × [0, 7]), so it no longer crosses itself — CLOSED 2026-12-06', async () => {
        const { mesh, impl } = await uTurnSweep();
        const r = impl.resolveSelfCrossings(mesh, [...mesh.faces.keys()]);
        expect(r.found.some((c) => c.kind === 'overlap')).toBe(true);
        expect(r.found.some((c) => c.kind === 'rulings')).toBe(true);
        expect(r.reported).toEqual([]);
        expect(r.resolved).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(6);
        expect(computeSignedVolume(mesh)).toBeCloseTo(42, 9);
        expect(impl.findSelfCrossings(mesh, [...mesh.faces.keys()])).toEqual([]);
    }, 600_000);
});
