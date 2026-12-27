/**
 * A hole's wall of more than half a turn (not all the way round) pushed toward its axis, past it
 * (decision 2026-12-24, the hole's sentence; ABC 00069011, a groove of
 * 331 degrees round a pin): refused `too-far` with the radius as its one
 * stop, as a hole's wall all the way round is (`offsetVerb.bandShrinkPastStep`).
 * Short of the axis, the wall's offset fills part of the hole.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { Vector3 } from '../math/linear';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

/** A pocket 0.5 deep in the top of a 6 × 6 × 2 block, centered at (3, 3): three quarters of a turn of radius 1, its two flat walls to its axis. */
function threeQuarterPocket(): HalfEdgeMesh {
    const cutter = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(cutter, [new Vector3(4, 3, 2.5), new Vector3(3, 2, 2.5), new Vector3(3, 3, 2.5)], [
        { type: 'arc', center: [3, 3, 2.5], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: 1.5 * Math.PI, refAxis: [1, 0, 0] },
        { type: 'line' }, { type: 'line' },
    ], 1, { reverseWinding: true });
    return pocket(cutter);
}

/** A pocket 0.5 deep in the top of a 6 × 6 × 2 block: round, radius 1 about (3, 3), two thirds of a turn, with a point whose tip is 3 from its axis (its sides miss the axis). */
function pointedPocket(): HalfEdgeMesh {
    const a = Math.PI / 3;
    const cutter = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(cutter, [new Vector3(3 + Math.cos(a), 3 + Math.sin(a), 1.5), new Vector3(3 + Math.cos(a), 3 - Math.sin(a), 1.5), new Vector3(5.5, 3, 1.5)], [
        { type: 'arc', center: [3, 3, 1.5], normal: [0, 0, 1], radius: 1, startAngle: a, sweepAngle: (4 / 3) * Math.PI, refAxis: [1, 0, 0] },
        { type: 'line' }, { type: 'line' },
    ], 1);
    return pocket(cutter);
}

function pocket(cutter: HalfEdgeMesh): HalfEdgeMesh {
    const block = new HalfEdgeMesh();
    addCuboidShell(block, { min: new Vector3(0, 0, 0), max: new Vector3(6, 6, 2) });
    const r = exactBoolean(block, cutter, 'difference');
    if (r.kind !== 'exact') throw new Error(`difference: ${r.stage} ${r.reason}`);
    return r.mesh;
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

describe('a hole\'s wall that runs part of a turn, pushed past its axis', () => {
    it.each([
        ['a pocket of three quarters of a turn (its sides on walls through the axis)', threeQuarterPocket],
        ['a pocket of two thirds of a turn with a point (its sides miss the axis)', pointedPocket],
    ] as const)('%s: refused too far, the radius its one stop', async (_, make) => {
        for (const k of [1.01, 1.5, 4.5]) {
            const ctx = verbContext(make());
            const mesh = activeMesh(ctx);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const before = JSON.stringify(mesh.toJSON());
            const zs = mesh.getFaceVertices(roundWall(mesh)).map((v) => v.position.z);
            expect([Math.min(...zs), Math.max(...zs)]).toEqual([1.5, 2]);
            const r = await pushFaceVerb(ctx, { faceId: roundWall(mesh).id, distance: k });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('too-far');
            // The farthest push, signed as the call's distance: a host stops the drag there.
            expect(r.error?.stops?.length).toBe(1);
            expect(Math.abs((r.error?.stops?.[0] ?? 0) - 1)).toBeLessThan(1e-12);
            expect(r.error?.message).toMatch(/^That push would take the hole's wall past its axis: it can go at most /);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        }
    }, 180_000);

    it('a pocket of three quarters of a turn pushed short of its axis: the ring the wall sweeps is filled', async () => {
        const ctx = verbContext(threeQuarterPocket());
        const mesh = activeMesh(ctx);
        const start = computeSignedVolume(mesh);
        const zs = mesh.getFaceVertices(roundWall(mesh)).map((v) => v.position.z);
        expect(Math.max(...zs)).toBe(2);
        const depth = Math.max(...zs) - Math.min(...zs);
        const r = await pushFaceVerb(ctx, { faceId: roundWall(mesh).id, distance: 0.5 });
        expect(r.ok).toBe(true);
        const after = activeMesh(ctx);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        // Three quarters of the ring between radius 1 and 0.5, as deep as the pocket.
        const ring = 0.75 * Math.PI * (1 - 0.25) * depth;
        expect(Math.abs((computeSignedVolume(after) - start) / ring - 1)).toBeLessThan(1e-9);
    }, 180_000);
});
