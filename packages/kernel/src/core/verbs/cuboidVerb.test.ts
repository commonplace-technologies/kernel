/**
 * Cuboid as a core verb: headless (Node, no store),
 * through the W13 gate, one undo step.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { cuboid, cuboidParams, resolveVolumeOperands } from './cuboidVerb';
import { toleranceContext } from '../ToleranceContext';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const rectangle = {
    kind: 'rectangle' as const,
    corners: [[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 0]] as [number, number, number][],
};

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('cuboid verb', () => {
    it('raises a rectangle into a closed box, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await cuboid(ctx, cuboidParams.parse({ base: rectangle, height: 4 }));
        expect(r.ok).toBe(true);
        expect(r.created.faces).toHaveLength(6);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.min(...zs)).toBeCloseTo(0);
        expect(Math.max(...zs)).toBeCloseTo(4);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Create cuboid']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('a negative height raises the box below the base', async () => {
        const { ctx, mesh } = doc();
        const r = await cuboid(ctx, cuboidParams.parse({ base: rectangle, height: -1 }));
        expect(r.ok).toBe(true);
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.min(...zs)).toBeCloseTo(-1);
        expect(Math.max(...zs)).toBeCloseTo(0);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('raises a whole-turn sector into a cylinder (Create cylinder)', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await cuboid(ctx, cuboidParams.parse({
            base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 2], sweepDegrees: 360 },
            height: 3,
        }));
        expect(r.ok).toBe(true);
        expect(r.created.faces).toHaveLength(3);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Create cylinder']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('a quarter-turn sector is a wedge: two caps, two flat walls, one curved', async () => {
        const { ctx, mesh } = doc();
        const r = await cuboid(ctx, cuboidParams.parse({
            base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: 90 },
            height: 1,
        }));
        expect(r.ok).toBe(true);
        expect(r.created.faces).toHaveLength(5);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it.each([
        ['zero height', { base: rectangle, height: 0 }, 'degenerate-height'],
        ['collinear corners', { base: { ...rectangle, corners: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]] }, height: 1 }, 'degenerate-base'],
        ['a bent base', { base: { ...rectangle, corners: [[0, 0, 0], [2, 0, 0], [2, 3, 1], [0, 3, 0]] }, height: 1 }, 'non-planar-base'],
        ['a rim off the plane', { base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 1], normal: [0, 0, 1], sweepDegrees: 1 * 180 / Math.PI }, height: 1 }, 'rim-off-plane'],
        ['a sweep past a turn', { base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: 7 * 180 / Math.PI }, height: 1 }, 'invalid-sweep'],
        ['no radius', { base: { kind: 'sector', center: [0, 0, 0], rim: [0, 0, 0], normal: [0, 0, 1], sweepDegrees: 1 * 180 / Math.PI }, height: 1 }, 'degenerate-base'],
    ])('%s: a typed refusal, nothing changed', async (_label, params, code) => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await cuboid(ctx, cuboidParams.parse(params));
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe(code);
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('malformed parameters fail Zod before anything runs', () => {
        expect(cuboidParams.safeParse({ base: { kind: 'rectangle', corners: [[0, 0, 0]] }, height: 1 }).success).toBe(false);
        expect(cuboidParams.safeParse({ base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: (-1) * 180 / Math.PI }, height: 1 }).success).toBe(false);
    });
});

describe('cuboid — the no-area test scales with the base (plan 041 P3 class 6)', () => {
    // A half-unit square base encloses area at any size. The test was an
    // absolute 1e-12 on the squared Newell sum (an area squared), so at a
    // thousandth of the size the base (area 2.5e-7) enclosed none.
    it.each([1e-3, 1, 1e3])('a square base raises a volume at %s× the size', async (k) => {
        const { ctx, mesh } = doc();
        const h = 0.5 * k;
        const r = await cuboid(ctx, cuboidParams.parse({
            base: { kind: 'rectangle', corners: [[k, k, 0], [k + h, k, 0], [k + h, k + h, 0], [k, k + h, 0]] },
            height: k,
        }));
        expect(r.ok).toBe(true);
        expect(r.created.faces).toHaveLength(6);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('cuboid — the least extent follows the model\'s weld (plan 041 P3 class 7 D1)', () => {
    // The least height or side was an absolute 1e-6: at a thousandth of the
    // size a 3e-9 height (three welds) raised nothing. It is now 1 ×
    // toleranceContext.linear, which auto-scales with the model.
    afterEach(() => { toleranceContext.resetLinear(); });

    it.each([1e-3, 1, 1e3])('the same height decision at %s× the size', (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        type P = [number, number, number];
        const corners: [P, P, P, P] = [[0, 0, 0], [k, 0, 0], [k, k, 0], [0, k, 0]];
        const base = { kind: 'rectangle' as const, corners };
        expect(() => resolveVolumeOperands(base, 3e-6 * k)).not.toThrow();
        expect(() => resolveVolumeOperands(base, 0.5e-6 * k)).toThrow(/raises nothing/);
    });
});
