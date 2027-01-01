/**
 * Pushing the side of a screw thread up to where its groove is full, or its
 * ridge is gone, and past it (decision 2027-01-01, kernel issue (#948)):
 * the public push on a coil of two turns, whose top side faces its own
 * next turn across a groove.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { addHelicalCoil } from '../half-edge/HelicalStrip.testutil';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext, offset } from '../kernelApi';
import { loadKernel } from '../kernelLoad';
import { toleranceContext } from '../ToleranceContext';

beforeAll(() => loadKernel(), 120_000);

const PITCH = 0.25, RIDGE = 0.15, GROOVE = PITCH - RIDGE;

async function push(distance: number, turns = 2) {
    const mesh = new HalfEdgeMesh();
    const top = addHelicalCoil(mesh, { turns, pitch: PITCH, r0: 1, r1: 1.2, height: RIDGE });
    const before = computeMassProperties(mesh).volume;
    const result = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [top.id], distance });
    return { mesh, result, before, after: computeMassProperties(mesh).volume };
}

describe('a push of a thread\'s side', () => {
    const near = toleranceContext.linear / 2;
    it.each([
        ['halfway across the groove', GROOVE / 2, RIDGE + GROOVE / 2],
        ['just short of the full groove', GROOVE - near, PITCH],
        ['to the full groove', GROOVE, PITCH],
        ['a hair past the full groove', GROOVE + near, PITCH],
    ])('builds %s', async (_name, distance, height) => {
        const { mesh, result, before, after } = await push(distance);
        expect(result.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The coil's volume goes as its height.
        expect(after! / before!).toBeCloseTo(height / RIDGE, 6);
    }, 60_000);

    // A strip of whole turns has a vector area of zero; the split that cuts one off was refused as bounding nothing.
    it.each([[1, RIDGE / 2], [2, RIDGE / 2], [2.25, RIDGE / 2], [3, 0.2 * RIDGE]])('builds into the ridge of %s turns, by %s', async (turns, depth) => {
        const { mesh, result, before, after } = await push(-depth, turns);
        expect(result.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(after! / before!).toBeCloseTo(1 - depth / RIDGE, 6);
    }, 60_000);

    it.each([
        ['past the full groove', 1.2 * GROOVE, GROOVE],
        ['past the whole ridge', -1.2 * RIDGE, -RIDGE],
    ])('is refused %s, and names the distance', async (_name, distance, limit) => {
        const { result, before, after } = await push(distance);
        expect(result.error?.code).toBe('too-far');
        expect(result.error?.stops).toHaveLength(1);
        expect(result.error?.stops?.[0]).toBeCloseTo(limit, 9);
        expect(after).toBe(before);
    }, 60_000);

    it('takes a bare coil away at its whole height, and no nearer', async () => {
        const gone = await push(-RIDGE);
        expect(gone.result.error?.message).toBeUndefined();
        expect(gone.mesh.faces.size).toBe(0);
        const thin = await push(-0.99 * RIDGE);
        expect(thin.result.ok).toBe(true);
        expect(thin.after! / thin.before!).toBeCloseTo(0.01, 6);
    }, 60_000);
});
