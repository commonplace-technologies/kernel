/**
 * Fold with flex (`allowedStrain`): a sheet that locks rigid folds a
 * little further, no edge past the allowed strain; each edge's strain is
 * kept on the edge (and in the file), so folding back to flat returns the
 * flat sheet; at allowed strain 0 nothing changes. A four-sided panel
 * may twist, and is written as two flat triangles when it does.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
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

/**
 * The plain pleated hypar bay: `n` concentric squares on a unit sheet,
 * joined at their corners by the square's diagonals, every panel
 * four-sided (trapezoids) but the center's four triangles; rings marked mountain and valley in turn from the
 * outermost, each corner segment as its inner ring, every mark 180°.
 * Rigid, it cannot leave flat (Demaine et al. 2011).
 */
function plainHyparDoc(n: number): { ctx: MeshHostContext; corners: Vertex[] } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const ring: Vertex[][] = [];
    for (let k = n; k >= 1; k--) ring[k] = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) => mesh.addVertex(new Vector3((x * k) / (2 * n), (y * k) / (2 * n), 0)));
    for (let j = 0; j < 4; j++) mesh.makeFaceEdge(ring[n][j], ring[n][(j + 1) % 4]);
    const marked: [ReturnType<HalfEdgeMesh['makeFaceEdge']>, 'mountain' | 'valley'][] = [];
    for (let k = n - 1; k >= 1; k--) {
        const kind = (n - 1 - k) % 2 === 0 ? 'mountain' : 'valley';
        for (let j = 0; j < 4; j++) marked.push([mesh.makeFaceEdge(ring[k + 1][j], ring[k][j]), kind]);
        for (let j = 0; j < 4; j++) marked.push([mesh.makeFaceEdge(ring[k][j], ring[k][(j + 1) % 4]), kind]);
    }
    const center = mesh.addVertex(new Vector3(0, 0, 0));
    for (let j = 0; j < 4; j++) mesh.makeFaceEdge(ring[1][j], center);
    for (const [h, kind] of marked) { h.crease = { kind, angle: 180 }; h.twin!.crease = { kind, angle: 180 }; }
    return { ctx, corners: ring[n] };
}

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
        // The sheet's strain is its panels' largest principal strain: at least any edge's.
        expect(Math.max(...strains.map(Math.abs))).toBeLessThanOrEqual(r.value!.strain! + 1e-12);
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

    it('folds the plain pleated hypar, which locks rigid, by twisting its four-sided panels', async () => {
        const { ctx, corners } = plainHyparDoc(4);
        const rigid = await fold(ctx, { faceIds: faces(ctx), progress: 0.5 });
        expect(rigid.ok).toBe(false);
        if (!rigid.ok) expect(rigid.error?.code).toBe('locked');

        const panels = faces(ctx).length;
        const r = await fold(ctx, { faceIds: faces(ctx), progress: 0.5, allowedStrain: 0.03 });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.sheet).toBe('strained');
        expect(r.value!.strain).toBeGreaterThan(1e-3);
        expect(r.value!.strain).toBeLessThanOrEqual(0.03 + 1e-9);
        // The bay's corners drew in from the flat sheet's √2.
        const d = Math.min(corners[0].position.distanceTo(corners[2].position), corners[1].position.distanceTo(corners[3].position));
        expect(d).toBeLessThan(Math.SQRT2 - 0.05);
        // Each twisted panel became two flat triangles along a diagonal, kept with its strain.
        const mesh = activeMesh(ctx);
        expect(r.value!.bentEdgeIds.length).toBeGreaterThan(0);
        expect(faces(ctx).length).toBe(panels + r.value!.bentEdgeIds.length);
        const q = kernelQuery(mesh)!;
        for (const id of r.value!.bentEdgeIds) expect(Math.abs(r.value!.angles[id])).toBeGreaterThan(0);
        expect(validateMesh(mesh)).toEqual([]);
        for (const f of faces(ctx)) {
            const vs = q.face(f)!.outline.map((v) => mesh.vertices.get(v)!.position);
            if (vs.length < 4) continue;
            // A four-sided panel left whole is still flat.
            const n = new Vector3().subVectors(vs[1], vs[0]).cross(new Vector3().subVectors(vs[2], vs[0])).normalize();
            expect(Math.abs(n.dot(new Vector3().subVectors(vs[3], vs[0])))).toBeLessThan(1e-9);
        }

        // Back to flat by the marks, no strain left.
        const back = await fold(ctx, { faceIds: faces(ctx), progress: 0, allowedStrain: 0.03 });
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(back.value!.outcome).toBe('reached');
        expect(back.value!.strain).toBe(0);
        expect(validateMesh(activeMesh(ctx))).toEqual([]);
    }, 120000);

    it("folds within a material's stretch limits along and across its grain", async () => {
        // A material preset's `stretch`: giving along the grain, stiff across it.
        const stretch = { along: { tension: 0.05, compression: 0.05 }, across: { tension: 0.005, compression: 0.005 } };
        const { ctx } = plainHyparDoc(3);
        const r = await fold(ctx, { faceIds: faces(ctx), progress: 0.5, allowedStrain: stretch, grain: [1, 1, 0] });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.sheet).toBe('strained');
        expect(r.value!.strainUse).toBeGreaterThan(0.5);
        expect(r.value!.strainUse).toBeLessThanOrEqual(1 + 1e-6);
        // Past the stiff limit along some direction: the grain was read.
        expect(r.value!.strain).toBeGreaterThan(0.005);
        expect(validateMesh(activeMesh(ctx))).toEqual([]);
    }, 120000);

    it('refuses limits that differ along and across without a grain, or with one across the sheet', async () => {
        const stretch = { along: { tension: 0.05, compression: 0.05 }, across: { tension: 0.005, compression: 0.005 } };
        const { ctx } = plainHyparDoc(3);
        for (const grain of [undefined, [0, 0, 1] as [number, number, number]]) {
            const r = await fold(ctx, { faceIds: faces(ctx), progress: 0.5, allowedStrain: stretch, ...(grain ? { grain } : {}) });
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.error?.code).toBe('not-flexible');
        }
    });

    it('refuses flex with bend', async () => {
        const { ctx, crease } = fanDoc();
        const r = await fold(ctx, { faceIds: faces(ctx), angles: [{ edgeId: crease(4, 0), degrees: 20 }], allowedStrain: 0.01, bend: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error?.code).toBe('not-flexible');
    });
});
