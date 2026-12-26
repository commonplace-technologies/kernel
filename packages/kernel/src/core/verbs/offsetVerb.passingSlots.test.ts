/**
 * A block with two leaning slots cut into it from opposite sides, its top
 * pushed out: the slots close on each other as they rise, meet at z = 2, run
 * through one another and are apart again above z = 4. The top's
 * outline is sound at both ends of such a push and not in between, so the
 * slots must never come out as straight walls from the one end to the other.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';
import { subtract } from './combineVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);

const DEPTH = 1.5;
/** The slots at height z, 1 wide: one from x = -3 to 1, rising in y; the other from x = 3 to -1, falling. */
const RISING = (z: number): [number, number][] => [[-4, z / 2 - 2], [1, z / 2 - 2], [1, z / 2 - 1], [-4, z / 2 - 1]];
const FALLING = (z: number): [number, number][] => [[-1, 1 - z / 2], [4, 1 - z / 2], [4, 2 - z / 2], [-1, 2 - z / 2]];

/** The block 6 x 6, from z = -DEPTH to 0, less both slots. */
async function slotted(): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-3, -3, -DEPTH), max: new Vector3(3, 3, 0) });
    for (const slot of [RISING, FALLING]) {
        const [low, high] = [-DEPTH - 0.1, 0.1], cutter = new HalfEdgeMesh();
        addPolygonPrismShell(cutter, slot(low).map(([x, y]) => new Vector3(x, y, low)), high - low);
        const lean = slot(high)[0][1] - slot(low)[0][1];
        for (const v of cutter.vertices.values()) if (v.position.z > 0) v.position.y += lean;
        expect((await subtract(meshVerbContext(mesh), { other: cutter })).ok).toBe(true);
    }
    return mesh;
}
const topOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z) < 1e-9))!;
const push = (mesh: HalfEdgeMesh, distance: number) => offset(meshVerbContext(mesh), { mode: 'push', faceIds: [topOf(mesh).id], distance });

describe('two leaning slots that close on each other as the top is pushed out', () => {
    // 36 less 4 for each slot is 28 at every height below z = 2, where the slots meet.
    it('builds below where they meet', async () => {
        const mesh = await slotted();
        expect((await push(mesh, 1.5)).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(28 * (DEPTH + 1.5), 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    // Where they run through one another, z = 2 to 4, the overlap of their two bands is counted once: 2 in all.
    it.each([4.5, 5])('runs one through the other: %f past both', async (distance) => {
        const mesh = await slotted();
        expect((await push(mesh, distance)).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(28 * (DEPTH + distance) + 2, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});
