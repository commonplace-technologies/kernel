/**
 * A sheet's face pushed into a solid joins it (decision 2026-11-25), whichever
 * way it is pushed: a sheet has no inside, so a push of either sign grows a
 * solid out of it. The rule that a push straight in joins nothing (a push
 * into a solid only shrinks it, decision 2026-12-19) is for faces of solids.
 */
import { describe, expect, it } from 'vitest';
import { draw, MeshHistory, offset } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { findSolidShells } from '../half-edge/DisjointShells';
import { kernelQuery } from '../half-edge/KernelQuery';
import { meshVerbContext } from '../kernelApi';

describe('a sheet pushed down into a slab', () => {
    it('joins the slab, whichever way the sheet faces', async () => {
        const history = new MeshHistory();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh, history);
        const slab = await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[-20, -20, 0], [20, -20, 0], [20, 20, 0], [-20, 20, 0]] }, height: 1 });
        expect(slab.ok).toBe(true);
        // A square floating 2 above the slab's top, far from its edges.
        expect((await draw.rectangle(ctx, { corners: [[0, 0, 3], [1, 0, 3], [1, 1, 3], [0, 1, 3]] })).ok).toBe(true);
        const sheet = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 3) < 1e-12))!;
        const up = kernelQuery(mesh)!.face(sheet.id)!.normal[2] > 0;
        // Pushed down 2.5: through the 2 of air, then 0.5 into the slab.
        const pushed = await offset(ctx, { mode: 'push', faceIds: [sheet.id], distance: up ? -2.5 : 2.5 });
        expect(pushed.ok).toBe(true);
        expect(findSolidShells(mesh).solids).toHaveLength(1);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The slab with the 1 × 1 post standing 2 out of its top.
        expect(computeSignedVolume(mesh)).toBeCloseTo(1600 + 2, 6);
    });
});
