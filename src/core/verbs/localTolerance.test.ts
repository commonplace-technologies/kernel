/**
 * Local tolerance (ADR-083 D2, amendment 2026-12-09): a weld the host
 * sets from the whole model's size is a ceiling, never imposed on a
 * smaller feature. A host's tolerance auto-scale sets the weld to a
 * millionth of the model's diagonal: on a 300 m site that is 0.42 mm,
 * and a groove 0.4 mm wide drawn on the slab was welded shut (the draw
 * reported success with no face), a push of a face under 0.42 mm across
 * was refused, and a 0.1 mm block came out with no faces. Each now welds
 * at a millionth of its own size, as the same features do on a 30 cm
 * model, while the model's weld still decides for the model.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { toleranceContext } from '../ToleranceContext';
import { contextLinearTolerance } from '../math/ScaleRelativeTolerance';
import { validateMesh } from '../half-edge/MeshValidator';
import { cuboid } from './cuboidVerb';
import { drawRectangle } from './rectangleVerb';
import { offsetVerb } from './offsetVerb';
import { subtract, unite } from './combineVerb';

afterEach(() => toleranceContext.resetLinear());

/** A slab `size` across and `size / 1000` thick, the host's weld set from its size. */
async function site(size: number): Promise<{ mesh: HalfEdgeMesh; ctx: ReturnType<typeof meshVerbContext>; top: number }> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const top = size / 1000;
    const made = await cuboid(ctx, { base: { shape: 'rectangle', corners: [[0, 0, 0], [size, 0, 0], [size, size, 0], [0, size, 0]] }, height: top });
    expect(made.ok).toBe(true);
    toleranceContext.update({ linearTolerance: contextLinearTolerance(Math.hypot(size, size, top), 1e-6) });
    return { mesh, ctx, top };
}

type Pt = [number, number, number];
const rect = (x: number, y: number, z: number, w: number, l: number): [Pt, Pt, Pt, Pt] =>
    [[x, y, z], [x + w, y, z], [x + w, y + l, z], [x, y + l, z]];

describe('local tolerance: a small feature on a large model', () => {
    it.each([1, 10])('a groove 0.4 mm wide and deep on a 300 m site (scaled %s×)', async (k) => {
        const { mesh, ctx, top } = await site(300 * k);
        expect(toleranceContext.linear).toBeGreaterThan(0.0004 * k);
        const groove = await drawRectangle(ctx, { corners: rect(2.5 * k, 2.2 * k, top, 0.0004 * k, 0.2 * k) });
        expect(groove.error).toBeUndefined();
        expect(groove.created.faces).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
        const pushed = await offsetVerb(ctx, { mode: 'push', faceIds: [groove.created.faces[0]], edgeIds: [], vertexIds: [], distance: -0.0004 * k });
        expect(pushed.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    }, 120_000);

    it('a 1 mm block raised on a 300 m site, and a 0.1 mm block cut from it', async () => {
        const { mesh, ctx, top } = await site(300);
        const block = await drawRectangle(ctx, { corners: rect(2, 2, top, 0.001, 0.001) });
        expect(block.ok && block.created.faces.length).toBe(1);
        const raised = await offsetVerb(ctx, { mode: 'push', faceIds: [block.created.faces[0]], edgeIds: [], vertexIds: [], distance: 0.001 });
        expect(raised.ok).toBe(true);
        const cutter = new HalfEdgeMesh();
        const made = await cuboid(meshVerbContext(cutter), { base: { shape: 'rectangle', corners: rect(3, 3, top - 5e-5, 1e-4, 1e-4) }, height: 1e-4 });
        expect(made.ok).toBe(true);
        expect(cutter.faces.size).toBe(6);
        const cut = await subtract(ctx, { other: cutter });
        expect(cut.ok).toBe(true);
        const pin = new HalfEdgeMesh();
        await cuboid(meshVerbContext(pin), { base: { shape: 'rectangle', corners: rect(4, 4, top - 0.001, 0.002, 0.002) }, height: 0.002 });
        const joined = await unite(ctx, { other: pin });
        expect(joined.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    }, 120_000);

    it('the model weld still decides for the model: a weld larger than an operand is lowered, never raised', () => {
        toleranceContext.update({ linearTolerance: 1e-9 });
        expect(toleranceContext.withOperand(1000, () => toleranceContext.linear)).toBe(1e-9);
        expect(toleranceContext.withOperand(1e-6, () => toleranceContext.linear)).toBeCloseTo(1e-12, 20);
    });
});
