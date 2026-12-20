/**
 * Merge Triangles and Merge Triangle Pair as core verbs: Node, no store, the W13 gate on. Each is one undo step, and each
 * refusal is typed with the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { type HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { MERGE_TRIANGLES_REASON, MERGE_PAIR_REASON } from './oneShotReasons';
import { mergeTriangles, mergeTrianglePair } from './mergeTrianglesVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

/**
 * A quad split along its diagonal into two triangles, at the top level of
 * a new document. `lift` raises one corner off the plane (a twisted pair).
 */
function doc(lift = 0): { ctx: MeshHostContext; mesh: HalfEdgeMesh; diagonal: HalfEdge; boundary: HalfEdge } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const a1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(2, 0, 0));
    const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(2, 1, lift));
    const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(a4, a1);
    mesh.makeFaceEdge(a1, a3);
    return { ctx, mesh, diagonal: mesh.findHalfEdge(a1, a3)!, boundary: mesh.findHalfEdge(a1, a2)! };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('mergeTriangles', () => {
    it('merges two selected triangles into one ruled quad, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const ids = [...mesh.faces.keys()];
        const r = await mergeTriangles(ctx, { entityIds: ids });
        expect(r.ok).toBe(true);
        expect(r.value?.dissolvedEdgeCount).toBe(1);
        expect(r.value?.mergedFaceIds).toHaveLength(1);
        expect(mesh.faces.size).toBe(1);
        const [quad] = mesh.faces.values();
        expect(quad.id).toBe(r.value?.mergedFaceIds[0]);
        expect(mesh.getFaceHalfEdges(quad)).toHaveLength(4);
        expect(isRuledSurface(quad.surface)).toBe(true);
        // A flat pair is developable: no warning.
        expect(r.notices).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Merge Triangles']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('a face with no triangle beside it among the ids: refused `nothing-to-merge`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await mergeTriangles(ctx, { entityIds: [[...mesh.faces.keys()][0]] });
        expect(r.ok).toBe(false);
        expect(r.error).toEqual({ code: 'nothing-to-merge', message: MERGE_TRIANGLES_REASON, kind: 'geometry' });
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('mergeTrianglePair', () => {
    it('merges the diagonal into a ruled quad in one undo step; a twisted pair warns that it is not developable', async () => {
        const { ctx, mesh, diagonal } = doc(0.5);
        const before = json(mesh);
        const r = await mergeTrianglePair(ctx, { edgeId: diagonal.id });
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(1);
        expect(mesh.faces.has(r.value!.mergedFaceId)).toBe(true);
        expect(mesh.halfEdges.has(diagonal.id)).toBe(false);
        expect(r.removed.halfEdges).toContain(diagonal.id);
        expect(r.value?.developable).toBe(false);
        expect(r.notices).toEqual([{
            level: 'warning',
            code: 'merge.not-developable',
            message: 'The merged face is not developable.',
        }]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Merge Triangle Pair']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('a boundary edge: refused `not-a-triangle-pair`, nothing changed', async () => {
        const { ctx, mesh, boundary } = doc();
        const before = json(mesh);
        const r = await mergeTrianglePair(ctx, { edgeId: boundary.id });
        expect(r.ok).toBe(false);
        expect(r.error).toEqual({ code: 'not-a-triangle-pair', message: MERGE_PAIR_REASON, kind: 'geometry' });
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});
