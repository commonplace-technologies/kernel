/**
 * Point as a core verb: Node, no store, the W13 gate
 * on. One undo step plots every point; a refusal is typed with the mesh
 * unchanged.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { drawPoints } from './pointVerb';
import { activeMesh } from './VerbCore';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return { ctx, mesh };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('drawPoints', () => {
    it('plots free point marks, one on a box corner, as one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const vertexCount = mesh.vertices.size;
        const depth = ctx.commandManager.getUndoStackSize();
        const r = await drawPoints(ctx, { points: [[3, 4, 5], [0, 0, 0]] });
        expect(r.ok).toBe(true);
        expect(r.value?.vertexIds).toHaveLength(2);
        expect([...r.created.vertices].sort()).toEqual([...(r.value?.vertexIds ?? [])].sort());
        expect(mesh.vertices.size).toBe(vertexCount + 2);
        const [a, b] = (r.value?.vertexIds ?? []).map((id) => mesh.vertices.get(id)!);
        expect(a.isPoint).toBe(true);
        expect(a.halfEdge).toBeNull();
        expect(a.position.toArray()).toEqual([3, 4, 5]);
        // A point on an existing vertex is a second, free vertex there.
        expect(b.isPoint).toBe(true);
        expect(b.halfEdge).toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getUndoStackSize()).toBe(depth + 1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('refuses a coordinate that is not finite, with nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const depth = ctx.commandManager.getUndoStackSize();
        const r = await drawPoints(ctx, { points: [[0, Number.NaN, 0]] });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('invalid-operands');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.getUndoStackSize()).toBe(depth);
    });
});
