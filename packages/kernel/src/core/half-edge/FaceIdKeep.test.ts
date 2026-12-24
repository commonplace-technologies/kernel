/**
 * Giving faces and half-edges ids they should keep (`FaceIdKeep.ts`)
 * keeps the maps' order without clearing them, so the change journal
 * stays tracked. A clear told every journal reader to read everything:
 * each push gave its face its id back that way, and its start-state
 * restore and its undo and redo then each reloaded the whole model
 * (`fromJSON`), a push on a 10,000-face model going from about 0.1 s to
 * 1.5 s. Counts, not wall-clock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { giveFaceIds, giveHalfEdgeIds } from './FaceIdKeep';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

const box = (): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
    return m;
};

afterEach(() => { vi.restoreAllMocks(); });

describe('giving ids keeps the order and the journal', () => {
    it('renames faces in place: the order stands and a journal reader reads only what changed', () => {
        const m = box();
        const reader = m.journal.listen();
        reader.read();
        const order = [...m.faces.values()];
        const renamed = order[2];
        const done = giveFaceIds(m, new Map([[renamed, 'kept-face']]), new Set());
        expect(done.size).toBe(1);
        expect(renamed.id).toBe('kept-face');
        expect(m.faces.get('kept-face')).toBe(renamed);
        expect([...m.faces.values()]).toEqual(order);
        expect([...m.faces.keys()]).toEqual(order.map((f) => f.id));
        const read = reader.read();
        expect(read.untracked).toBe(false);
        expect(read.entities).toContain(renamed);
        reader.close();
    });

    it('swaps two faces\' ids in place', () => {
        const m = box();
        const order = [...m.faces.values()];
        const [a, b] = [order[1], order[4]];
        const [ia, ib] = [a.id, b.id];
        giveFaceIds(m, new Map([[a, ib], [b, ia]]), new Set());
        expect([a.id, b.id]).toEqual([ib, ia]);
        expect([...m.faces.values()]).toEqual(order);
        expect(m.faces.get(ia)).toBe(b);
    });

    it('renames half-edges in place', () => {
        const m = box();
        const reader = m.journal.listen();
        reader.read();
        const order = [...m.halfEdges.values()];
        const h = order[5];
        expect(giveHalfEdgeIds(m, new Map([[h, 'kept-edge']]))).toBe(1);
        expect(m.halfEdges.get('kept-edge')).toBe(h);
        expect([...m.halfEdges.values()]).toEqual(order);
        expect(reader.read().untracked).toBe(false);
        reader.close();
    });
});

describe('a push of a drawn face reloads nothing', () => {
    it('push, undo and redo restore by the journal, never by a whole reload', async () => {
        const ctx = meshVerbContext(box());
        const drawn = await drawPolyline(ctx, { points: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]], closed: true });
        expect(drawn.ok).toBe(true);
        if (!drawn.ok) return;
        const faceId = drawn.created.faces[0];
        const reload = vi.spyOn(HalfEdgeMesh.prototype, 'fromJSON');
        const model = activeMesh(ctx);
        const r = await pushFaceVerb(ctx, { faceId, distance: -1 });
        expect(r.ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(mesh).toBe(model);
        // The pushed face keeps its id (it is given back after the push rebuilt it).
        expect(mesh.faces.has(faceId)).toBe(true);
        const after = JSON.stringify(mesh.toJSON());
        expect(ctx.commandManager.undo()).toBe(true);
        expect(mesh.faces.has(faceId)).toBe(true);
        expect(ctx.commandManager.redo()).toBe(true);
        expect(JSON.stringify(mesh.toJSON())).toBe(after);
        // The model is never reloaded whole (the self-checks under vitest load copies of it).
        expect(reload.mock.contexts.filter((m) => m === model)).toEqual([]);
    });
});
