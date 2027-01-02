/**
 * A push past a back that is not square to it (a sloped or round
 * underside) ends as one past a flat back does. Past the back of a thin
 * part of a solid the push keeps going and cuts through (decision
 * 2026-12-24), between where it first touches the back and where it last
 * leaves it too. Past the far end of a whole lone part it is refused
 * `too-far`, and its stop is the part's deepest point, where the part is
 * gone (decisions 2026-12-21 and 2026-12-28).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { findSolidShells } from '../half-edge/DisjointShells';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from './railSweepLoader';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { drawRectangle } from '../verbs/rectangleVerb';
import { activeMesh } from '../verbs/VerbCore';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadRailSweep(), loadCommitImprint()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** The face all of whose corners pass `test`. */
function faceWhere(ctx: MeshHostContext, test: (p: Vector3) => boolean): Face {
    const mesh = activeMesh(ctx);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => test(v.position)));
    if (!face) throw new Error('no such face');
    return face;
}

/**
 * A block 3 long (x), 2 deep (y), its top at z = 1.5 and its underside
 * sloping from z = 0 at x = 0 to z = 0.6 at x = 3 (volume 7.2), with a
 * unit square drawn on its top over x in [1, 2]: under the square the
 * underside lies 1.1 to 1.3 below the top.
 */
async function slopedBlock(): Promise<{ ctx: MeshHostContext; square: string }> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    addPolygonPrismShell(activeMesh(ctx), [V(0, 0, 0), V(0, 0, 1.5), V(3, 0, 1.5), V(3, 0, 0.6)], 2);
    await drawRectangle(ctx, { corners: [[1, 0.5, 1.5], [2, 0.5, 1.5], [2, 1.5, 1.5], [1, 1.5, 1.5]] });
    const square = faceWhere(ctx, (p) => Math.abs(p.z - 1.5) < 1e-9 && p.x > 1 - 1e-9 && p.x < 2 + 1e-9 && p.y > 0.5 - 1e-9 && p.y < 1.5 + 1e-9);
    return { ctx, square: square.id };
}

/** A lone wedge: top z = 1 over x in [0, 3], y in [0, 2], underside sloping from z = 0 to z = 0.6 (volume 4.2). */
function loneWedge(): { ctx: MeshHostContext; top: string } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    addPolygonPrismShell(activeMesh(ctx), [V(0, 0, 0), V(0, 0, 1), V(3, 0, 1), V(3, 0, 0.6)], 2);
    return { ctx, top: faceWhere(ctx, (p) => Math.abs(p.z - 1) < 1e-9).id };
}

/** A half rod 3 long: flat top z = 1 over x in [0, 2], round underside of radius 1 about x = 1, z = 1 (volume 3π/2). */
function halfRod(): MeshHostContext {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const arc = (startAngle: number): EdgeCurveJSON => ({ type: 'arc', center: [1, 0, 1], normal: [0, 1, 0], radius: 1, startAngle, sweepAngle: Math.PI / 2, refAxis: [1, 0, 0] });
    addCurvedPolygonPrismShell(activeMesh(ctx), [V(2, 0, 1), V(1, 0, 0), V(0, 0, 1)], [arc(0), arc(Math.PI / 2), { type: 'line' }], 3);
    return ctx;
}

async function pushIn(ctx: MeshHostContext, faceId: string, depth: number) {
    const before = JSON.stringify(activeMesh(ctx).toJSON());
    const r = await pushFaceVerb(ctx, { faceId, distance: -depth });
    const mesh = activeMesh(ctx);
    return {
        code: r.error?.code ?? 'ok',
        stops: (r.error as { stops?: readonly number[] } | undefined)?.stops,
        unchanged: JSON.stringify(mesh.toJSON()) === before,
        volume: computeSignedVolume(mesh),
        solids: findSolidShells(mesh).solids.length,
    };
}

