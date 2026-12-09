/**
 * Offset (push) of a plate's top into the plate past, onto and short of an
 * elliptic pocket's floor (a drawn ellipse pushed into the plate). The
 * carve is the exact Boolean's: the plate less the top's prism. Its
 * imprint splits the pocket's top rim where the cutter meets it, so the
 * floor's rim (a whole ellipse) reads its walking sense off the split rim
 * across the wall (`CurvedEdgeOps.openRimSense`). It used to read circles
 * only; the ellipse fell to the centroid rule, walked the wrong way, the
 * wall's loop wound twice round the band and the push was refused
 * `offset.carve-not-exact` although the exact result exists. Pushed short
 * of the floor, the cutter's floor cuts the wall: that cut is the plane's
 * section of an elliptic cylinder, an ellipse (`PlaneFaceIntersection`
 * `conicCylinderRecord`); it was a marched chart, and its rim refused too.
 * Pushed exactly onto the floor, the cutter's far cap met the floor only
 * over the pocket (the footprint's centroid) and was backed off half-way
 * though the rest of it ends in the plate (`cutterSpanInAir`): the top
 * moved half the distance asked, square pockets too.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { drawEllipse } from './circleVerb';
import { drawRectangle } from './rectangleVerb';
import { pushFaceVerb } from './offsetVerb';
import { activeMesh } from './VerbCore';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const A = 3;
const B = 1.5;
const DEPTH = 1;

/** A 10 × 10 × 2 plate with an elliptic pocket `DEPTH` deep in its top, its major axis along `axis`. */
async function pocket(axis: [number, number, number]): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh }> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 2) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 2) < 1e-9))!;
    expect((await drawEllipse(ctx, { center: [5, 5, 2], axis, secondRadius: B, hostFaceId: top.id })).error).toBeUndefined();
    const disc = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => h.curve.type === 'ellipse'))!;
    expect((await pushFaceVerb(ctx, { faceId: disc.id, distance: -DEPTH })).error).toBeUndefined();
    return { ctx, mesh };
}

const plateTop = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((f) => f.innerLoops.length > 0)!;

/** Every ellipse curve's center height and semi-axes. */
const ellipses = (m: HalfEdgeMesh) => [...new Set([...m.halfEdges.values()].map((h) => h.curve))]
    .flatMap((c) => (c.type === 'ellipse' ? [{ z: c.center.z, a: c.axisU.length(), b: c.axisV.length() }] : []));

const AXES: [string, [number, number, number]][] = [['along x', [A, 0, 0]], ['at 30°', [A * Math.cos(Math.PI / 6), A * Math.sin(Math.PI / 6), 0]]];

describe('Offset (push) of a plate top past an elliptic pocket', () => {
    it.each(AXES)('pushed past the floor (axis %s): a thinner plate, carved exactly', async (_, axis) => {
        const { ctx, mesh } = await pocket(axis);
        const r = await pushFaceVerb(ctx, { faceId: plateTop(mesh).id, distance: -1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(6);
        expect(computeSignedVolume(mesh)).toBeCloseTo(10 * 10 * 0.5, 9);
        expect(ellipses(mesh)).toEqual([]);
    });

    it.each(AXES)('pushed short of the floor (axis %s): the pocket shallows, its rims exact ellipses', async (_, axis) => {
        const { ctx, mesh } = await pocket(axis);
        const before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(ctx, { faceId: plateTop(mesh).id, distance: -0.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(-0.5 * (100 - Math.PI * A * B), 9);
        // The cut rim is the plane's section of the elliptic wall: an ellipse, not a chart.
        expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection')).toEqual([]);
        const rims = ellipses(mesh);
        expect(rims.length).toBeGreaterThan(0);
        for (const e of rims) {
            expect([1, 1.5].some((z) => Math.abs(e.z - z) < 1e-9)).toBe(true);
            expect([e.a, e.b]).toEqual([expect.closeTo(A, 9), expect.closeTo(B, 9)]);
        }
    });

    it.each([...AXES, ['square', null] as const])('pushed exactly onto the floor (%s pocket): the plate is the floor\'s height, all of it', async (_, axis) => {
        const { ctx, mesh } = axis ? await pocket(axis) : await squarePocket();
        const r = await pushFaceVerb(ctx, { faceId: plateTop(mesh).id, distance: -DEPTH });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(10 * 10 * (2 - DEPTH), 9);
        for (const v of mesh.vertices.values()) expect([0, 2 - DEPTH].some((z) => Math.abs(v.position.z - z) < 1e-9)).toBe(true);
    });
});

/** As {@link pocket}, the pocket a 4 × 2 rectangle. */
async function squarePocket(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh }> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 2) });
    expect((await drawRectangle(ctx, { corners: [[3, 4, 2], [7, 4, 2], [7, 6, 2], [3, 6, 2]] })).error).toBeUndefined();
    const inner = [...mesh.faces.values()].find((f) => f.innerLoops.length === 0 && mesh.getFaceVertices(f).every((v) => v.position.z === 2 && v.position.x >= 3 && v.position.x <= 7))!;
    expect((await pushFaceVerb(ctx, { faceId: inner.id, distance: -DEPTH })).error).toBeUndefined();
    return { ctx, mesh };
}
