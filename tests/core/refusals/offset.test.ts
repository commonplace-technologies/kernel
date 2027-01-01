/**
 * Offset's refusals no other test produced (testing audit 2027-01-01,
 * lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, offset, query } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';

beforeAll(async () => { await loadKernel(); });

/** A cylinder of radius `r` along z from `z0`, `height` tall, drawn as a disc pushed up. */
async function cylinder(model: Model, r: number, height: number): Promise<void> {
    await draw.circle(model, { center: [0, 0, 0], radius: r, normal: [0, 0, 1] });
    expect((await offset(model, { mode: 'push', faceIds: [query(model).faceIds()[0]], distance: height })).ok).toBe(true);
}

describe('offset', () => {
    it('unknown-vertex: a group offset of a vertex the model does not have', async () => {
        const model = new Model();
        await draw.line(model, { points: [[0, 0, 0], [1, 0, 0]] });
        await refuses(model, 'unknown-vertex', (m) => offset(m, { mode: 'group', vertexIds: ['nope'], vector: [0, 0, 1] }));
    });

    it('inset-not-flat: a frame inset of a cylinder\'s wall', async () => {
        const model = new Model();
        await cylinder(model, 2, 4);
        const wall = query(model).faceIds().find((f) => query(model).face(f)!.surface !== 'planar')!;
        await refuses(model, 'inset-not-flat', (m) => offset(m, { mode: 'inset', faceIds: [wall], distance: 0.2 }));
    });

    it('edge-between-curved-faces: a ladder offset of the curve where two cylinders meet', async () => {
        const model = new Model();
        await cylinder(model, 1, 4);
        await draw.circle(model, { center: [-2, 0, 2], radius: 0.6, normal: [1, 0, 0] });
        const disc = query(model).faceIds().find((f) => (query(model).face(f)!.normal?.[0] ?? 0) > 0.9)!;
        expect((await offset(model, { mode: 'push', faceIds: [disc], distance: 4 })).ok).toBe(true);
        const meet = query(model).edgeIds().find((e) => query(model).edge(e)!.curve === 'surface-intersection');
        expect(meet).toBeDefined();
        await refuses(model, 'edge-between-curved-faces', (m) => offset(m, { mode: 'ladder', edgeIds: [meet!], vector: [0, 0, 0.2] }));
    });
});