describe('Offset (push) — past a sloped or round back', () => {
    it('a square on a block with a sloped underside keeps going: cut open between touch and leave, a hole past it', async () => {
        // Removed: the square's prism down to the push, clipped by the underside
        // z = 0.2x beneath it, down to z = 1.5 − d.
        for (const [depth, volume] of [[1, 6.2], [1.1, 6.1], [1.2, 6.025], [1.3, 6], [1.6, 6]] as const) {
            const { ctx, square } = await slopedBlock();
            const r = await pushIn(ctx, square, depth);
            expect(r.code, `push ${depth}`).toBe('ok');
            expect(r.volume, `push ${depth}`).toBeCloseTo(volume, 9);
            expect(r.solids).toBe(1);
        }
    });

    it('a square on a half rod pushed through its round underside: a hole through', async () => {
        // The square spans x in [0.6, 1.4], 1 deep; the rod under it is ∫ √(1 − u²) du over u in [−0.4, 0.4].
        const through = 0.4 * Math.sqrt(0.84) + Math.asin(0.4);
        for (const [depth, volume] of [[0.5, 1.5 * Math.PI - 0.4], [0.8, 1.5 * Math.PI - 0.64], [1, 1.5 * Math.PI - through], [1.3, 1.5 * Math.PI - through]] as const) {
            const ctx = halfRod();
            await drawRectangle(ctx, { corners: [[0.6, 1, 1], [1.4, 1, 1], [1.4, 2, 1], [0.6, 2, 1]] });
            const square = faceWhere(ctx, (p) => Math.abs(p.z - 1) < 1e-9 && p.x > 0.6 - 1e-9 && p.x < 1.4 + 1e-9 && p.y > 1 - 1e-9 && p.y < 2 + 1e-9);
            const r = await pushIn(ctx, square.id, depth);
            expect(r.code, `push ${depth}`).toBe('ok');
            expect(r.volume, `push ${depth}`).toBeCloseTo(volume, 9);
        }
    });

    it('a lone wedge\'s top: builds down its slope, deleted at its deepest point, refused past it with that stop', async () => {
        // Past the first touch (0.4) the part left is the triangle under the top: z in [0.2x, 1 − d].
        {
            const { ctx, top } = loneWedge();
            const r = await pushIn(ctx, top, 0.7);
            expect(r.code).toBe('ok');
            expect(r.volume).toBeCloseTo(2 * 0.5 * 1.5 * 0.3, 9);
        }
        {
            const { ctx, top } = loneWedge();
            const r = await pushIn(ctx, top, 1);
            expect(r.code).toBe('ok');
            expect(r.solids).toBe(0);
        }
        {
            const { ctx, top } = loneWedge();
            const r = await pushIn(ctx, top, 1.2);
            expect(r.code).toBe('too-far');
            expect(r.stops).toEqual([-1]);
            expect(r.unchanged).toBe(true);
        }
    });

    it('a lone half rod\'s flat top: deleted at the bottom of its round underside, refused past it with that stop', async () => {
        {
            const ctx = halfRod();
            const top = faceWhere(ctx, (p) => Math.abs(p.z - 1) < 1e-9);
            const r = await pushIn(ctx, top.id, 0.5);
            expect(r.code).toBe('ok');
            // The segment of the disc below z = 0.5: acos(½) − ½·√¾, 3 long.
            expect(r.volume).toBeCloseTo(3 * (Math.PI / 3 - 0.5 * Math.sqrt(0.75)), 9);
        }
        {
            const ctx = halfRod();
            const r = await pushIn(ctx, faceWhere(ctx, (p) => Math.abs(p.z - 1) < 1e-9).id, 1);
            expect(r.code).toBe('ok');
            expect(r.solids).toBe(0);
        }
        {
            const ctx = halfRod();
            const r = await pushIn(ctx, faceWhere(ctx, (p) => Math.abs(p.z - 1) < 1e-9).id, 1.3);
            expect(r.code).toBe('too-far');
            expect(r.stops).toEqual([-1]);
            expect(r.unchanged).toBe(true);
        }
    });
});
