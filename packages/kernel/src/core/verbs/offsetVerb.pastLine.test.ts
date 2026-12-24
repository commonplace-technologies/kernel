/**
 * A push whose face narrows to a line, its sides meeting (decision
 * 2026-12-24): exactly that far, the face is gone and the sides meet in a
 * sharp edge; past it, `too-far` with that distance as the one stop.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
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

const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? Number.NaN;

/** A prism of the profile (x, z), 3 deep along y. */
function prism(profile: [number, number][]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, profile.map(([x, z]) => new Vector3(x, 0, z)), -3);
    return mesh;
}
/** `mesh` with a hole of radius 0.3 through it along y at (x, z). */
async function drilled(mesh: HalfEdgeMesh, x: number, z: number): Promise<HalfEdgeMesh> {
    const pin = new HalfEdgeMesh();
    await draw.cuboid(meshVerbContext(pin), { base: { kind: 'sector', center: [x, -1, z], rim: [x + 0.3, -1, z], normal: [0, 1, 0], sweepDegrees: 360 }, height: 5 });
    expect((await subtract(meshVerbContext(mesh), { other: pin })).ok).toBe(true);
    return mesh;
}
/** The flat face whose outward normal is along (x, 0, z). */
function facing(mesh: HalfEdgeMesh, x: number, z: number): Face {
    const n = new Vector3(x, 0, z).normalize();
    return [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.normalize().dot(n) ?? 0) > 1 - 1e-9)!;
}

// A block 4 × 3 × 3 with its edge along (4, z 3) cut off at 45°, 1 a side.
const CHAMFERED = (): HalfEdgeMesh => prism([[0, 0], [4, 0], [4, 2], [3, 3], [0, 3]]);
// An L with a 45° strip, 1 a side, filling its inside corner at (1.5, z 1).
const FILLED = (): HalfEdgeMesh => prism([[0, 0], [5, 0], [5, 1], [2.5, 1], [1.5, 2], [1.5, 4], [0, 4]]);

for (const [name, make, distance, change, hole] of [
    ['a chamfer pulled out', CHAMFERED, Math.SQRT1_2, 1.5, [1, 1]],
    ['the strip in an inside corner pushed in', FILLED, -Math.SQRT1_2, -1.5, [4, 0.5]],
] as const) {
    describe(name, () => {
        for (const shape of ['on the axes', 'turned off the axes', 'on a solid with a round face'] as const) {
            it(`exactly to the line it is gone, the corner sharp, ${shape}`, async () => {
                const mesh = make();
                if (shape === 'on a solid with a round face') await drilled(mesh, hole[0], hole[1]);
                const face = facing(mesh, 1, 1);
                if (shape === 'turned off the axes') {
                    const m = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7);
                    for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
                    for (const f of mesh.faces.values()) mesh.reindexFace(f);
                }
                const [before, faces] = [volume(mesh), mesh.faces.size];
                const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance });
                expect(r.error).toBeUndefined();
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(volume(mesh) - before).toBeCloseTo(change, 6);
                expect(mesh.faces.has(face.id)).toBe(false);
                expect(mesh.faces.size).toBe(faces - 1);
            }, 60_000);
        }

        it('short of the line it slides as before', async () => {
            const mesh = make();
            const face = facing(mesh, 1, 1);
            const before = volume(mesh);
            const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: distance / 2 });
            expect(r.ok).toBe(true);
            // Three quarters of the corner's triangle.
            expect(volume(mesh) - before).toBeCloseTo(change * 0.75, 9);
            expect(mesh.faces.has(face.id)).toBe(true);
        }, 60_000);

        it('past the line it is refused, the line its one stop, the model unchanged', async () => {
            const mesh = make();
            const face = facing(mesh, 1, 1);
            const before = JSON.stringify(mesh.toJSON());
            const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: distance * 1.4 });
            expect(r.error?.code).toBe('too-far');
            expect(r.error?.stops).toHaveLength(1);
            expect(r.error!.stops![0]).toBeCloseTo(distance, 9);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
            // The stop itself builds.
            const at = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: r.error!.stops![0] });
            expect(at.ok).toBe(true);
        }, 60_000);
    });
}

it('a face whose sides all lean in ends in a point', async () => {
    // A frustum of a pyramid: 4 × 4 at z 0, 2 × 2 at z 1, its sides meeting at z 2.
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [[0, 0], [4, 0], [4, 4], [0, 4]].map(([x, y]) => new Vector3(x, y, 0)), 1);
    for (const { position: p } of mesh.vertices.values()) if (p.z > 0.5) p.set(2 + (p.x - 2) / 2, 2 + (p.y - 2) / 2, 1);
    for (const f of mesh.faces.values()) mesh.reindexFace(f);
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: facing(mesh, 0, 1).id, distance: 1 });
    expect(r.error).toBeUndefined();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    expect(volume(mesh)).toBeCloseTo((16 * 2) / 3, 9);
    expect(mesh.faces.size).toBe(5);
}, 60_000);
