/**
 * The Rectangle and Cuboid verbs' operand checks are relative to the
 * shape's own size at any scale (ADR-083 D2). They read
 * `VERB_OPERAND_REL × max(1, size)`, whose floor of one unit made them
 * absolute below one unit: a whole model drawn at 1/1000 scale (the host's weld set from
 * its size) refused a groove 0.4 µm wide as "a side has no length", though the same groove at
 * full size (0.4 mm on a 300 m slab) draws. Each case here runs at full
 * size and at 1/1000 and 1/10⁶, and must come out the same.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { validateMesh } from '../half-edge/MeshValidator';
import { cuboid, resolveVolumeOperands } from './cuboidVerb';
import { drawRectangle } from './rectangleVerb';
import { toleranceContext } from '../ToleranceContext';
import { contextLinearTolerance } from '../math/ScaleRelativeTolerance';

afterEach(() => toleranceContext.resetLinear());

type P = [number, number, number];
const rect = (x: number, y: number, z: number, w: number, l: number): [P, P, P, P] =>
    [[x, y, z], [x + w, y, z], [x + w, y + l, z], [x, y + l, z]];

describe('rectangle and cuboid checks are scale-free', () => {
    it.each([1, 1e-3, 1e-6])('a groove 1/500 as wide as it is long draws on a slab (scale %s)', async (k) => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const top = 0.3 * k;
        expect((await cuboid(ctx, { base: { shape: 'rectangle', corners: rect(0, 0, 0, 300 * k, 300 * k) }, height: top })).ok).toBe(true);
        // The weld a host sets from the model's size (a millionth of its diagonal), a ceiling on the groove's own.
        toleranceContext.update({ linearTolerance: contextLinearTolerance(Math.hypot(300 * k, 300 * k, top), 1e-6) });
        const groove = await drawRectangle(ctx, { corners: rect(2.5 * k, 2.2 * k, top, 0.0004 * k, 0.2 * k) });
        expect(groove.error).toBeUndefined();
        expect(groove.created.faces).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    // With no weld set the validator judges the groove's sides at their own
    // size too, as the draw welded them at its own; before, it read them at
    // the absolute default weld and called a 0.4 µm groove one edge running
    // along itself (https://github.com/commonplace-technologies/kernel/issues/265).
    it.each([1, 1e-3, 1e-6])('the same groove validates with no weld set (scale %s)', async (k) => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const top = 0.3 * k;
        expect((await cuboid(ctx, { base: { shape: 'rectangle', corners: rect(0, 0, 0, 300 * k, 300 * k) }, height: top })).ok).toBe(true);
        const groove = await drawRectangle(ctx, { corners: rect(2.5 * k, 2.2 * k, top, 0.0004 * k, 0.2 * k) });
        expect(groove.error).toBeUndefined();
        expect(groove.created.faces).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it.each([1, 1e-3, 1e-6, 1e3])('a side a ten-millionth of the other is still none (scale %s)', async (k) => {
        const thin = await drawRectangle(meshVerbContext(new HalfEdgeMesh()), { corners: rect(0, 0, 0, 1e-7 * k, k) });
        expect(thin.error?.code).toBe('degenerate-rectangle');
    });

    it.each([1, 1e-3, 1e-6])('a cuboid and a cylinder well under one unit pass their checks (scale %s)', (k) => {
        // As the Cuboid verb checks them: under the weld of the volume's own size.
        const checked = (s: number, base: Parameters<typeof resolveVolumeOperands>[0], h: number) =>
            toleranceContext.withOperand(s, () => resolveVolumeOperands(base, h));
        expect(() => checked(k, { shape: 'rectangle', corners: rect(0, 0, 0, 0.5 * k, 0.2 * k) }, 0.1 * k)).not.toThrow();
        // Its corners 1e-7 of its size off one plane: not one plane, at every scale.
        const bent = rect(0, 0, 0, 0.5 * k, 0.2 * k);
        bent[2] = [bent[2][0], bent[2][1], 1e-5 * k];
        expect(() => checked(k, { shape: 'rectangle', corners: bent }, 0.1 * k)).toThrow(/one plane/);
        const sector = (rimZ: number) => ({ shape: 'sector' as const, center: [0, 0, 0] as P, rim: [0.5 * k, 0, rimZ] as P, normal: [0, 0, 1] as P, sweep: 2 * Math.PI });
        expect(() => checked(k, sector(0), 0.1 * k)).not.toThrow();
        expect(() => checked(k, sector(1e-5 * k), 0.1 * k)).toThrow(/plane/);
    });
});
