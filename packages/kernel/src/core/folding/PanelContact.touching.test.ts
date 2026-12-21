/**
 * Fold names the faces that met (`touchingFaceIds`): on a fold that
 * stopped at contact, and on a whole state refused as `contact`, so a
 * host can show where paper meets paper, or the model.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { kernelQuery } from '../half-edge/KernelQuery';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { fold } from '../verbs/foldVerb';
import { activeMesh } from '../verbs/VerbCore';
import { drawPattern } from './FoldSheet.testutil';
import { planFold } from './planFold';
import { readFoldSheet } from './FoldSheet';
import '../arrangement/ArrangementFaceSync';

/** A strip of three unit squares along x, at the top level of a new document; its creases at x = 1, 2. */
function strip(): { ctx: MeshHostContext; panelAt: (x: number) => string; angles: (degrees: number) => { edgeId: string; degrees: number }[] } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const vs: Vertex[] = [];
    for (let i = 0; i <= 3; i++) for (let j = 0; j <= 1; j++) vs.push(mesh.addVertex(new Vector3(i, j, 0)));
    const at = (i: number, j: number) => vs[i * 2 + j];
    const outline = [at(0, 0), at(1, 0), at(2, 0), at(3, 0), at(3, 1), at(2, 1), at(1, 1), at(0, 1)];
    outline.forEach((v, k) => mesh.makeFaceEdge(v, outline[(k + 1) % outline.length]));
    for (let i = 1; i < 3; i++) mesh.makeFaceEdge(at(i, 0), at(i, 1));
    const q = () => kernelQuery(activeMesh(ctx))!;
    const panelAt = (x: number) => q().faceIds().find((id) => {
        const xs = q().face(id)!.outline.map((v) => q().position(v)![0]);
        return Math.min(...xs) < x && x < Math.max(...xs);
    })!;
    const angles = (degrees: number) => {
        const read = readFoldSheet(q(), q().faceIds());
        if (!read.ok) throw new Error(read.reason);
        return read.sheet.creases.map((c) => ({ edgeId: c.edgeId, degrees }));
    };
    return { ctx, panelAt, angles };
}

describe('Fold names the faces that met', () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    it('names the first and last panels of a strip rolled past itself, on the contact refusal', async () => {
        const s = strip();
        const faceIds = kernelQuery(activeMesh(s.ctx))!.faceIds();
        const r = await fold(s.ctx, { faceIds, angles: s.angles(-170), whole: true });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error?.code).toBe('contact');
        expect([...(r.error?.touchingFaceIds ?? [])].sort()).toEqual([s.panelAt(0.5), s.panelAt(2.5)].sort());
    });

    it('names them on a fold that stopped where they met, and nothing on one that did not', async () => {
        const s = strip();
        const faceIds = kernelQuery(activeMesh(s.ctx))!.faceIds();
        const ends = [s.panelAt(0.5), s.panelAt(2.5)].sort();
        const r = await fold(s.ctx, { faceIds, angles: s.angles(-170) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value!.outcome).toBe('contact');
        expect([...(r.value!.touchingFaceIds ?? [])].sort()).toEqual(ends);
        const t = strip();
        const free = await fold(t.ctx, { faceIds: kernelQuery(activeMesh(t.ctx))!.faceIds(), angles: t.angles(-60) });
        expect(free.ok && free.value!.outcome).toBe('reached');
        expect(free.ok && free.value!.touchingFaceIds).toBeUndefined();
    });

    it("names the model's faces a panel met, beside the panel", () => {
        // A square of side 2 creased along x = 0, the panel at x < 0 the
        // ground; boxes above and below the turning panel, clear of the sheet.
        const f = drawPattern([[-1, -1], [0, -1], [1, -1], [1, 1], [0, 1], [-1, 1]], [0, 1, 2, 3, 4, 5], [[1, 4]]);
        const sheetFaces = f.q.faceIds();
        const ground = sheetFaces.find((id) => f.q.face(id)!.outline.some((v) => f.q.position(v)![0] < -0.5))!;
        const turning = sheetFaces.find((id) => id !== ground)!;
        addPolygonPrismShell(f.mesh, [new Vector3(0.3, -0.2, 0.5), new Vector3(0.6, -0.2, 0.5), new Vector3(0.6, 0.2, 0.5), new Vector3(0.3, 0.2, 0.5)], 0.5);
        addPolygonPrismShell(f.mesh, [new Vector3(0.3, -0.2, -1), new Vector3(0.6, -0.2, -1), new Vector3(0.6, 0.2, -1), new Vector3(0.3, 0.2, -1)], 0.5);
        const q = kernelQuery(f.mesh)!;
        const boxFaces = q.faceIds().filter((id) => !sheetFaces.includes(id));
        const plan = planFold(q, { faceIds: sheetFaces, groundFaceId: ground, angles: [{ edgeId: f.sheet.creases[0].edgeId, degrees: 90 }] });
        expect(plan.ok && plan.outcome).toBe('contact');
        if (!plan.ok) return;
        const met = plan.touchingFaceIds ?? [];
        expect(met[0]).toBe(turning);
        expect(met).not.toContain(ground);
        expect(met.length).toBeGreaterThan(1);
        for (const id of met.slice(1)) expect(boxFaces).toContain(id);
    });
});
