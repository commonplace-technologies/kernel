/**
 * Fold with flex (`allowedStrain`): a sheet that locks rigid folds a
 * little further, no edge past the allowed strain; each edge's strain is
 * kept on the edge (and in the file), so folding back to flat returns the
 * flat sheet; at allowed strain 0 nothing changes.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { fold } from './foldVerb';
import { activeMesh } from './VerbCore';
import '../arrangement/ArrangementFaceSync';

/** A square of four triangles round an off-center vertex: three of its creases hold it flat, rigid. */
function fanDoc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; vs: Vertex[]; crease: (a: number, b: number) => string } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const vs = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0.1, 0.2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[4], vs[i]);
    const crease = (a: number, b: number) => {
        const m = activeMesh(ctx);
        const h = [...m.halfEdges.values()].find((e) => e.vertex.id === vs[b].id && e.twin?.vertex.id === vs[a].id)!;
        return h.id;
    };
    return { ctx, mesh, vs, crease };
}

const faces = (ctx: MeshHostContext) => kernelQuery(activeMesh(ctx))!.faceIds();

describe('fold with allowedStrain', () => {
    it('folds a sheet that locks rigid, within the allowed strain, and keeps each edge\'s strain', async () => {
        const { ctx, crease } = fanDoc();
        const angles = [{ edgeId: crease(4, 0), degrees: 35 }, { edgeId: crease(4, 1), degrees: 0 }];
        const rigid = await fold(ctx, { faceIds: faces(ctx), angles });
        expect(rigid.ok).toBe(false);
        if (!rigid.ok) expect(rigid.error?.code).toBe('locked');

        const r = await fold(ctx, { faceIds: faces(ctx), angles, allowedStrain: 0.03 });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.angles[kernelQuery(activeMesh(ctx))!.edgeIdOf(crease(4, 0))!]).toBeGreaterThan(3);
        expect(r.value!.sheet).toBe('strained');
        expect(r.value!.strain).toBeGreaterThan(1e-4);
        expect(r.value!.strain).toBeLessThanOrEqual(0.03 + 1e-9);
        const strains = Object.values(r.value!.edgeStrains ?? {});
        expect(strains.length).toBeGreaterThan(0);
        expect(Math.max(...strains.map(Math.abs))).toBeCloseTo(r.value!.strain!, 12);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        // Kept on both halves, and in the file.
        const q = kernelQuery(mesh)!;
        for (const [id, s] of Object.entries(r.value!.edgeStrains!)) {
            expect(q.edge(id)!.foldStrain).toBe(s);
            const e = mesh.halfEdges.get(id)!;
            expect(e.twin!.foldStrain).toBe(s);
            const p = q.edgeLength(id)! / (1 + s);
            expect(p).toBeGreaterThan(0);
        }
        const back = kernelQuery((() => { const m = new HalfEdgeMesh(); meshFromJSON(m, meshToJSON(mesh)); return m; })())!;
        for (const [id, s] of Object.entries(r.value!.edgeStrains!)) expect(back.edge(id)!.foldStrain).toBe(s);
    });

    it('folds back to flat with no strain left', async () => {
        const { ctx, crease } = fanDoc();
        const angles = [{ edgeId: crease(4, 0), degrees: 35 }, { edgeId: crease(4, 1), degrees: 0 }];
        const start = new Map([...activeMesh(ctx).vertices.values()].map((v) => [v.id, v.position.clone()]));
        expect((await fold(ctx, { faceIds: faces(ctx), angles, allowedStrain: 0.03 })).ok).toBe(true);
        const q = kernelQuery(activeMesh(ctx))!;
        const flat = [...new Set(faces(ctx).flatMap((f) => q.face(f)!.edgeIds))].filter((e) => q.edge(e)!.faceIds.length === 2).map((edgeId) => ({ edgeId, degrees: 0 }));
        const r = await fold(ctx, { faceIds: faces(ctx), angles: flat, whole: true, allowedStrain: 0.03 });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.outcome).toBe('reached');
        expect(r.value!.sheet).toBe('kept');
        expect(r.value!.strain).toBe(0);
        const mesh = activeMesh(ctx);
        for (const h of mesh.halfEdges.values()) expect(h.foldStrain).toBeUndefined();
        // The flat sheet: every edge its first length (the ground panel held, the rest back in place).
        for (const [id, p] of start) expect(mesh.vertices.get(id)!.position.distanceTo(p)).toBeLessThan(1e-9);
    });

    it('undoes as one step, strains and all', async () => {
        const { ctx, crease } = fanDoc();
        const angles = [{ edgeId: crease(4, 0), degrees: 35 }, { edgeId: crease(4, 1), degrees: 0 }];
        expect((await fold(ctx, { faceIds: faces(ctx), angles, allowedStrain: 0.03 })).ok).toBe(true);
        ctx.commandManager.undo();
        for (const h of activeMesh(ctx).halfEdges.values()) expect(h.foldStrain).toBeUndefined();
    });

    it('refuses flex with bend', async () => {
        const { ctx, crease } = fanDoc();
        const r = await fold(ctx, { faceIds: faces(ctx), angles: [{ edgeId: crease(4, 0), degrees: 20 }], allowedStrain: 0.01, bend: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error?.code).toBe('not-flexible');
    });
});
