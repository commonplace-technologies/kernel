/**
 * Parts a few centimeters across modeled in meters (the DeepCAD corpus at
 * scale 1, 2026-11-11): each fix is checked at that size and at 100× it,
 * where the same model always worked.
 *
 * - The BSP band (`booleanTessellationChord`, 1e-6) was absolute, and the
 *   tessellation dropped any planar face under 5e-7 square units: a rib
 *   0.75 × 0.1 mm lost its end faces and the union came out open.
 * - With no weld set, a Boolean welded at the legacy 1e-4, a seventh of a
 *   millimeter on these parts (`withOperandWeld`).
 * - A line leaving an arc along its tangent (a fillet's end) met the arc
 *   again 1e-8 of the model off their shared end, and the 2D arrangement
 *   kept that point as a vertex of its own.
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { toleranceContext } from '../ToleranceContext';
import { drawPolyline } from '../verbs/lineVerb';
import { drawArc } from '../verbs/arcVerb';
import { activeMesh } from '../verbs/VerbCore';
import { meshUnion } from './MeshBoolean';
import { booleanChord, withBooleanScale, withOperandWeld } from './BooleanScale';

const box = (s: number, min: [number, number, number], max: [number, number, number]): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min).multiplyScalar(s), max: new Vector3(...max).multiplyScalar(s) });
    return m;
};

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

describe('Booleans and drawing on centimeter parts in meters', () => {
    it.each([1, 100])('a 0.75 × 0.1 mm rib joins a 0.2 mm plate (×%s)', (s) => {
        // DeepCAD 0084-00845141: a plate 38 × 58 × 0.2 mm, a rib on its top.
        const plate = box(s, [-0.019, -0.029, 0], [0.019, 0.029, 0.0002]);
        const rib = box(s, [-0.016, -0.026, 0.0002], [-0.01525, 0.026, 0.0003]);
        const r = meshUnion(plate, rib);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('the band follows operands under one unit and keeps its value above', () => {
        const tiny = box(1, [0, 0, 0], [0.03, 0.04, 0.0001]);
        const big = box(1, [0, 0, 0], [30, 40, 1]);
        const base = booleanChord();
        expect(withBooleanScale([tiny], booleanChord)).toBeCloseTo(base * Math.hypot(0.03, 0.04, 0.0001), 15);
        expect(withBooleanScale([big], booleanChord)).toBe(base);
        expect(booleanChord()).toBe(base);
    });

    it('a Boolean with no weld set welds at its operands’ size, then leaves it unset', () => {
        toleranceContext.resetLinear();
        const part = box(1, [0, 0, 0], [0.03, 0.04, 0.12]);
        const during = withOperandWeld([part], activeWeldTolerance);
        expect(during).toBeCloseTo(1e-6 * Math.hypot(0.03, 0.04, 0.12), 12);
        expect(toleranceContext.linearSet).toBe(false);
        expect(activeWeldTolerance()).toBe(1e-4);
    });

    it.each([1, 100])('a line leaving an arc along its tangent closes one face (×%s)', async (s) => {
        // DeepCAD 0095-00956792's outline: the last line runs off the 5 mm fillet's end along its tangent.
        type P = [number, number, number];
        const k = (p: P): P => [p[0] * s, p[1] * s, p[2] * s];
        const { ctx, mesh } = doc();
        await drawPolyline(ctx, { points: [k([0, 0.034, 0]), k([0.02499811, 0, 0])] });
        await drawPolyline(ctx, { points: [k([0.02499811, 0, 0]), k([-0.01821667, 0, 0])] });
        await drawArc(ctx, { start: k([-0.01821667, 0, 0]), through: k([-0.022480304188702536, 0.0010325960072598305, 0]), end: k([-0.02589171, 0.0037907, 0]) });
        await drawPolyline(ctx, { points: [k([-0.02589171, 0.0037907, 0]), k([-0.04104026, 0.02164831, 0])] });
        await drawArc(ctx, { start: k([-0.04104026, 0.02164831, 0]), through: k([-0.032582129342260034, 0.023032960512484324, 0]), end: k([-0.03777303, 0.02985292, 0]) });
        await drawPolyline(ctx, { points: [k([-0.03777303, 0.02985292, 0]), k([0, 0.034, 0])] });
        expect(mesh.vertices.size).toBe(6);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
