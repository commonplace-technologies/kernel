/**
 * Faces moved until their solid runs into itself (fuzz hunt f8641274a4).
 * One face goes on as a push of it does, joined where it arrives; before,
 * the move was kept with faces through each other. Several faces are
 * refused, the solid as it was.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { checkFacesMeet } from '../half-edge/FacesMeet';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { draw, meshVerbContext, offset, revolve } from '../kernelApi';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); }, 60_000);

/** The angle, in degrees, the part turns through. */
const TURN = 237;
const at = (r: number, degrees: number) => new Vector3(r * Math.cos(degrees * Math.PI / 180), r * Math.sin(degrees * Math.PI / 180), 0);

/**
 * A ring 0.5 to 1.5 about the z axis and 0.5 thick, turned from angle 0 round to 237 degrees, its ends across a gap
 * from each other, its inner wall's first third pushed into the ring by 0.5.
 */
async function cRing(): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh(), ctx = meshVerbContext(mesh);
    const drawn = await draw.rectangle(ctx, { corners: [[0.5, 0, 0], [1.5, 0, 0], [1.5, 0, 0.5], [0.5, 0, 0.5]] });
    await revolve(ctx, { profile: { kind: 'face', faceId: drawn.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: TURN });
    const wall = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.hypot(v.position.x, v.position.y) < 0.6 && v.position.y > -1e-9 && v.position.x > 0))!;
    expect((await offset(ctx, { mode: 'push', faceIds: [wall.id], distance: -0.5 })).ok).toBe(true);
    return mesh;
}
/** The end at `degrees`. */
const end = (mesh: HalfEdgeMesh, degrees: number): string => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.clone().setZ(0).normalize().dot(at(1, degrees)) - 1) < 1e-9))!.id;
const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume!;

describe('a face moved into its own solid', () => {
    it.each([0.4, 0.9, 1])('goes on as a push of it, moved by %s', async (distance) => {
        const [moved, pushed] = [await cRing(), await cRing()];
        const r = await offset(meshVerbContext(moved), { mode: 'move', faceIds: [end(moved, 0)], distance });
        expect(r.ok, r.error?.message).toBe(true);
        expect((await offset(meshVerbContext(pushed), { mode: 'push', faceIds: [end(pushed, 0)], distance })).ok).toBe(true);
        expect(checkFacesMeet(moved)).toEqual([]);
        expect(validateMesh(moved, '+1', { expectClosed: true })).toEqual([]);
        expect(volume(moved)).toBeCloseTo(volume(pushed), 9);
    });

    it('is refused as two faces, the solid as it was', async () => {
        const mesh = await cRing(), before = volume(mesh), ctx = meshVerbContext(mesh);
        expect((await draw.line(ctx, { points: [[1, 0, 0], [1, 0, 0.5]] })).ok).toBe(true);
        const halves = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.y) < 1e-9 && v.position.x > 0)).map((f) => f.id);
        expect(halves).toHaveLength(2);
        const r = await offset(ctx, { mode: 'move', faceIds: halves, distance: 1 });
        expect(r.ok).toBe(false);
        expect(volume(mesh)).toBeCloseTo(before, 12);
    });
});
