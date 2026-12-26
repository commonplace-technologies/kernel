/**
 * A round wall that is one closed band (a whole cylinder closed by its own
 * seam), pushed so its circle shrinks past an edge beside it that shrinks
 * to nothing: a stepped shaft's lower wall pushed in past the radius of
 * the step above it (DeepCAD 0047-00477826), a counterbore pulled out
 * past the radius of the hole below it (DeepCAD 0080-00801107). The push
 * keeps going, as a flat face's does past its first event: the faces beside the wall hold their planes, the
 * one that shrank to nothing goes away, and the ring the wall sweeps is
 * cut out of the solid or joined onto it. A cone at a rim holds its surface
 * too (`offsetVerb.bandConeEnd.test.ts`).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from './offsetVerb';
import { draw, subtract, unite } from '../kernelApi';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactBooleanEngine()]);
}, 60_000);

let refusals = 0;
beforeEach(() => {
    refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** A cylinder of radius `r` on the z axis through (5, 5), from `z0` up `h`. */
async function cylinder(r: number, z0: number, h: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'sector', center: [5, 5, z0], rim: [5 + r, 5, z0], normal: [0, 0, 1], sweepDegrees: 360 }, height: h });
    return mesh;
}

/** The round wall of `radius` that is one closed band: the face its own seam runs through. */
function band(mesh: HalfEdgeMesh, radius: number): Face {
    const walls = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).some((h) => h.twin?.face === f)).filter((f) => {
        const p = mesh.getFaceVertices(f)[0].position;
        return Math.abs(Math.hypot(p.x - 5, p.y - 5) - radius) < 1e-9;
    });
    expect(walls).toHaveLength(1);
    return walls[0];
}

/** A shaft of radius 2 from z 0 to 2, with a shaft of radius 1 on it from z 2 to 4. */
async function steppedShaft(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh }> {
    const mesh = await cylinder(2, 0, 2);
    const ctx = meshVerbContext(mesh);
    expect((await unite(ctx, { other: await cylinder(1, 2, 2) })).ok).toBe(true);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { ctx, mesh };
}

/** A 10 × 10 × 4 plate with a hole of radius 1 through it, counterbored to radius 2 from z 2 up. */
async function counterbored(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh }> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] }, height: 4 });
    expect((await subtract(ctx, { other: await cylinder(2, 2, 2) })).ok).toBe(true);
    expect((await subtract(ctx, { other: await cylinder(1, 0, 2) })).ok).toBe(true);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { ctx, mesh };
}

describe('a round wall pushed so its circle shrinks past a step beside it', () => {
    it('a stepped shaft\'s lower wall pushed in past the step: the shaft below goes thinner than the one above', async () => {
        const { ctx, mesh } = await steppedShaft();
        const v0 = computeMassProperties(mesh).volume ?? Number.NaN;
        // Radius 2 to 0.5: past the upper shaft's radius 1, where the shoulder shrinks to nothing.
        const r = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: -1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(refusals).toBe(0);
        // The ring from radius 0.5 to 2, between z 0 and 2.
        expect(computeMassProperties(mesh).volume).toBeCloseTo(v0 - Math.PI * (4 - 0.25) * 2, 9);
        band(mesh, 0.5);
        band(mesh, 1);
    });

    it('short of the step, the slide still moves the wall', async () => {
        const { ctx, mesh } = await steppedShaft();
        const v0 = computeMassProperties(mesh).volume ?? Number.NaN;
        const r = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: -0.5 });
        expect(r.error).toBeUndefined();
        expect(computeMassProperties(mesh).volume).toBeCloseTo(v0 - Math.PI * (4 - 2.25) * 2, 9);
    });

    it('a counterbore pulled out past the hole below it: the ring is filled, leaving a lip over the hole', async () => {
        const { ctx, mesh } = await counterbored();
        const v0 = computeMassProperties(mesh).volume ?? Number.NaN;
        // Radius 2 to 0.5: past the through hole's radius 1, where the counterbore's floor shrinks to nothing.
        const r = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: 1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(refusals).toBe(0);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(v0 + Math.PI * (4 - 0.25) * 2, 9);
        band(mesh, 0.5);
        band(mesh, 1);
    });

    it('a counterbore pulled out by exactly its radius is filled, closing the hole below it', async () => {
        const { ctx, mesh } = await counterbored();
        const r = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: 2 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(400 - Math.PI * 2, 9);
        band(mesh, 1);
    });

    it('pulled out past its axis it is refused, and the limit it names is the radius, not the step', async () => {
        const { ctx, mesh } = await counterbored();
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: 3 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toMatch(/hole's wall past its axis: it can go at most 2\b(?!\.\d*[1-9]).* which fills the hole\./);
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error?.stops?.[0]).toBeCloseTo(2, 9);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // The stop it names builds: the hole is filled.
        const filled = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: r.error!.stops![0] });
        expect(filled.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a cone at its other rim goes on along its own rulings, up to the wall', async () => {
        const { ctx, mesh } = await steppedShaft();
        // A cone under the shaft's foot, from radius 3 at z −1 to radius 2 at z 0: it, not a flat face, holds the wall's lower rim.
        const cone = new HalfEdgeMesh();
        const { face: disc } = cone.makeCircleEdge(new Vector3(5, 5, -1), 3, new Vector3(0, 0, 1));
        const base = disc.outerLoop!.twin!;
        cone.extrudeFace(disc, 1, undefined, 2 / 3);
        closeBottomFromNullFaceLoop(cone, base);
        expect((await unite(ctx, { other: cone })).ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const r = await pushFaceVerb(ctx, { faceId: band(mesh, 2).id, distance: -1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(refusals).toBe(0);
        // The cone runs from radius 3 to 0.5 at z 1.5, a neck of radius 0.5 from there to the step at z 2.
        expect(computeMassProperties(mesh).volume).toBeCloseTo(Math.PI * (2.5 * (9 + 1.5 + 0.25) / 3 + 0.5 * 0.25 + 2), 6);
    });
});
