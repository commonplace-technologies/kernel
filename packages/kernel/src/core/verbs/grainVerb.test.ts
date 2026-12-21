/**
 * Flip, Propagate and Rationalize Grain as core verbs: Node, no store, the W13 gate on. Each is one undo step, and each
 * refusal is typed with the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { type Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { flipGrain, propagateGrain, rationalizeGrain } from './grainVerb';
import { FLIP_GRAIN_REASON, RATIONALIZE_GRAIN_NOTHING, RATIONALIZE_GRAIN_REASON } from './oneShotReasons';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

/**
 * Three unit quads in a row at the top level of a new document, each a
 * ruled quad; the middle one's grain runs across the others'.
 */
function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; faces: Face[] } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(3, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(3, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    for (const x of [1, 2]) {
        mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(x, 0, 0)), resolveDrawVertex(mesh, new Vector3(x, 1, 0)));
    }
    const center = (f: Face): number => mesh.getFaceVertices(f).reduce((s, v) => s + v.position.x, 0);
    const faces = [...mesh.faces.values()].sort((a, b) => center(a) - center(b));
    faces.forEach((f, i) => {
        const edges = mesh.getFaceHalfEdges(f);
        const a = edges.findIndex((he) => he.vertex.position.y === he.twin!.vertex.position.y);
        const start = i === 1 ? (a + 1) % 4 : a;
        f.surface = { kind: 'ruled', railA: edges[start], railB: edges[(start + 2) % 4] };
    });
    return { ctx, mesh, faces };
}

/** Each face's first rail, by face id: the grain. */
const grain = (mesh: HalfEdgeMesh): string => [...mesh.faces.values()]
    .map((f) => (isRuledSurface(f.surface) ? `${f.id}:${f.surface.railA.id}` : f.id)).sort().join(',');
const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunk (a dynamic import).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('flipGrain', () => {
    it('swaps the rails of the given ruled quads in one undo step', async () => {
        const { ctx, mesh, faces } = doc();
        const before = json(mesh);
        const grainBefore = grain(mesh);
        const r = await flipGrain(ctx, { kind: 'flip', faceIds: [faces[0].id, faces[2].id] });
        expect(r.ok).toBe(true);
        expect(r.value).toEqual({ kind: 'flip', flippedFaceCount: 2 });
        expect(grain(mesh)).not.toBe(grainBefore);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Flip Grain']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('ids that are not ruled quads: refused `nothing-to-flip`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await flipGrain(ctx, { kind: 'flip', faceIds: ['no-such-face', [...mesh.halfEdges.keys()][0]] });
        expect(r.ok).toBe(false);
        expect(r.error).toEqual({ code: 'nothing-to-flip', message: FLIP_GRAIN_REASON, kind: 'geometry' });
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('propagateGrain', () => {
    it('turns the quads beside the seed to follow its grain, in one undo step', async () => {
        const { ctx, mesh, faces } = doc();
        const before = json(mesh);
        const r = await propagateGrain(ctx, { kind: 'propagate', faceId: faces[1].id });
        expect(r.ok).toBe(true);
        expect(new Set(r.value?.flippedFaceIds)).toEqual(new Set([faces[0].id, faces[2].id]));
        expect(new Set(r.value?.propagatedFaceIds)).toEqual(new Set(faces.map((f) => f.id)));
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Propagate Grain']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('a seed that is not a face: refused `unknown-face`; run again on an aligned region: `nothing-to-flip`', async () => {
        const { ctx, mesh, faces } = doc();
        const before = json(mesh);
        const missing = await propagateGrain(ctx, { kind: 'propagate', faceId: 'no-such-face' });
        expect(missing.ok).toBe(false);
        expect(missing.error?.code).toBe('unknown-face');
        expect(json(mesh)).toBe(before);
        expect((await propagateGrain(ctx, { kind: 'propagate', faceId: faces[1].id })).ok).toBe(true);
        const aligned = json(mesh);
        const again = await propagateGrain(ctx, { kind: 'propagate', faceId: faces[1].id });
        expect(again.error?.code).toBe('nothing-to-flip');
        expect(json(mesh)).toBe(aligned);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Propagate Grain']);
    });
});

describe('rationalizeGrain', () => {
    it('holds the given faces and flips the rest into line, in one undo step', async () => {
        const { ctx, mesh, faces } = doc();
        const before = json(mesh);
        const r = await rationalizeGrain(ctx, { kind: 'all', heldFaceIds: [faces[1].id] });
        expect(r.ok).toBe(true);
        expect(new Set(r.value?.flippedFaceIds)).toEqual(new Set([faces[0].id, faces[2].id]));
        expect(r.value?.heldFaceIds).toEqual([faces[1].id]);
        expect(r.notices).toHaveLength(1);
        expect(r.notices[0].message).toMatch(/^Rationalize Grain: flipped 2 of 3 faces \(1 held\)\. Misalignment across 2 shared edges/);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Rationalize Grain']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('refuses `nothing-to-flip` once the grain flows, and `no-ruled-quads` on a mesh without any', async () => {
        const { ctx, mesh } = doc();
        expect((await rationalizeGrain(ctx, { kind: 'all' })).ok).toBe(true);
        const settled = json(mesh);
        const again = await rationalizeGrain(ctx, { kind: 'all' });
        expect(again.error).toEqual({ code: 'nothing-to-flip', message: RATIONALIZE_GRAIN_NOTHING, kind: 'geometry' });
        expect(json(mesh)).toBe(settled);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Rationalize Grain']);

        const empty = meshVerbContext(new HalfEdgeMesh());
        const none = await rationalizeGrain(empty, { kind: 'all' });
        expect(none.error).toEqual({ code: 'no-ruled-quads', message: RATIONALIZE_GRAIN_REASON, kind: 'geometry' });
        expect(empty.commandManager.canUndo()).toBe(false);
    });
});
