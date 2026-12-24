/**
 * A round rod's wall pushed in to its axis or past it (decision
 * 2026-12-23): refused `too-far`, the sentence naming the rod's radius as
 * the farthest push; a push short of the axis still carves. The rod's
 * wall held as a NURBS patch is in `CylinderWallSweep.test.ts`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { Vector3 } from '../math/linear';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { rodPushedPastAxis } from './PushPastAxis';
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

describe('a round rod\'s wall pushed in past its axis', () => {
    it.each([
        ['a pin standing on a block (a third of its wall)', pinOnBlock, R],
        ['a boss of three quarters of a turn', threeQuarterBoss, 1],
    ] as const)('%s: refused too far at its radius and past it, the radius named', async (_, make, radius) => {
        for (const k of [1, 1.5, 4.5]) {
            const ctx = verbContext(make());
            const mesh = activeMesh(ctx);
            const before = JSON.stringify(mesh.toJSON());
            const r = await pushFaceVerb(ctx, { faceId: roundWall(mesh).id, distance: -k * radius });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('too-far');
            // The farthest push, signed as the call's distance: a host stops the drag there.
            expect(Math.abs((r.error?.limit ?? 0) / (-radius * (1 - 2 * APPROXIMATION_REL)) - 1)).toBeLessThan(1e-12);
            expect(r.error?.message).toMatch(/^At that distance the round wall would reach its axis, and no rod would be left: the push must be under 0?\.?\d+/);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        }
    }, 120_000);

    it.each([
        ['a pin standing on a block', pinOnBlock, R],
        ['a boss of three quarters of a turn', threeQuarterBoss, 1],
    ] as const)('%s: pushed exactly to the farthest push (the radius less twice the approximation tolerance), it builds', async (_, make, radius) => {
        const ctx = verbContext(make());
        const wall = roundWall(activeMesh(ctx));
        // The limit the refusal reads (the wall's own radius, to its last bit).
        const limit = rodPushedPastAxis(activeMesh(ctx), wall, -2 * radius)!.limit;
        expect(Math.abs(limit / (radius * (1 - 2 * APPROXIMATION_REL)) - 1)).toBeLessThan(1e-12);
        expect(rodPushedPastAxis(activeMesh(ctx), wall, -limit)).toBeNull();
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -limit });
        expect(r.error).toBeUndefined();
        expect(validateMesh(activeMesh(ctx), '+1', { expectClosed: true })).toEqual([]);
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
