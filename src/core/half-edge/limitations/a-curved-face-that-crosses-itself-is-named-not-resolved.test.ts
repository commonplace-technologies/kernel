// Regression for docs/limitations/live/a-curved-face-that-crosses-itself-is-named-not-resolved.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';

describe('regression: a curved face that crosses itself is named, not resolved (ADR-108 Layer 4, 2026-12-06)', () => {
    /** A unit circle swept up 10, over a half turn of radius 0.5 and back down: its torus patches run through themselves. */
    async function bentPipe() {
        const { loadCommitImprint } = await import('../CommitImprintCore');
        const mod = await loadCommitImprint();
        const { loadDevelopedArcEvaluator } = await import('../DevelopedArcCore');
        const { loadHostPatchImpl } = await import('../HostPatchCore');
        await loadDevelopedArcEvaluator();
        await loadHostPatchImpl();
        const { sweepProfileAlongPath } = await import('../Sweep');
        const mesh = new HalfEdgeMesh();
        const R = 0.5;
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 0, 10));
        const c = mesh.addVertex(new Vector3(2 * R, 0, 10));
        const d = mesh.addVertex(new Vector3(2 * R, 0, 0));
        const directed = (he: HalfEdge, to: Vector3) => (he.vertex.position.distanceTo(to) < 1e-12 ? he : he.twin!);
        const path = [
            directed(mesh.makeFaceEdge(a, b, true), b.position),
            directed(mesh.makeArcEdge(b, c, {
                type: 'arc', center: new Vector3(R, 0, 10), normal: new Vector3(0, 1, 0), radius: R,
                startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(-1, 0, 0),
            }), c.position),
            directed(mesh.makeFaceEdge(c, d, true), d.position),
        ];
        const prof = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1)).face;
        sweepProfileAlongPath(mesh, prof, path, { tightPath: 'keep' });
        return { mesh, impl: mod.COMMIT_IMPRINT_IMPL };
    }

    it('today: its crossings are found and named; the shell is not resolved, and stays as built', async () => {
        const { mesh, impl } = await bentPipe();
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        const r = impl.resolveSelfCrossings(mesh, [...mesh.faces.keys()]);
        expect(r.found.length).toBeGreaterThan(0);
        expect(r.resolved).toBe(0);
        expect(r.reported.length).toBeGreaterThan(0);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 600_000);

    it.fails('SHOULD be resolved as the solid its surface encloses, so it no longer crosses itself (flip when a face is cut along its own crossing)', async () => {
        const { mesh, impl } = await bentPipe();
        impl.resolveSelfCrossings(mesh, [...mesh.faces.keys()]);
        expect(impl.findSelfCrossings(mesh, [...mesh.faces.keys()])).toEqual([]);
    }, 600_000);
});
