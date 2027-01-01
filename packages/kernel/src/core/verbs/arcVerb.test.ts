/**
 * Arc, 2-Point Arc and Center-Radius Arc as core verbs: Node, no store, the W13 gate on. Each draw is one undo step (the
 * imprint on commit folded in), and each refusal is typed with the mesh
 * unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { isSurfaceTrim, type ArcCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { centerRadiusArc, drawArc, drawCenterRadiusArc, drawTwoPointArc } from './arcVerb';
import { drawCurve } from './curveVerb';
import { toleranceContext } from '../ToleranceContext';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const arcOf = (mesh: HalfEdgeMesh, id: string): ArcCurve => {
    const curve = mesh.halfEdges.get(id)!.curve;
    if (curve.type !== 'arc') throw new Error(`not an arc: ${curve.type}`);
    return curve;
};

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('drawArc (three points)', () => {
    it('draws the exact arc through the three points, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawArc(ctx, { start: [1, 0, 0], through: [0, 1, 0], end: [-1, 0, 0] });
        expect(r.ok).toBe(true);
        expect(r.value?.edgeIds).toHaveLength(1);
        const arc = arcOf(mesh, r.value!.edgeIds[0]);
        expect(arc.radius).toBeCloseTo(1, 12);
        expect(arc.center.length()).toBeLessThan(1e-12);
        expect(Math.abs(arc.sweepAngle)).toBeCloseTo(Math.PI, 12);
        expect(mesh.vertices.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Draw Arc']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('three points on a curved wall draw the arc ON the wall', async () => {
        const { ctx, mesh } = doc();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
        const bottom = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 4);
        closeBottomFromNullFaceLoop(mesh, bottom);
        const before = json(mesh);
        const on = (t: number, z: number): [number, number, number] => [2 * Math.cos(t), 2 * Math.sin(t), z];
        const r = await drawArc(ctx, { start: on(0.3, 1.5), through: on(0.6, 2.2), end: on(0.9, 1.5) });
        expect(r.ok).toBe(true);
        expect(r.value?.onCurvedWall).toBe(true);
        expect(isSurfaceTrim(mesh.halfEdges.get(r.value!.edgeIds[0])!.curve)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('collinear points: refused `collinear-points`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawArc(ctx, { start: [0, 0, 0], through: [1, 0, 0], end: [2, 0, 0] });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('collinear-points');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('drawTwoPointArc', () => {
    it('draws the arc on the chord through the bulge point, under its own name', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawTwoPointArc(ctx, { start: [0, 0, 0], end: [2, 0, 0], bulge: [1, 1, 0] });
        expect(r.ok).toBe(true);
        const arc = arcOf(mesh, r.value!.edgeIds[0]);
        expect(arc.radius).toBeCloseTo(1, 12);
        expect(arc.center.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-12);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Draw 2-Point Arc']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('ends on one point: refused `zero-chord`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawTwoPointArc(ctx, { start: [1, 1, 0], end: [1, 1, 0], bulge: [2, 2, 0] });
        expect(r.error?.code).toBe('zero-chord');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('drawCenterRadiusArc', () => {
    it('draws a quarter arc about the center, closing a face with two lines already there', async () => {
        const { ctx, mesh } = doc();
        // Two radii from the center: the arc closes the quarter disc.
        const c = mesh.addVertex(new Vector3(0, 0, 0));
        mesh.makeEdgeVertex(c, new Vector3(2, 0, 0));
        mesh.makeEdgeVertex(c, new Vector3(0, 2, 0));
        const before = json(mesh);
        const r = await drawCenterRadiusArc(ctx, { center: [0, 0, 0], start: [2, 0, 0], normal: [0, 0, 1], sweepDegrees: 90 });
        expect(r.ok).toBe(true);
        const arc = arcOf(mesh, r.value!.edgeIds[0]);
        expect(arc.radius).toBeCloseTo(2, 12);
        expect(Math.abs(arc.sweepAngle)).toBeCloseTo(Math.PI / 2, 12);
        expect(mesh.vertices.size).toBe(3);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Draw Center-Radius Arc']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('typed refusals: off the plane, zero sweep, a whole turn, no radius', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const run = (p: Partial<Parameters<typeof drawCenterRadiusArc>[1]>) =>
            drawCenterRadiusArc(ctx, { center: [0, 0, 0], start: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: 60, ...p });
        expect((await run({ start: [1, 0, 1] })).error?.code).toBe('start-off-plane');
        expect((await run({ sweepDegrees: 0 })).error?.code).toBe('zero-sweep');
        expect((await run({ sweepDegrees: 360 })).error?.code).toBe('full-turn');
        expect((await run({ start: [0, 0, 0] })).error?.code).toBe('zero-radius');
        expect((await run({ normal: [0, 0, 0] })).error?.code).toBe('zero-normal');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('drawArc — the collinear test scales with the points (plan 041 P3 class 6)', () => {
    // A quarter arc through three points is an arc at any size. The test was
    // an absolute 1e-9 on the squared cross product (a squared area), so at
    // a thousandth of the size (cross product 2.5e-7) the points read as in
    // a line.
    it.each([1e-3, 1, 1e3])('a quarter arc is drawn at %s× the size', async (k) => {
        const { ctx, mesh } = doc();
        const r0 = 0.5 * k;
        const c = Math.SQRT1_2 * r0;
        const r = await drawArc(ctx, { start: [k + r0, k, 0], through: [k + c, k + c, 0], end: [k, k + r0, 0] });
        expect(r.ok).toBe(true);
        const arc = arcOf(mesh, r.value!.edgeIds[0]);
        expect(arc.radius / k).toBeCloseTo(0.5, 9);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('Center-Radius Arc — the zero radius follows the model\'s weld (plan 041 P3 class 7 D1)', () => {
    // The zero radius was an absolute 1e-9: at a thousandth of the size a
    // radius of 3e-12 (3e-3 of the weld) read as none, and at a thousand
    // times a radius of 5e-7 (5e-4 of the weld) was drawn. It is now 1e-3 ×
    // toleranceContext.linear, which auto-scales with the model.
    afterEach(() => { toleranceContext.resetLinear(); });

    it.each([1e-3, 1, 1e3])('the same radius decision at %s× the size', async (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        const center = new Vector3(k, k, 0);
        const at = (r: number) => center.clone().add(new Vector3(r * k, 0, 0));
        expect(centerRadiusArc(center, at(3e-9), new Vector3(0, 0, 1), 1)).not.toBeNull();
        expect(centerRadiusArc(center, at(0.5e-9), new Vector3(0, 0, 1), 1)).toBeNull();
        const { ctx } = doc();
        const r = await drawCenterRadiusArc(ctx, { center: center.toArray(), start: at(0.5e-9).toArray(), normal: [0, 0, 1], sweepDegrees: 60 });
        expect(r.error?.code).toBe('zero-radius');
    });
});

describe('2-Point Arc — the zero chord follows the model\'s weld (plan 041 P3 class 7 D1)', () => {
    // The zero chord was an absolute 1e-6: at a thousandth of the size a
    // chord of three welds was refused, and at a thousand times a chord of
    // half a weld was drawn. It is now 1 × toleranceContext.linear.
    afterEach(() => { toleranceContext.resetLinear(); });

    it.each([1e-3, 1, 1e3])('the same chord decision at %s× the size', async (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        const { ctx } = doc();
        const short = await drawTwoPointArc(ctx, { start: [k, k, 0], end: [k + 0.5e-6 * k, k, 0], bulge: [k, 2 * k, 0] });
        expect(short.error?.code).toBe('zero-chord');
        const { ctx: ctx2 } = doc();
        const ok = await drawTwoPointArc(ctx2, { start: [k, k, 0], end: [k + 3e-6 * k, k, 0], bulge: [k + 1.5e-6 * k, k + 1e-6 * k, 0] });
        expect(ok.error?.code).not.toBe('zero-chord');
    });
});

describe('ends that weld to one point', () => {
    type Verbs = 'about a center' | 'three points' | 'two points' | 'curve';
    const draw = (ctx: MeshHostContext, kind: Verbs, r: number, sweep: number) => {
        const at = (t: number): [number, number, number] => [r * Math.cos(t), r * Math.sin(t), 0];
        if (kind === 'about a center') {
            return drawCenterRadiusArc(ctx, { center: [0, 0, 0], start: at(0), normal: [0, 0, 1], sweepDegrees: sweep * 180 / Math.PI });
        }
        if (kind === 'three points') return drawArc(ctx, { start: at(0), through: at(sweep / 2), end: at(sweep) });
        if (kind === 'two points') return drawTwoPointArc(ctx, { start: at(0), bulge: at(sweep / 2), end: at(sweep) });
        return drawCurve(ctx, { controls: [at(0), [r, r, 0], [-r, r, 0], at(sweep)] });
    };

    for (const kind of ['about a center', 'three points', 'two points', 'curve'] as const) {
        it(`${kind}: refused and the model as it was, where it drew nothing and left a loose point`, async () => {
            for (const r of [0.001, 1, 1000]) for (const way of [1, -1]) {
                const { ctx, mesh } = doc();
                const before = json(mesh);
                const shut = await draw(ctx, kind, r, way * (2 * Math.PI - 1.5e-6));
                expect(shut.error?.code).toBe(kind === 'about a center' ? 'full-turn' : 'zero-chord');
                expect(json(mesh)).toBe(before);
                expect(ctx.commandManager.canUndo()).toBe(false);
                const open = await draw(ctx, kind, r, way * (2 * Math.PI - 0.01));
                expect(open.value?.edgeIds).toHaveLength(1);
                expect(mesh.vertices.size).toBe(2);
            }
        });
    }

    it('about a center: 359.9999 degrees is a whole turn, 359.99 an arc', async () => {
        const { ctx, mesh } = doc();
        const run = (sweepDegrees: number) => drawCenterRadiusArc(ctx, { center: [0, 0, 0], start: [1, 0, 0], normal: [0, 0, 1], sweepDegrees });
        for (const s of [359.9999, 359.99999, -359.9999]) expect((await run(s)).error?.code).toBe('full-turn');
        expect(mesh.vertices.size).toBe(0);
        expect((await run(359.99)).ok).toBe(true);
    });

    it('on a curved wall: an arc that comes back to its start leaves no loose point', async () => {
        const { ctx, mesh } = doc();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
        const bottom = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 4);
        closeBottomFromNullFaceLoop(mesh, bottom);
        const before = json(mesh);
        const on = (t: number, z: number): [number, number, number] => [2 * Math.cos(t), 2 * Math.sin(t), z];
        const r = await drawArc(ctx, { start: on(0.3, 1.5), through: on(0.9, 1.5), end: on(0.3 + 2e-6, 1.5) });
        expect(r.ok).toBe(false);
        expect(json(mesh)).toBe(before);
    });
});
