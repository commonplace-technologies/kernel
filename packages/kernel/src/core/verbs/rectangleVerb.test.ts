/**
 * Rectangle as a core verb: Node, no store, the W13
 * gate on. One undo step draws the rectangle (and imprints it); a refusal
 * is typed with the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { drawRectangle } from './rectangleVerb';
import { activeMesh } from './VerbCore';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('drawRectangle', () => {
    it('draws a rectangle from its corners: four edges, one face, one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawRectangle(ctx, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);
        const [face] = mesh.faces.values();
        expect(r.created.faces).toEqual([face.id]);
        expect(face.lineage?.authoringCamera).toBe('world');
        for (const he of mesh.halfEdges.values()) expect(he.lineage?.operationId).toBe(face.lineage?.operationId);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('draws the same rectangle from an origin, a side direction, a normal and two lengths', async () => {
        const { ctx, mesh } = doc();
        const r = await drawRectangle(ctx, { origin: [1, 1, 0], xAxis: [3, 0, 0.5], normal: [0, 0, 2], width: 2, depth: -1 });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(1);
        const corners = [...mesh.vertices.values()].map((v) => v.position.toArray().map((x) => Math.round(x * 1e9) / 1e9 + 0));
        expect(corners).toEqual(expect.arrayContaining([[1, 1, 0], [3, 1, 0], [3, 0, 0], [1, 0, 0]]));
    });

    it('drawn on a box face, it imprints into that face in the same undo step', async () => {
        const { ctx, mesh } = doc();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
        const before = json(mesh);
        const faces = mesh.faces.size;
        const r = await drawRectangle(ctx, { corners: [[1, 1, 2], [3, 1, 2], [3, 3, 2], [1, 3, 2]] });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(faces + 1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('refuses corners that are not a rectangle, with nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawRectangle(ctx, { corners: [[0, 0, 0], [2, 0, 0], [3, 1, 0], [0, 1, 0]] });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('not-a-rectangle');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.getUndoStackSize()).toBe(0);
    });

    it('refuses a side of no length, and a half-given or doubly-given rectangle', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const zero = await drawRectangle(ctx, { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1], width: 0, depth: 1 });
        expect(zero.error?.code).toBe('degenerate-rectangle');
        const along = await drawRectangle(ctx, { origin: [0, 0, 0], xAxis: [0, 0, 1], normal: [0, 0, 1], width: 1, depth: 1 });
        expect(along.error?.code).toBe('degenerate-rectangle');
        const half = await drawRectangle(ctx, { origin: [0, 0, 0], width: 1 });
        expect(half.error?.code).toBe('invalid-operands');
        const both = await drawRectangle(ctx, { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], width: 1 });
        expect(both.error?.code).toBe('invalid-operands');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.getUndoStackSize()).toBe(0);
    });
});
