/**
 * A flat face pushed past where a leaning neighbor is cut off at a slant
 * (`OffsetCornerEvent`): the face that cuts it comes in beside the pushed
 * face from its corner on, and what stands past it is not the push's.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subtract, unite } from './combineVerb';
import { pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

function shell(ring: readonly Vector3[], depth: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [...ring], depth);
    return mesh;
}
/** A box standing on z = `low`. */
const box = (x: number, y: number, wide: number, low: number, high: number): HalfEdgeMesh =>
    shell([[x, y], [x + wide, y], [x + wide, y + wide], [x, y + wide]].map(([u, v]) => new Vector3(u, v, low)), high - low);

/**
 * A 4 x 4 block from z = 0 to 3, its upper edge over x = 4 cut off by a chamfer (x + z = 6 up from z = 2),
 * and its corner at x = y = 4 by an upright cut (x + y = 7.5), which crosses the chamfer: the chamfer's edge
 * with the side y = 4 ends at z = 2.5. A post, 0.15 square, stands in the corner cut away, clear of the block.
 */
async function chamferedBlock(): Promise<HalfEdgeMesh> {
    const mesh = box(0, 0, 4, 0, 3);
    const chamfer = shell([[2, 4], [5, 1], [5, 4]].map(([x, z]) => new Vector3(x, -1, z)), -6);
    const corner = shell([[2.5, 5], [5, 2.5], [5, 5]].map(([x, y]) => new Vector3(x, y, -1)), 6);
    for (const other of [chamfer, corner]) expect((await subtract(meshVerbContext(mesh), { other })).ok).toBe(true);
    // 48, less the chamfer (1/2 by 4), the corner (1/8 by 3), and what both take: 5/48.
    expect(computeSignedVolume(mesh)).toBeCloseTo(48 - 2 - 0.375 + 5 / 48, 9);
    return mesh;
}
const POST = [3.8, 3.8, 0.15] as const;
const flatAt = (mesh: HalfEdgeMesh, z: number): Face => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - z) < 1e-9))!;
/** What is left of the block below z = `level`, at or under the chamfer's foot. */
const below = (level: number) => (16 - 0.125) * level;

describe('push past a neighbor cut off at a slant', () => {
    it.each([1, 1.5, 2])('in by %d, a post past the cut stays whole', async (distance) => {
        const mesh = box(-1, -1, 6, -1, 0);
        for (const other of [await chamferedBlock(), box(...POST, 0, 3.5)]) expect((await unite(meshVerbContext(mesh), { other })).ok).toBe(true);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: flatAt(mesh, 3).id, distance: -distance });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(36 + below(3 - distance) + 0.15 * 0.15 * 3.5, 9);
    });

    it.each([1, 1.5, 2])('out by %d on the floor of a pocket of that shape, a slot past the cut stays open', async (distance) => {
        const mesh = box(-1, -1, 6, 0, 4);
        for (const other of [await chamferedBlock(), box(...POST, 0, 3.5)]) expect((await subtract(meshVerbContext(mesh), { other })).ok).toBe(true);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: flatAt(mesh, 3).id, distance });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(144 - below(3 - distance) - 0.15 * 0.15 * 3.5, 9);
    });
});
