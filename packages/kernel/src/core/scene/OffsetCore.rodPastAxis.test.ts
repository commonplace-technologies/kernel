/**
 * A round rod's wall pushed in to its axis or past it (decisions
 * 2026-12-23, 2026-12-24): exactly to the axis, what the wall sweeps
 * through is removed (the rod, or the wedge of a wall part of the way
 * round); past it, refused `too-far` with the radius as its `stops`; short
 * of it, still carved. The rod's
 * wall held as a NURBS patch is in `CylinderWallSweep.test.ts`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { Vector3 } from '../math/linear';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

const R = 0.5;

/** A 4 × 4 × 2 block with a pin of radius `R` standing on it, 1 tall: its wall three arcs of a third of a turn. */
function pinOnBlock(): HalfEdgeMesh {
    const corners: Vector3[] = [];
    const curves: EdgeCurveJSON[] = [];
    for (let k = 0; k < 3; k++) {
        const a = (2 * Math.PI * k) / 3;
        corners.push(new Vector3(2 + R * Math.cos(a), 2 + R * Math.sin(a), 2));
        curves.push({ type: 'arc', center: [2, 2, 2], normal: [0, 0, 1], radius: R, startAngle: a, sweepAngle: (2 * Math.PI) / 3, refAxis: [1, 0, 0] });
    }
    const pin = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(pin, corners, curves, 1);
    const block = new HalfEdgeMesh();
    addCuboidShell(block, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const r = exactBoolean(block, pin, 'union');
    if (r.kind !== 'exact') throw new Error(`union: ${r.stage} ${r.reason}`);
    return r.mesh;
}

/** A boss of three quarters of a turn, radius 1, 0.5 tall: one round wall, two flat walls to its axis. */
function threeQuarterBoss(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(m, [new Vector3(1, 0, 0), new Vector3(0, -1, 0), new Vector3(0, 0, 0)], [
        { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: 1.5 * Math.PI, refAxis: [1, 0, 0] },
        { type: 'line' }, { type: 'line' },
    ], 0.5, { reverseWinding: true });
    return m;
}

/** A knob of radius 1, 0.5 tall, with a pointer whose tip is 3 from the axis: its wall runs 240 degrees, its two sides on the pointer's faces, which miss the axis (DeepCAD 0003-00036078). */
function knobWithPointer(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const a = Math.PI / 3;
    addCurvedPolygonPrismShell(m, [new Vector3(Math.cos(a), Math.sin(a), 0), new Vector3(Math.cos(a), -Math.sin(a), 0), new Vector3(3, 0, 0)], [
        { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: a, sweepAngle: (4 / 3) * Math.PI, refAxis: [1, 0, 0] },
        { type: 'line' }, { type: 'line' },
    ], 0.5);
    return m;
}

function verbContext(mesh: HalfEdgeMesh): MeshHostContext {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    activeMesh(ctx).fromJSON(mesh.toJSON());
    return ctx;
}

const roundWall = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => !flatFaceNormal(mesh, f))!;

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** A round pin of radius `R`, 1 tall, its wall one face all the way round, standing on a 4 × 4 × 2 block. */
function roundPinOnBlock(): HalfEdgeMesh {
    const { mesh: pin } = buildMonogonSolid({ center: new Vector3(2, 2, 2), radius: R, height: 1 });
    const block = new HalfEdgeMesh();
    addCuboidShell(block, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const r = exactBoolean(block, pin, 'union');
    if (r.kind !== 'exact') throw new Error(`union: ${r.stage} ${r.reason}`);
    return r.mesh;
}

const BLOCK = 32;
const PIN = Math.PI * R * R;

describe('a round rod\'s wall pushed in to its axis or past it', () => {
    it.each([
        ['a round pin standing on a block (its wall all the way round)', roundPinOnBlock, R],
        ['a pin standing on a block (a third of its wall)', pinOnBlock, R],
        ['a boss of three quarters of a turn', threeQuarterBoss, 1],
    ] as const)('%s: past the axis, refused too far, the radius its one stop', async (_, make, radius) => {
        for (const k of [1.01, 1.5, 4.5]) {
            const ctx = verbContext(make());
            const mesh = activeMesh(ctx);
            const before = JSON.stringify(mesh.toJSON());
            const r = await pushFaceVerb(ctx, { faceId: roundWall(mesh).id, distance: -k * radius });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('too-far');
            // The farthest push, signed as the call's distance: a host stops the drag there.
            expect(r.error?.stops?.length).toBe(1);
            expect(Math.abs((r.error?.stops?.[0] ?? 0) / -radius - 1)).toBeLessThan(1e-12);
            expect(r.error?.message).toMatch(/^That push would take the round wall past its axis: it can go at most /);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        }
    }, 180_000);

    it('a round pin pushed exactly to its axis: the pin is removed, the block stays', async () => {
        const ctx = verbContext(roundPinOnBlock());
        const r = await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -R });
        expect(r.error).toBeUndefined();
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) / BLOCK - 1)).toBeLessThan(1e-6);
        expect([...mesh.faces.values()].every((f) => !!flatFaceNormal(mesh, f))).toBe(true);
    }, 120_000);

    it('a third of a pin\'s wall pushed exactly to its axis: its wedge goes, the rest of the pin stays', async () => {
        const ctx = verbContext(pinOnBlock());
        const r = await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -R });
        expect(r.error).toBeUndefined();
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) / (BLOCK + (2 / 3) * PIN) - 1)).toBeLessThan(1e-6);
    }, 120_000);

    it.each([[0.5], [0.999], [1], [1.01], [2.5], [3.9]])('a knob with a pointer pushed in by %s: its round end goes straight on, touching both of the pointer\'s sides', async (d) => {
        const ctx = verbContext(knobWithPointer());
        const r = await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -d });
        expect(r.error).toBeUndefined();
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The circle that touches both sides, its far side at d - 1, and the kite from the tip to where it touches them.
        const sin = Math.sqrt(3) / 2 / Math.hypot(2.5, Math.sqrt(3) / 2), toTip = (4 - d) / (1 + sin), radius = toTip * sin;
        const half = Math.acos(sin), area = radius * Math.sqrt(toTip ** 2 - radius ** 2) + (Math.PI - half) * radius ** 2;
        expect(computeSignedVolume(mesh)).toBeCloseTo(area / 2, 8);
    }, 120_000);

    it('a knob with a pointer pushed in to the pointer\'s tip is removed; past it, refused too far, the tip its one stop', async () => {
        const ctx = verbContext(knobWithPointer());
        expect((await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -4 })).error).toBeUndefined();
        expect(activeMesh(ctx).faces.size).toBe(0);
        const past = verbContext(knobWithPointer()), r = await pushFaceVerb(past, { faceId: roundWall(activeMesh(past)).id, distance: -4.1 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops?.map((s) => Math.round(s * 1e9) / 1e9)).toEqual([-4]);
    }, 120_000);

    it('a boss whose whole round side the wall is, pushed exactly to its axis: the boss is removed', async () => {
        const ctx = verbContext(threeQuarterBoss());
        const r = await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -1 });
        expect(r.error).toBeUndefined();
        expect(activeMesh(ctx).faces.size).toBe(0);
    }, 120_000);

    it('a rounded corner is no rod: pushed in past its axis, the rule leaves it to the push', async () => {
        // A 2 × 2 × 1 block whose corner at (2, 2) is rounded, radius 0.5: the round face meets
        // flat faces tangent to it, its axis inside the block.
        const m = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(m, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 1.5, 0), new Vector3(1.5, 2, 0), new Vector3(0, 2, 0)], [
            { type: 'line' }, { type: 'line' },
            { type: 'arc', center: [1.5, 1.5, 0], normal: [0, 0, 1], radius: 0.5, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: [1, 0, 0] },
            { type: 'line' }, { type: 'line' },
        ], 1);
        const ctx = verbContext(m);
        const r = await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -1 });
        expect(r.error?.message ?? '').not.toMatch(/past its axis/);
    }, 120_000);

    it('short of its axis, the boss is still carved to the smaller radius', async () => {
        const ctx = verbContext(threeQuarterBoss());
        const r = await pushFaceVerb(ctx, { faceId: roundWall(activeMesh(ctx)).id, distance: -0.9 });
        expect(r.error).toBeUndefined();
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) / (0.75 * Math.PI * 0.1 * 0.1 * 0.5) - 1)).toBeLessThan(1e-6);
    }, 120_000);
});
