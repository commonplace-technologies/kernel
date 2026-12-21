/**
 * The rational bicubic patch as a headless primitive:
 * Node, no store, through the W13 gate, one undo step.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { isRationalBezierBicubicPatchFace } from '../half-edge/FaceSurface';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { bicubicPatch, bicubicPatchParams } from './bicubicPatchVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(withBox = false): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    if (withBox) addCuboidShell(mesh, { min: new Vector3(10, 10, 0), max: new Vector3(12, 12, 2) });
    return { ctx, mesh };
}

/** A saddle: corners in z = 0, interior controls pulled up and down. */
function saddle(): { controls: [number, number, number][]; weights: number[] } {
    const controls: [number, number, number][] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) controls.push([i, j, ((i - 1.5) / 1.5) * ((j - 1.5) / 1.5)]);
    }
    return { controls, weights: new Array(16).fill(1).map((w, k) => (k === 5 ? 2 : w)) };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('bicubic patch verb', () => {
    it.each([false, true])('adds one patch face (beside a box: %s), in one undo step', async (withBox) => {
        const { ctx, mesh } = doc(withBox);
        const before = json(mesh);
        const r = await bicubicPatch(ctx, bicubicPatchParams.parse({ kind: 'bicubic', ...saddle() }));
        expect(r.ok).toBe(true);
        expect(r.created.faces).toEqual([r.value]);
        expect(r.created.halfEdges).toHaveLength(8);
        const face = mesh.faces.get(r.value!)!;
        expect(isRationalBezierBicubicPatchFace(face.surface)).toBe(true);
        if (isRationalBezierBicubicPatchFace(face.surface)) expect(face.surface.weights[5]).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Bicubic Patch']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('four coincident corners: a typed refusal, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const { controls, weights } = saddle();
        for (const k of [0, 3, 12, 15]) controls[k] = [7, 7, 7];
        const r = await bicubicPatch(ctx, bicubicPatchParams.parse({ kind: 'bicubic', controls, weights }));
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('degenerate-patch');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('Zod refuses the net shape and weights the constructor would decline', () => {
        const { controls, weights } = saddle();
        expect(bicubicPatchParams.safeParse({ controls: controls.slice(0, 15), weights }).success).toBe(false);
        expect(bicubicPatchParams.safeParse({ controls, weights: weights.slice(0, 15) }).success).toBe(false);
        for (const bad of [0, -1, Infinity, NaN]) {
            const w = [...weights];
            w[7] = bad;
            expect(bicubicPatchParams.safeParse({ controls, weights: w }).success).toBe(false);
        }
        const c = controls.map((p) => [...p] as [number, number, number]);
        c[4] = [Infinity, 0, 0];
        expect(bicubicPatchParams.safeParse({ controls: c, weights }).success).toBe(false);
    });
});
