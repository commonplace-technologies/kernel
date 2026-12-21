/**
 * The kernel's public `erase`: vertices, edges and faces by id, one undo
 * step, the postcondition gate, `created` / `removed`, its refusal codes
 * and `canRun`. The parity with the host's Delete is
 * a host test.
 */
import { describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { canRun, erase, refusalCodes, validate } from '../kernelApi';
import { box, originCorner, splitRectangle, topFace, verticalEdge } from './eraseEntitiesVerb.testutil';
// (Loads the arrangement: a loop an edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

vi.setConfig({ testTimeout: 60_000 });

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

describe('erase', () => {
    it('a face goes and leaves its edges: the box opens, one undo step brings it back', async () => {
        const { mesh, ctx } = await box();
        const before = json(mesh);
        const edges = mesh.halfEdges.size;
        const top = topFace(mesh);
        const r = await erase(ctx, { entityIds: [top] });
        expect(r.ok).toBe(true);
        expect(r.value).toMatchObject({ facesDeleted: 1, edgesErased: 0, verticesErased: 0 });
        expect(r.removed.faces).toEqual([top]);
        expect(r.created).toEqual({ vertices: [], halfEdges: [], faces: [] });
        expect(mesh.faces.size).toBe(5);
        expect(mesh.halfEdges.size).toBe(edges);
        expect(validate(mesh).ok).toBe(true);
        expect(ctx.commandManager.undoCount()).toBe(1);
        expect(ctx.commandManager.undo()).toBe(true);
        expect(json(mesh)).toBe(before);
    });

    it('the edge between two coplanar flat faces merges them (the inverse of the split)', async () => {
        const { mesh, ctx, chordId } = await splitRectangle();
        const r = await erase(ctx, { entityIds: [chordId] });
        expect(r.ok).toBe(true);
        expect(r.value).toMatchObject({ edgesErased: 1, facesMerged: 1, facesDeleted: 0 });
        expect(mesh.faces.size).toBe(1);
        expect(r.removed.faces).toHaveLength(1);
        expect(r.removed.halfEdges).toContain(chordId);
        // Nothing new but, where the face is rebuilt, its loop's half-edges.
        expect(r.created.vertices).toEqual([]);
        expect(r.created.faces).toEqual([]);
        // The chord's ends heal: the rectangle is four corners again.
        expect(mesh.getFaceVertices([...mesh.faces.values()][0])).toHaveLength(4);
        expect(validate(mesh).ok).toBe(true);
    });

    it('an edge between two faces at an angle takes both faces with it', async () => {
        const { mesh, ctx } = await box();
        const r = await erase(ctx, { entityIds: [verticalEdge(mesh)] });
        expect(r.ok).toBe(true);
        expect(r.value).toMatchObject({ edgesErased: 1, facesDeleted: 2, facesMerged: 0 });
        expect(mesh.faces.size).toBe(4);
        expect(validate(mesh).ok).toBe(true);
    });

    it('a box corner takes its three edges and three faces with it', async () => {
        const { mesh, ctx } = await box();
        const corner = originCorner(mesh);
        const r = await erase(ctx, { entityIds: [corner] });
        expect(r.ok).toBe(true);
        expect(r.value).toMatchObject({ verticesErased: 1, verticesHealed: 0, edgesErased: 3, facesDeleted: 3 });
        expect(r.removed.vertices).toEqual([corner]);
        expect(mesh.vertices.has(corner)).toBe(false);
        expect(mesh.faces.size).toBe(3);
        expect(validate(mesh).ok).toBe(true);
    });

    it('an id an earlier step consumed is skipped: an edge and both its faces in one erase', async () => {
        const { mesh, ctx } = await box();
        const edge = mesh.halfEdges.get(verticalEdge(mesh))!;
        const r = await erase(ctx, { entityIds: [edge.id, edge.twin!.id, edge.face!.id, edge.twin!.face!.id] });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(4);
        expect(ctx.commandManager.undoCount()).toBe(1);
    });

    it('refuses an id that names nothing, the mesh and its history untouched', async () => {
        const { mesh, ctx } = await box();
        const before = json(mesh);
        const r = await erase(ctx, { entityIds: [topFace(mesh), 'f_nope', 'h_nope'] });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('unknown-entity');
        expect(r.error?.message).toContain('f_nope');
        expect(r.error?.message).toContain('one more id names nothing');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('refuses no ids as invalid operands', async () => {
        const { ctx } = await box();
        const r = await erase(ctx, { entityIds: [] });
        expect(r.error?.code).toBe('invalid-operands');
    });

    it('canRun answers the commit\'s refusal and changes nothing', async () => {
        const { mesh, ctx } = await box();
        const before = json(mesh);
        expect(await canRun(ctx, 'erase', { entityIds: [topFace(mesh)] })).toEqual({ ok: true });
        const no = await canRun(ctx, 'erase', { entityIds: ['v_nope'] });
        expect(no).toMatchObject({ ok: false, error: { code: 'unknown-entity' } });
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
        expect(refusalCodes('erase')[0]).toBe('unknown-entity');
    });

    it('a dry run reports the commit and keeps nothing', async () => {
        const { mesh, ctx } = await box();
        const before = json(mesh);
        const top = topFace(mesh);
        const r = await erase(ctx, { entityIds: [top] }, { dryRun: true });
        expect(r.ok).toBe(true);
        expect(r.removed.faces).toEqual([top]);
        expect(json(mesh)).toBe(before);
    });
});
