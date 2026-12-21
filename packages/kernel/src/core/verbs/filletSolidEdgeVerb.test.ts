/**
 * Solid-edge Fillet as a core verb: headless (Node, no
 * store), through the W13 gate, one undo step.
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
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { filletSolidEdgeParams, filletSolidEdgeVerb } from './filletSolidEdgeVerb';
import { activeMesh } from './VerbCore';

/** A 2 × 3 × 4 box. */
function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 3, 4) });
    return { ctx, mesh };
}

/** The box's top edge along x at y = 0, z = 4 (length 2). */
function topEdge(mesh: HalfEdgeMesh): HalfEdge {
    for (const h of mesh.halfEdges.values()) {
        const a = h.twin?.vertex.position;
        const b = h.vertex.position;
        if (a && a.z === 4 && b.z === 4 && a.y === 0 && b.y === 0) return h;
    }
    throw new Error('no top edge');
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('filletSolidEdge verb', () => {
    it.each([false, true])('rounds an edge of a box into a ruled face, in one undo step (twin half: %s)', async (twin) => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const edge = topEdge(mesh);
        const edgeId = twin ? edge.twin!.id : edge.id;
        const r = await filletSolidEdgeVerb(ctx, filletSolidEdgeParams.parse({ kind: 'edge', edgeId, radius: 0.5 }));
        expect(r.ok).toBe(true);
        const faceId = r.value!.faceId;
        const face = mesh.faces.get(faceId);
        expect(face?.surface.kind).toBe('ruled');
        expect(r.created.faces).toContain(faceId);
        // The edge is gone: 7 faces, and the rounded face's two arcs.
        expect(mesh.halfEdges.has(edge.id)).toBe(false);
        expect(mesh.faces.size).toBe(7);
        const arcs = [...mesh.halfEdges.values()].filter((h) => h.face === face && h.curve.type === 'arc');
        expect(arcs.length).toBe(2);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.undoCount()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    describe('typed refusals leave the mesh and the undo stack alone', () => {
        const refuses = async (
            make: (mesh: HalfEdgeMesh) => { edgeId: string; radius: number },
            code: string,
        ) => {
            const { ctx, mesh } = doc();
            const params = make(mesh);
            const before = json(mesh);
            const r = await filletSolidEdgeVerb(ctx, { kind: 'edge', ...params });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe(code);
            expect(json(mesh)).toBe(before);
            expect(ctx.commandManager.canUndo()).toBe(false);
            return r;
        };

        it('unknown-edge', () => refuses(() => ({ edgeId: 'no-such-edge', radius: 0.5 }), 'unknown-edge'));

        it('radius-too-large names the largest radius that fits', async () => {
            const r = await refuses((mesh) => ({ edgeId: topEdge(mesh).id, radius: 5 }), 'radius-too-large');
            expect(r.error?.message).toMatch(/largest radius that fits is just under/);
        });

        it('not-a-solid-edge: a free wire', () => refuses((mesh) => {
            const v = mesh.addVertex(new Vector3(10, 0, 0));
            return { edgeId: mesh.makeEdgeVertex(v, new Vector3(11, 0, 0)).edge.id, radius: 0.1 };
        }, 'not-a-solid-edge'));
    });

    it('malformed parameters fail the schema', () => {
        expect(filletSolidEdgeParams.safeParse({ kind: 'edge', edgeId: 'e', radius: 0 }).success).toBe(false);
        expect(filletSolidEdgeParams.safeParse({ kind: 'edge', edgeId: 'e', radius: -1 }).success).toBe(false);
        expect(filletSolidEdgeParams.safeParse({ radius: 1 }).success).toBe(false);
    });
});
