/**
 * A flat face pushed in past the first event of its slide beside a leaning
 * wall, on a solid with a round face: the frustum the slide sweeps
 * (`OffsetPastEvent`) is cut by the exact Boolean, so the round face stays
 * the cylinder it is and no spike of the leaning wall is left standing.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { hasCurvedFace } from '../half-edge/ExactCarve';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from './offsetVerb';
import { draw, subtract } from '../kernelApi';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactBooleanEngine()]);
}, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

/** A prism of the profile (x, z), 3 deep along y, with a hole of radius 0.3 through it along y at (x, z) `hole`. */
async function drilled(profile: [number, number][], hole: [number, number]): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh(), pin = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, profile.map(([x, z]) => new Vector3(x, 0, z)), -3);
    const [x, z] = hole;
    await draw.cuboid(meshVerbContext(pin), { base: { kind: 'sector', center: [x, -1, z], rim: [x + 0.3, -1, z], normal: [0, 1, 0], sweepDegrees: 360 }, height: 5 });
    expect((await subtract(meshVerbContext(mesh), { other: pin })).ok).toBe(true);
    expect(hasCurvedFace(mesh)).toBe(true);
    return mesh;
}
const HOLE = Math.PI * 0.09 * 3;
const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? Number.NaN;
/** Push the flat face that lies in the plane z = 4. */
function pushTop(mesh: HalfEdgeMesh, distance: number) {
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 4) < 1e-9))!;
    return pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance });
}
const curved = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].filter((f) => !flatFaceNormal(mesh, f)).length;

// A block 4 × 3 × 4 with the edge along (4, z 4) cut off by the chamfer x + z = 6.
const CHAMFERED: [number, number][] = [[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]];

describe('push past a chamfer on a solid with a round face', () => {
    it('the chamfer goes away and the hole stays round', async () => {
        const mesh = await drilled(CHAMFERED, [1, 1]);
        const r = await pushTop(mesh, -2.5);
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volume(mesh)).toBeCloseTo(4 * 1.5 * 3 - HOLE, 9);
        expect(mesh.faces.size).toBe(7);
        expect(curved(mesh)).toBe(1);
    }, 60_000);

    it('on through the hole, half of it is left', async () => {
        const mesh = await drilled(CHAMFERED, [1, 1]);
        const r = await pushTop(mesh, -3);
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volume(mesh)).toBeCloseTo(4 * 3 - HOLE / 2, 9);
    }, 60_000);

    it('pulled out past an edge that closes up is still refused, the model unchanged', async () => {
        // Its end leans in over the top: the face narrows to nothing 2 above it.
        const mesh = await drilled([[0, 0], [4, 0], [2, 4], [0, 4]], [1, 1]);
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushTop(mesh, 5);
        expect(r.error?.code).toBe('too-far');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 60_000);

    it('past the floor of a slot through the chamfer, the notch it makes closes into a window', async () => {
        const mesh = await drilled(CHAMFERED, [1, 1]);
        const slot = new HalfEdgeMesh();
        addPolygonPrismShell(slot, [new Vector3(3, 1, 1.5), new Vector3(5, 1, 1.5), new Vector3(5, 2, 1.5), new Vector3(3, 2, 1.5)], 4);
        expect((await subtract(meshVerbContext(mesh), { other: slot })).ok).toBe(true);
        const chamfer = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.x + v.position.z - 6) < 1e-9))!;
        const before = volume(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: chamfer.id, distance: -Math.SQRT1_2 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The wedge between x + z = 6 and 5, 3 deep, less what the slot (x past 3, z past 1.5, 1 wide) had taken of it.
        expect(before - volume(mesh)).toBeCloseTo(2.5 * 3 - 0.875, 9);
        expect(curved(mesh)).toBe(1);
    }, 60_000);
});
