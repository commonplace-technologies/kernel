/**
 * Imprint Intersections as a core verb: Node, no store, the
 * W13 gate on. One undo step; each refusal typed, with the mesh unchanged
 * and no command run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { type Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { imprintIntersections } from './imprintIntersectionsVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

function quad(mesh: HalfEdgeMesh, pts: Vector3[]): Face {
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return [...mesh.faces.values()].at(-1)!;
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

const refusals: unknown[] = [];
beforeEach(() => {
    refusals.length = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('imprintIntersections', () => {
    it('cuts the twisted sheet the other crosses, in one undo step, and names the pieces', async () => {
        const { ctx, mesh } = doc();
        // Two twisted sheets: the second runs right across the first.
        const a = quad(mesh, [V(-2, -2, 0), V(2, -2, 1.2), V(2, 2, -0.6), V(-2, 2, 1)]);
        const b = quad(mesh, [V(-3, 0.3, -3), V(3, -0.4, -3), V(3, 1.0, 3), V(-3, -0.8, 3)]);
        const before = json(mesh);
        const r = await imprintIntersections(ctx, { firstFaceId: a.id, secondFaceId: b.id });
        expect(r.ok).toBe(true);
        expect(r.value?.cut).toBe(1);
        expect(r.value?.pieces).toHaveLength(2);
        expect(mesh.faces.size).toBe(3);
        expect(r.value?.pieces.every((id) => mesh.faces.has(id))).toBe(true);
        expect(r.created.faces.length).toBeGreaterThan(0);
        expect(r.notices.map((n) => n.code)).toEqual(['imprint.cut']);
        expect(r.notices[0].message).toMatch(/^Cut 1 face along the curve they share/);
        expect(validateMesh(mesh)).toEqual([]);
        expect(refusals).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Imprint Intersections']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it("two faces that do not cross: the kernel's `no-intersection`, no command, nothing changed", async () => {
        const { ctx, mesh } = doc();
        const a = quad(mesh, [V(0, 0, 0), V(2, 0, 0.4), V(2, 2, 0), V(0, 2, 0.3)]);
        const b = quad(mesh, [V(10, 0, 0), V(12, 0, 0.4), V(12, 2, 0), V(10, 2, 0.3)]);
        const before = json(mesh);
        const r = await imprintIntersections(ctx, { firstFaceId: a.id, secondFaceId: b.id });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('no-intersection');
        expect(r.error?.message).toBe('The two faces do not cross.');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
        expect(refusals).toEqual([]);
    });

    it('operands that are not two faces of the Context: `unknown-face` / `same-face`', async () => {
        const { ctx, mesh } = doc();
        const a = quad(mesh, [V(0, 0, 0), V(2, 0, 0), V(2, 2, 0), V(0, 2, 0)]);
        const before = json(mesh);
        expect((await imprintIntersections(ctx, { firstFaceId: a.id, secondFaceId: 'no-such-face' })).error?.code).toBe('unknown-face');
        expect((await imprintIntersections(ctx, { firstFaceId: a.id, secondFaceId: a.id })).error?.code).toBe('same-face');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});
