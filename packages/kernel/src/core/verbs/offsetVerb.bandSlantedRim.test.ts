/**
 * A round wall that is one closed band with a rim on a slanted flat face:
 * the rim is an ellipse (DeepCAD 0052-00523885, 0069-00696927, a hole
 * through a block with a sloped top). Past the reach of its slide it is
 * pushed as a wall between two square rims is, and what it sweeps ends in
 * the slanted face's plane. The volume under a slanted plane of a cylinder
 * is its section times the plane's height over the axis, so every result
 * is compared with the closed form or with the same shape cut in one go.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from './offsetVerb';
import { draw, subtract, unite } from '../kernelApi';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactBooleanEngine()]);
}, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

/** A 10 × 10 block whose top slopes from z 4 at x 0 to z 2 at x 10: z 3 over the axis at x 5. */
function slopedBlock(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(10, 0, 2), new Vector3(0, 0, 4)], -10);
    expect(volume(mesh)).toBeCloseTo(300, 9);
    return mesh;
}
/** The height of the sloped top over `x`. */
const top = (x: number) => 4 - x / 5;

async function cylinder(x: number, r: number, z0: number, h: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'sector', center: [x, 5, z0], rim: [x + r, 5, z0], normal: [0, 0, 1], sweepDegrees: 360 }, height: h });
    return mesh;
}

/** The sloped block with a hole of radius `r` through it at `x`. */
async function withHole(x: number, r: number): Promise<HalfEdgeMesh> {
    const mesh = slopedBlock();
    expect((await subtract(meshVerbContext(mesh), { other: await cylinder(x, r, -1, 7) })).ok).toBe(true);
    return mesh;
}

/** The round wall of radius `r` at `x` that its own seam closes, one of its rims an ellipse. */
function band(mesh: HalfEdgeMesh, x: number, r: number): Face {
    const walls = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).some((h) => h.twin?.face === f)).filter((f) => {
        const p = mesh.getFaceVertices(f)[0].position;
        return Math.abs(Math.hypot(p.x - x, p.y - 5) - r) < 1e-9;
    });
    expect(walls).toHaveLength(1);
    expect(mesh.getFaceHalfEdges(walls[0]).some((h) => h.curve.type === 'ellipse')).toBe(true);
    return walls[0];
}

const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? Number.NaN;

describe('a round wall with a rim on a slanted face, pushed past the reach of its slide', () => {
    it('a hole pulled out by exactly its radius is filled up to the sloped top', async () => {
        const mesh = await withHole(5, 1);
        expect(volume(mesh)).toBeCloseTo(300 - Math.PI * top(5), 6);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: band(mesh, 5, 1).id, distance: 1 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volume(mesh)).toBeCloseTo(300, 6);
    });

    it('pulled out past its axis it is refused, the radius its one stop, the model unchanged', async () => {
        const mesh = await withHole(5, 1);
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: band(mesh, 5, 1).id, distance: 1.2 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toMatch(/hole's wall past its axis/);
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error?.stops?.[0]).toBeCloseTo(1, 9);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('pushed in past the side of the block, the hole breaks out as the same hole cut in one go', async () => {
        const mesh = await withHole(8, 1);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: band(mesh, 8, 1).id, distance: -2 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const once = slopedBlock();
        expect((await subtract(meshVerbContext(once), { other: await cylinder(8, 3, -1, 7) })).ok).toBe(true);
        expect(volume(mesh)).toBeCloseTo(volume(once), 6);
    });

    it('a shaft with a sloped foot pushed in past the shaft on it: the shoulder goes, the foot keeps its slope', async () => {
        // Radius 2 from the slope to z 6, radius 1 on from there to z 8.
        const mesh = await cylinder(5, 2, 0, 6);
        expect((await subtract(meshVerbContext(mesh), { other: slopedBlock() })).ok).toBe(true);
        expect((await unite(meshVerbContext(mesh), { other: await cylinder(5, 1, 6, 2) })).ok).toBe(true);
        expect(volume(mesh)).toBeCloseTo(Math.PI * (4 * 3 + 2), 6);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: band(mesh, 5, 2).id, distance: -1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volume(mesh)).toBeCloseTo(Math.PI * (0.25 * 3 + 2), 6);
        band(mesh, 5, 0.5);
    });

    it('a shaft under a sloped shoulder pushed in past the shaft on it: the shoulder turns to face down', async () => {
        // Radius 2 up to the slope, radius 1 on from there to z 6. The ring that goes has its sloped end in the shoulder.
        const mesh = await cylinder(5, 2, 0, 6);
        const above = new HalfEdgeMesh();
        addPolygonPrismShell(above, [new Vector3(0, 0, 4), new Vector3(10, 0, 2), new Vector3(10, 0, 9), new Vector3(0, 0, 9)], -10);
        expect((await subtract(meshVerbContext(mesh), { other: above })).ok).toBe(true);
        expect((await unite(meshVerbContext(mesh), { other: await cylinder(5, 1, 1, 5) })).ok).toBe(true);
        expect(volume(mesh)).toBeCloseTo(Math.PI * (4 * 3 + 3), 6);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: band(mesh, 5, 2).id, distance: -1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volume(mesh)).toBeCloseTo(Math.PI * (0.25 * 3 + 3), 6);
        band(mesh, 5, 0.5);
    });
});
