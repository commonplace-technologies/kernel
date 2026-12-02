// Regression for docs/limitations/live/a-closed-result-whose-faces-overlap-or-fold-is-named-not-resolved.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';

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
        sweepProfileAlongPath(mesh, prof, [b.edge, c.edge, d.edge], { tightPath: 'keep' });
        return { mesh, impl: mod.COMMIT_IMPRINT_IMPL };
    }

    it('today: faces overlapping across an area and faces whose rulings cross are found; nothing is cut, the solid stays as built', async () => {
        const { mesh, impl } = await uTurnSweep();
        const before = JSON.stringify(mesh.toJSON());
        const ids = [...mesh.faces.keys()];
        const r = impl.resolveSelfCrossings(mesh, ids);
        expect(r.found.some((c) => c.kind === 'overlap')).toBe(true);
        expect(r.found.some((c) => c.kind === 'rulings')).toBe(true);
        expect(r.cutFaces).toBe(0);
        expect(r.reported.length).toBeGreaterThan(0);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(validateMesh(mesh)).toEqual([]);
    }, 600_000);

    it.fails('SHOULD be composed as the solid its surface encloses, so it no longer crosses itself (flip when overlapping or folded faces are resolved)', async () => {
        const { mesh, impl } = await uTurnSweep();
        impl.resolveSelfCrossings(mesh, [...mesh.faces.keys()]);
        expect(impl.findSelfCrossings(mesh, [...mesh.faces.keys()])).toEqual([]);
    }, 600_000);
});
