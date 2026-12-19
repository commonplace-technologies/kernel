/**
 * Skin as a core verb: headless (Node, no store),
 * through the W13 gate, one undo step, typed refusals with the model
 * unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { type HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { skin, skinParams } from './skinVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

/** A free straight wire from `a` to `b`; returns the half-edge `a → b`. */
function wire(mesh: HalfEdgeMesh, a: Vector3, b: Vector3): HalfEdge {
    const v = mesh.addVertex(a);
    return mesh.makeEdgeVertex(v, b).edge;
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('skin verb', () => {
    it('skins one ruled quad between two parallel wires, untwisted, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const a = wire(mesh, new Vector3(0, 0, 0), new Vector3(2, 0, 0));
        // Rail B drawn the SAME way as rail A: the verb turns it.
        const b = wire(mesh, new Vector3(0, 1, 1), new Vector3(2, 1, 1));
        const before = json(mesh);
        const r = await skin(ctx, skinParams.parse({ firstRailEdgeId: a.id, secondRailEdgeId: b.id }));
        expect(r.ok).toBe(true);
        const face = mesh.faces.get(r.value!.faceId)!;
        expect(face.surface.kind).toBe('ruled');
        expect(r.created.faces).toEqual([face.id]);
        const loop = mesh.getFaceHalfEdges(face);
        expect(loop).toHaveLength(4);
        // Untwisted: the two rulings are the short sides (length √2), not
        // the diagonals of a bow-tie.
        const rulings = loop.filter((h) => h.id !== a.id && h.id !== b.id && h.id !== b.twin!.id);
        expect(rulings).toHaveLength(2);
        for (const h of rulings) {
            expect(h.twin!.vertex.position.distanceTo(h.vertex.position)).toBeCloseTo(Math.SQRT2, 12);
        }
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Skin']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('takes a new use of an edge of a closed box (ADR-110 phase 4)', async () => {
        const { ctx, mesh } = doc();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        let top: HalfEdge | undefined;
        for (const h of mesh.halfEdges.values()) {
            const p = h.twin!.vertex.position, q = h.vertex.position;
            if (p.z === 2 && q.z === 2 && p.y === 2 && q.y === 2) { top = h; break; }
        }
        const b = wire(mesh, new Vector3(0, 4, 3), new Vector3(2, 4, 3));
        const facesBefore = mesh.faces.size;
        const r = await skin(ctx, { firstRailEdgeId: top!.id, secondRailEdgeId: b.id });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(facesBefore + 1);
        expect(mesh.faces.get(r.value!.faceId)?.surface.kind).toBe('ruled');
        expect(ctx.commandManager.undoCount()).toBe(1);
    });

    describe('typed refusals leave the mesh and the undo stack alone', () => {
        const refuses = async (make: (mesh: HalfEdgeMesh) => { firstRailEdgeId: string; secondRailEdgeId: string }, code: string) => {
            const { ctx, mesh } = doc();
            const params = make(mesh);
            const before = json(mesh);
            const r = await skin(ctx, params);
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe(code);
            expect(json(mesh)).toBe(before);
            expect(ctx.commandManager.canUndo()).toBe(false);
            expect(ctx.commandManager.canRedo()).toBe(false);
            return r;
        };

        it('unknown-edge', () => refuses((mesh) => ({
            firstRailEdgeId: wire(mesh, new Vector3(0, 0, 0), new Vector3(1, 0, 0)).id,
            secondRailEdgeId: 'no-such-edge',
        }), 'unknown-edge'));

        it('same-edge: both halves of one wire', () => refuses((mesh) => {
            const a = wire(mesh, new Vector3(0, 0, 0), new Vector3(1, 0, 0));
            return { firstRailEdgeId: a.id, secondRailEdgeId: a.twin!.id };
        }, 'same-edge'));

        it('skin-rejected: a slit lying in a face is not a free rail', () => refuses((mesh) => {
            // A square face, and a slit from one corner into it.
            const v0 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(4, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(4, 4, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 4, 0));
            mesh.makeFaceEdge(v3, v0);
            expect(mesh.faces.size).toBe(1);
            const slit = mesh.makeEdgeVertex(v0, new Vector3(1, 1, 0)).edge;
            const b = wire(mesh, new Vector3(0, 0, 5), new Vector3(1, 1, 5));
            return { firstRailEdgeId: slit.id, secondRailEdgeId: b.id };
        }, 'skin-rejected'));
    });

    it('malformed parameters fail the schema', () => {
        expect(skinParams.safeParse({ firstRailEdgeId: '', secondRailEdgeId: 'b' }).success).toBe(false);
        expect(skinParams.safeParse({ firstRailEdgeId: 'a' }).success).toBe(false);
    });
});
